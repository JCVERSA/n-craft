#!/usr/bin/env node
/** Internal, dependency-free port diagnostics for manage.sh (Linux /proc). */
import { createHash } from 'node:crypto';
import { constants, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { access, lstat, open, readFile, stat, unlink } from 'node:fs/promises';
import { get } from 'node:http';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanEnvironment } from '../src/envFile.mjs';
import { DEFAULT_PANEL_PORT, resolvePanelPort } from '../src/panelPort.mjs';
import { EnvDocument } from './env-doc.mjs';
import { VARIABLES, validateValue } from './env-schema.mjs';

const appDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(appDirectory, '.env');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function inspectConfig(bytes, env = process.env) {
  const text = bytes.toString('utf8');
  const scan = scanEnvironment(text);
  const values = scan.values;
  const source = env.NCRAFT_PORT !== undefined ? 'environment'
    : Object.hasOwn(values, 'NCRAFT_PORT') ? 'file' : 'default';
  const port = resolvePanelPort(env, values);

  // The previous manager chose this value only when the dedicated setting was
  // missing. It is diagnostic evidence, never the address we launch on.
  const generic = env.PORT?.trim() || values.PORT?.trim() || '';
  const candidate = /^\d{1,5}$/.test(generic) ? Number(generic) : 0;
  // DOTENV_KEY opts out of writes even when dotenv is falling back to the
  // plaintext file because no vault exists.
  const legacyPort = !env.DOTENV_KEY && source === 'default' && candidate > 0 && candidate <= 65535 && candidate !== DEFAULT_PANEL_PORT ? candidate : 0;
  const token = (env.PANEL_TOKEN !== undefined ? env.PANEL_TOKEN : values.PANEL_TOKEN ?? '').trim();
  const tokenValid = Array.from(token).length >= 32 && token !== 'replace-with-a-long-random-token';
  // Existing status/set tools use a line-based document parser. A managed
  // server can otherwise launch that writer for the legacy tunnel migration,
  // incorrectly recognizing TUNNEL_PROVIDER text inside a multiline secret.
  const migrationValues = new EnvDocument(text).values();
  const lineProvider = (migrationValues.get('TUNNEL_PROVIDER') ?? '').trim().toLowerCase();
  const envProvider = env.TUNNEL_PROVIDER?.trim();
  const fileProvider = (values.TUNNEL_PROVIDER ?? '').trim().toLowerCase();
  const invalidConfig = VARIABLES.some(({ key }) => {
    if (key === 'PORT' || key === 'NCRAFT_PORT') return false;
    const value = env[key] !== undefined ? env[key] : values[key];
    return value !== undefined && value !== '' && validateValue(key, value)?.level === 'error';
  });

  // A server start can migrate the old Localtonet default by rewriting .env.
  // Managed starts defer that unrelated write (including on later restarts)
  // while retaining the provider the existing migration would select at runtime.
  // Explicit setup/update and direct server starts keep their migration path.
  let deferredProvider = '-';
  if (!envProvider) {
    const effectiveProvider = (env.TUNNEL_PROVIDER !== undefined ? env.TUNNEL_PROVIDER.trim().toLowerCase() : fileProvider);
    if (effectiveProvider === 'localtonet') {
      // Mirror the existing migration's own first-assignment parser, including
      // its treatment of duplicate and colon-style keys, without writing them.
      const marker = migrationValues.get('NCRAFT_TUNNEL_PROVIDER_MIGRATION');
      let provider = lineProvider;
      if (marker !== 'portwarp-v1' && (!provider || provider === 'localtonet')) provider = 'portwarp';
      deferredProvider = ['portwarp', 'localtonet', 'playit'].includes(provider) ? provider : 'portwarp';
    } else if (lineProvider === 'localtonet') {
      // No migration would be necessary. Pass the effective provider explicitly
      // to prevent an accidental rewrite when only the old parser sees it.
      deferredProvider = ['portwarp', 'playit'].includes(effectiveProvider) ? effectiveProvider : 'portwarp';
    }
  }
  return { text, ...scan, port, source, legacyPort, tokenValid, invalidConfig, deferredProvider, fingerprint: digest(bytes) };
}

async function readEnvironment() {
  // With no vault, dotenv falls back to plaintext even when DOTENV_KEY is set.
  // Permit normal management in that case, but never auto-edit the plaintext.
  // If a vault exists, its effective settings cannot be inferred safely here.
  if (process.env.DOTENV_KEY) {
    const vault = await lstat(`${envPath}.vault`).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (vault) throw new Error('DOTENV_KEY actif avec .env.vault : gestion automatique refusée.');
  }
  return readFile(envPath).catch((error) => {
    if (error.code === 'ENOENT') return Buffer.alloc(0);
    throw error;
  });
}

async function readConfig() { return inspectConfig(await readEnvironment()); }

function dataDirectory(config, env = process.env) {
  const value = env.DATA_DIR !== undefined ? env.DATA_DIR : config.values.DATA_DIR;
  const raw = value?.trim() || 'data';
  if (/[\0\r\n]/.test(raw)) throw new Error('DATA_DIR contient un caractère de contrôle ; vérifie la configuration.');
  return path.resolve(appDirectory, raw);
}

function portArgument(value) {
  if (value === undefined) throw new Error('Port requis.');
  return resolvePanelPort({ NCRAFT_PORT: value });
}

async function checkBind(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '0.0.0.0', exclusive: true }, resolve);
  });
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

/** Connect only; never bind or send a request to the host's generic PORT. */
function legacyPortOccupied(port) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(1500);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Contrôle du port générique indéterminé.')); });
    socket.once('error', (error) => {
      if (['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) resolve(false);
      else reject(new Error('Contrôle du port générique indéterminé.'));
    });
  });
}

/** Only the exact Node executable + this checkout's server entry can be managed. */
function isPanelProcess(pid) {
  if (!/^[1-9]\d*$/.test(pid)) return false;
  const cwd = readlinkSync(`/proc/${pid}/cwd`);
  if (cwd !== appDirectory) return false;
  const executable = readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '');
  if (!/^node(?:js)?(?:[-.0-9]*)$/.test(path.basename(executable))) return false;
  const args = readFileSync(`/proc/${pid}/cmdline`).toString().split('\0');
  if (args.at(-1) === '') args.pop();
  if (args.length !== 2 || !args[1] || args[1].startsWith('-')) return false;
  const script = path.isAbsolute(args[1]) ? args[1] : path.join(cwd, args[1]);
  return realpathSync(script) === realpathSync(path.join(appDirectory, 'build', 'server.js'));
}

function listeningPorts(pid) {
  if (!/^[1-9]\d*$/.test(pid)) throw new Error('PID invalide.');
  const inodes = new Set();
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    let target;
    try { target = readlinkSync(`/proc/${pid}/fd/${fd}`); }
    catch (error) { if (error?.code === 'ENOENT') continue; throw error; }
    const match = /^socket:\[(\d+)\]$/.exec(target);
    if (match) inodes.add(match[1]);
  }
  const ports = new Set();
  for (const line of readFileSync(`/proc/${pid}/net/tcp`, 'utf8').split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields[3] !== '0A' || !inodes.has(fields[9])) continue;
    const [address, localPort] = (fields[1] ?? '').split(':');
    if (address !== '00000000' && address !== '0100007F') continue;
    if (localPort) ports.add(Number.parseInt(localPort, 16));
  }
  return [...ports].sort((a, b) => a - b);
}

function findPanels() {
  const matches = [];
  for (const pid of readdirSync('/proc').filter((entry) => /^[1-9]\d*$/.test(entry))) {
    try { if (isPanelProcess(pid)) matches.push(pid); }
    catch (error) {
      if (['ENOENT', 'EACCES', 'EPERM', 'ESRCH'].includes(error?.code)) continue;
      throw error;
    }
  }
  return matches;
}

function healthResponse(port) {
  return new Promise((resolve) => {
    const request = get({ host: '127.0.0.1', port, path: '/api/health', timeout: 4000 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 65536) request.destroy();
      });
      response.on('aborted', () => resolve(false));
      response.on('error', () => resolve(false));
      response.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(response.statusCode === 200 && data?.ok === true && data?.panelTokenConfigured === true);
        } catch { resolve(false); }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

async function verifiedHealth(pid, port) {
  if (!isPanelProcess(pid) || !listeningPorts(pid).includes(port)) return false;
  if (!await healthResponse(port)) return false;
  // An unrelated service must not be credited if the child exited during the request.
  return isPanelProcess(pid) && listeningPorts(pid).includes(port);
}

function sameStat(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid &&
    a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function additionFor(config, bytes) {
  if (!Buffer.from(config.text, 'utf8').equals(bytes) || config.text.includes('\0')) {
    throw new Error('Encodage .env non pris en charge ; récupération refusée.');
  }
  if (!config.legacyPort || !config.tokenValid || config.invalidConfig || config.issues.length) {
    throw new Error('Configuration invalide, modifiée ou ambiguë ; récupération refusée.');
  }
  const eol = config.text.match(/\r\n|\r|\n/)?.[0] ?? '\n';
  const separator = config.text && !/[\r\n]$/.test(config.text) ? eol : '';
  const addition = Buffer.from(`${separator}NCRAFT_PORT=${DEFAULT_PANEL_PORT}${eol}`, 'utf8');
  const after = scanEnvironment(config.text + addition.toString('utf8'));
  if (after.issues.length || after.values.NCRAFT_PORT !== String(DEFAULT_PANEL_PORT) ||
    Object.keys(config.values).some((key) => !Object.hasOwn(after.values, key) || after.values[key] !== config.values[key])) {
    throw new Error('Ajout ambigu : une autre valeur .env changerait ; récupération refusée.');
  }
  return addition;
}

async function checkDependencies() {
  const directory = await stat(path.join(appDirectory, 'node_modules')).catch(() => null);
  if (!directory?.isDirectory()) throw new Error('Dépendances npm absentes ; lance ncraft setup.');
  const manifest = JSON.parse(await readFile(path.join(appDirectory, 'package.json'), 'utf8'));
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    try {
      const resolved = import.meta.resolve(name);
      if (!resolved.startsWith('file:')) throw new Error();
      await access(fileURLToPath(resolved), constants.R_OK);
    } catch {
      throw new Error('Dépendances npm incomplètes ; lance ncraft setup.');
    }
  }
}

async function inspectWritableEnv(expectedFingerprint) {
  if (process.env.DOTENV_KEY) throw new Error('DOTENV_KEY actif : récupération automatique refusée.');
  if (!/^[a-f0-9]{64}$/.test(expectedFingerprint)) throw new Error('État initial de .env indisponible ; récupération refusée.');
  const entry = await lstat(envPath);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
    throw new Error('.env doit être un fichier régulier sans lien partagé pour la récupération automatique.');
  }
  if ((entry.mode & 0o6000) !== 0) throw new Error('Permissions spéciales .env non prises en charge ; récupération refusée.');
  const reader = await open(envPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const initial = await reader.stat();
    if (!sameStat(entry, initial)) throw new Error('.env a changé ; récupération annulée.');
    const bytes = await reader.readFile();
    if (digest(bytes) !== expectedFingerprint) throw new Error('.env a changé ; récupération annulée.');
    const config = inspectConfig(bytes);
    const addition = additionFor(config, bytes);
    return { reader, initial, bytes, config, addition };
  } catch (error) {
    await reader.close();
    throw error;
  }
}

async function preflight(expectedFingerprint) {
  const snapshot = await inspectWritableEnv(expectedFingerprint);
  try {
    if (!await legacyPortOccupied(snapshot.config.legacyPort)) throw new Error('Le conflit de port historique ne peut plus être confirmé.');
    await checkDependencies();
    await access(appDirectory, constants.W_OK | constants.X_OK);
    const writer = await open(envPath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      if (!sameStat(snapshot.initial, await writer.stat()) || !sameStat(snapshot.initial, await lstat(envPath))) {
        throw new Error('.env a changé ; récupération annulée.');
      }
    } finally { await writer.close(); }
  } finally { await snapshot.reader.close(); }
}

async function privateBackup(content) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const name = `${envPath}.backup-${stamp}${attempt ? `-${attempt}` : ''}`;
    let handle;
    try {
      handle = await open(name, 'wx', 0o600);
      await handle.writeFile(content);
      await handle.chmod(0o600);
      await handle.sync();
      await handle.close();
      // Make the directory entry durable before touching the original file.
      const directory = await open(appDirectory, 'r');
      try { await directory.sync(); } finally { await directory.close(); }
      return name;
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
        await unlink(name).catch(() => undefined);
      }
      if (error.code === 'EEXIST' && !handle) continue;
      throw error;
    }
  }
  throw new Error('Impossible de créer une sauvegarde .env unique.');
}

/** Append only the diagnosed missing setting; keep the original inode/ACLs. */
async function recover(pid, expectedFingerprint) {
  if (!await verifiedHealth(pid, DEFAULT_PANEL_PORT)) {
    throw new Error('La santé du panneau géré sur 3000 ne peut pas être vérifiée ; .env inchangé.');
  }
  const snapshot = await inspectWritableEnv(expectedFingerprint);
  let writer;
  try {
    if (!await legacyPortOccupied(snapshot.config.legacyPort)) throw new Error('Le conflit de port historique ne peut plus être confirmé ; .env inchangé.');
    const backup = await privateBackup(snapshot.bytes);
    if (!await verifiedHealth(pid, DEFAULT_PANEL_PORT)) {
      throw new Error('Le panneau n’est plus sain ; .env inchangé et sauvegarde privée conservée.');
    }
    writer = await open(envPath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    const current = await writer.stat();
    const pathInfo = await lstat(envPath);
    const verification = Buffer.alloc(snapshot.bytes.length);
    const read = await snapshot.reader.read(verification, 0, verification.length, 0);
    if (!sameStat(snapshot.initial, current) || !sameStat(snapshot.initial, pathInfo) ||
      read.bytesRead !== snapshot.bytes.length || !verification.equals(snapshot.bytes)) {
      throw new Error('.env a changé pendant la sauvegarde ; récupération annulée.');
    }
    try {
      const written = await writer.write(snapshot.addition);
      if (written.bytesWritten !== snapshot.addition.length) throw new Error('Écriture partielle.');
      await writer.sync();
      const final = await writer.stat();
      if (final.uid !== snapshot.initial.uid || final.gid !== snapshot.initial.gid ||
        (final.mode & 0o7777) !== (snapshot.initial.mode & 0o7777) ||
        final.size !== snapshot.bytes.length + snapshot.addition.length) {
        throw new Error('Métadonnées ou taille modifiées.');
      }
    } catch {
      // Roll back only when the entire file still consists of our exact
      // snapshot plus a prefix of our append. Never truncate someone else's
      // concurrent edit; the private backup remains available in either case.
      let restored = false;
      try {
        const currentStat = await writer.stat();
        const currentPath = await lstat(envPath);
        const extra = currentStat.size - snapshot.bytes.length;
        if (currentStat.dev === snapshot.initial.dev && currentStat.ino === snapshot.initial.ino &&
          currentStat.uid === snapshot.initial.uid && currentStat.gid === snapshot.initial.gid &&
          currentStat.mode === snapshot.initial.mode && currentStat.nlink === 1 &&
          sameStat(currentStat, currentPath) && extra >= 0 && extra <= snapshot.addition.length) {
          const contents = Buffer.alloc(currentStat.size);
          const actual = await snapshot.reader.read(contents, 0, contents.length, 0);
          const expected = Buffer.concat([snapshot.bytes, snapshot.addition.subarray(0, extra)]);
          if (actual.bytesRead === contents.length && contents.equals(expected) && sameStat(currentStat, await writer.stat())) {
            await writer.truncate(snapshot.bytes.length);
            await writer.sync();
            restored = true;
          }
        }
      } catch { /* Leave concurrent changes alone and point to the backup. */ }
      throw new Error(restored
        ? 'Écriture .env impossible ; contenu initial restauré et sauvegarde privée conservée.'
        : 'Écriture .env possiblement incomplète ; vérifie le fichier et restaure au besoin sa sauvegarde privée.');
    }
    console.log(path.basename(backup));
  } finally {
    if (writer) await writer.close();
    await snapshot.reader.close();
  }
}

async function readFingerprint() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk.toString();
  return input.trim();
}

try {
  const [command, first, second] = process.argv.slice(2);
  switch (command) {
    case 'inspect': {
      const config = await readConfig();
      console.log([config.port, config.source, config.legacyPort, Number(config.tokenValid), Number(config.invalidConfig || config.issues.length > 0), config.deferredProvider, config.fingerprint].join(' '));
      break;
    }
    case 'data-dir': console.log(dataDirectory(scanEnvironment((await readEnvironment()).toString('utf8')))); break;
    case 'legacy': {
      const config = await readConfig();
      if (!config.legacyPort || !await legacyPortOccupied(config.legacyPort)) process.exitCode = 1;
      break;
    }
    case 'preflight': await preflight(await readFingerprint()); break;
    case 'bind': await checkBind(portArgument(first)); break;
    case 'is-panel': if (!isPanelProcess(first)) process.exitCode = 1; break;
    case 'owns': if (!listeningPorts(first).includes(portArgument(second))) process.exitCode = 1; break;
    case 'ports': console.log(listeningPorts(first).join(' ')); break;
    case 'find': console.log(findPanels().join(' ')); break;
    case 'health': if (!await verifiedHealth(first, portArgument(second))) process.exitCode = 1; break;
    case 'recover': await recover(first, await readFingerprint()); break;
    default: throw new Error('Commande interne de port inconnue.');
  }
} catch (error) {
  if (['EADDRINUSE', 'ENOENT', 'ESRCH'].includes(error?.code) && ['bind', 'is-panel', 'owns', 'health'].includes(process.argv[2])) process.exitCode = 1;
  else {
    // Never include environment values, raw logs or process command lines.
    console.error(error?.code || error?.message || 'Vérification du panneau impossible.');
    process.exitCode = 2;
  }
}
