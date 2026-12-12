#!/usr/bin/env node
/** Conservative uninstaller; only operates on the verified clone containing this file. */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, readFileSync, readdirSync } from 'node:fs';
import { lstat, mkdir, open, readlink, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { scanEnvironment } from '../src/envFile.mjs';
import { binDirectories, fingerprint, launcherIdentity, readManifest, safeParents, same, verifyRoot, within } from './install-manifest.mjs';
import { binaryInUse, collectChildren, inspectProcesses, stillAlive, verifiedPanel } from './uninstall-processes.mjs';

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockName = '.ncraft-uninstall.lock';
const binaryNames = new Set(['pwrp', 'playit', 'playitd']);
const fields = ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs'];
const show = (value) => JSON.stringify(value);
const say = (message) => console.log(message);
const warn = (message) => console.error(`AVERTISSEMENT : ${message}`);
class SafetyError extends Error {}
function fail(message) { throw new SafetyError(message); }
async function optional(file) { try { return await lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }

function usage() {
  say(`Usage : ncraft uninstall [--dry-run] [--purge] [--yes]
  --dry-run  Affiche les actions sans modification ni arrêt.
  --purge    Supprime aussi les données DANS le clone (irréversible).
  --yes      Confirme explicitement sans prompt, même pour --purge.
  --help     Affiche cette aide.
Sans --purge, le clone entier est déplacé dans une sauvegarde voisine.
Les données externes, paquets partagés et tunnels indépendants sont conservés.`);
}
function parse(args) {
  const options = { dryRun: false, purge: false, yes: false, help: false };
  for (const arg of args) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--purge') options.purge = true;
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else fail('Option inconnue ; utilise ncraft uninstall --help.');
  }
  return options;
}
function mounts() {
  let lines;
  try { lines = readFileSync('/proc/self/mountinfo', 'utf8').split('\n'); }
  catch { fail('Impossible de vérifier les montages Linux.'); }
  let nested = false;
  let hidden = false;
  for (const line of lines) {
    const parts = line.split(' ');
    if (parts.length < 7) continue;
    const target = parts[4].replace(/\\([0-7]{3})/g, (_, digits) => String.fromCharCode(Number.parseInt(digits, 8)));
    if (path.isAbsolute(target) && within(root, target)) nested = true;
    if (target === '/proc' && /(?:^|[ ,])hidepid=(?!0(?:[ ,]|$)|off(?:[ ,]|$))[^ ,]+/.test(line)) hidden = true;
  }
  return { nested, hidden };
}
async function paths() {
  let values = Object.create(null);
  let known = true;
  try {
    const entry = await optional(path.join(root, '.env'));
    const vault = await optional(path.join(root, '.env.vault'));
    if (vault || (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.size > 4 * 1024 * 1024))) known = false;
    else if (entry) {
      const file = await open(path.join(root, '.env'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await file.stat();
        const bytes = await file.readFile();
        const text = bytes.toString('utf8');
        if (!same(entry, before) || !same(before, await file.stat()) || !Buffer.from(text).equals(bytes) || text.includes('\0')) known = false;
        else {
          const scan = scanEnvironment(text);
          if (scan.issues.length) known = false;
          else values = scan.values;
        }
      } finally { await file.close(); }
    }
  } catch { known = false; }
  function resolve(key, fallback) {
    const value = process.env[key] !== undefined ? process.env[key] : known ? values[key] : undefined;
    if (value === undefined && !known) return null;
    const result = value?.trim() || fallback;
    if (/[\0\r\n]/.test(result)) return null;
    return path.resolve(root, result);
  }
  return { known, data: resolve('DATA_DIR', 'data'), server: resolve('BEDROCK_SERVER_DIR', 'bedrock/server') };
}
async function lifecycleLock(data) {
  if (!data) return 'unknown';
  let current = path.parse(data).root;
  for (const part of data.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const entry = await optional(current).catch(() => 'unknown');
    if (!entry) return 'missing';
    if (entry === 'unknown' || entry.isSymbolicLink() || !entry.isDirectory()) return 'unknown';
  }
  try { return await optional(path.join(data, '.panel-lifecycle.lock')) ? 'locked' : 'clear'; }
  catch { return 'unknown'; }
}
function snapshot(server) {
  try { return inspectProcesses(root, server); }
  catch { fail('Impossible de vérifier les processus Linux.'); }
}
async function assets() {
  let manifest = null;
  let invalid = false;
  try { manifest = await readManifest(root); } catch { invalid = true; }
  const launchers = [];
  const conflicts = [];
  for (const dir of binDirectories()) {
    const file = path.join(dir, 'ncraft');
    const info = await optional(file).catch(() => 'unknown');
    if (!info) continue;
    try { launchers.push({ path: file, ...await launcherIdentity(root, file) }); }
    catch { conflicts.push(file); }
  }
  const binaries = [];
  const retained = [];
  if (manifest && manifest.ownerUid === process.geteuid()) {
    for (const entry of manifest.binaries) {
      if (!entry || typeof entry !== 'object' || !binaryNames.has(entry.name) || typeof entry.path !== 'string' ||
          !path.isAbsolute(entry.path) || path.resolve(entry.path) !== entry.path || path.basename(entry.path) !== entry.name ||
          !binDirectories().includes(path.dirname(entry.path)) || entry.uid !== manifest.ownerUid ||
          !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '') || fields.some((key) => typeof entry[key] !== 'number' || !Number.isFinite(entry[key]))) {
        invalid = true;
        continue;
      }
      try {
        const actual = await fingerprint(entry.path);
        if (same(entry, actual, ['sha256'])) binaries.push(entry); else retained.push(entry.path);
      } catch (error) { if (error.code !== 'ENOENT') retained.push(entry.path); }
    }
  } else if (manifest) invalid = true;
  return { manifest, invalid, launchers, binaries, retained, conflicts };
}
async function operationLocks() {
  const names = ['.ncraft-manifest.lock', '.ncraft-installer.lock', '.ncraft-portwarp-install.lock', '.ncraft-manager.lock'];
  const results = await Promise.all(names.map(async (name) => await optional(path.join(root, name)) ? name : null));
  return results.filter(Boolean);
}
function blockers(processes, mount, lifecycle, uninstall, operations, runtime) {
  const list = [];
  if (mount.nested) list.push('montage dans ou sur le clone');
  if (mount.hidden) list.push('/proc masque des processus');
  if (lifecycle === 'locked') list.push('verrou lifecycle existant');
  if (lifecycle === 'unknown' || !runtime.data || !runtime.server) list.push('configuration des chemins ou verrou lifecycle non vérifiable');
  if (uninstall) list.push('verrou de désinstallation existant');
  if (operations.length) list.push(`opération en cours ou verrou à inspecter : ${operations.join(', ')}`);
  if (processes.related.length) list.push(`processus non gérés PID ${processes.related.join(', ')}`);
  if (processes.uncertain.length) list.push(`processus non vérifiables PID ${processes.uncertain.join(', ')}`);
  if (list.length) fail(`Opération refusée (${list.join(' ; ')}) ; résous ces obstacles avant de réessayer.`);
}
async function confirmation(purge, yes) {
  if (yes) return true;
  process.stdout.write(purge ? 'Purge irréversible : saisis exactement PURGE pour confirmer : ' : 'Confirmer la désinstallation et la sauvegarde ? [oui/N] : ');
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let answer = '';
  for await (const line of input) { answer = line.trim(); break; }
  input.close();
  return purge ? answer === 'PURGE' : /^(oui|o|yes|y)$/i.test(answer);
}
async function stopPanels(initial, server) {
  if (!initial.panels.length) return snapshot(server);
  const tracked = new Map(initial.panels.map((panel) => [`${panel.pid}:${panel.start}`, { pid: panel.pid, start: panel.start }]));
  collectChildren(initial, tracked);
  for (const panel of initial.panels) {
    if (!verifiedPanel(root, panel)) {
      const current = snapshot(server).processes.get(panel.pid);
      if (!current || current.start !== panel.start) continue;
      fail('L’identité du panneau a changé ; aucun autre processus ne sera signalé.');
    }
    try { process.kill(panel.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') fail('Arrêt gracieux impossible ; installation conservée.'); }
    say(`  Arrêt gracieux demandé au panneau vérifié PID ${panel.pid}.`);
  }
  const deadline = Date.now() + 35_000;
  while (true) {
    const current = snapshot(server);
    collectChildren(current, tracked);
    const alive = [...tracked.values()].filter((identity) => stillAlive(current.processes, identity));
    if (!alive.length) return current;
    if (Date.now() >= deadline) fail(`Arrêt incomplet (PID ${alive.map((item) => item.pid).join(', ')}) ; aucun arrêt forcé et installation conservée.`);
    await delay(200);
  }
}
async function removeBinaries(records, server) {
  for (const entry of records) {
    const current = snapshot(server);
    if (current.panels.length || current.related.length || current.uncertain.length) fail('Un processus nouveau ou non vérifié est apparu ; installation conservée.');
    if (binaryInUse(current, entry)) { warn(`Binaire potentiellement utilisé, conservé : ${show(entry.path)}.`); continue; }
    try {
      const actual = await fingerprint(entry.path);
      if (!same(entry, actual, ['sha256']) || !same(entry, await lstat(entry.path))) { warn(`Binaire modifié, conservé : ${show(entry.path)}.`); continue; }
      await unlink(entry.path);
      say(`  Binaire vérifié supprimé : ${show(entry.path)}.`);
    } catch (error) {
      if (error.code !== 'ENOENT') fail(`Suppression du binaire vérifié impossible (${error.code || 'échec'}) ; installation conservée.`);
    }
  }
}
async function removeLaunchers(launchers) {
  let failed = false;
  for (const entry of launchers) {
    try {
      await safeParents(path.dirname(entry.path));
      const current = await optional(entry.path);
      if (!current) continue;
      if (!current.isSymbolicLink() || !same(entry, current) || await readlink(entry.path) !== entry.link) {
        warn(`Lanceur modifié, conservé : ${show(entry.path)}.`); failed = true; continue;
      }
      await unlink(entry.path);
      say(`  Lanceur vérifié supprimé : ${show(entry.path)}.`);
    } catch (error) {
      if (error.code !== 'ENOENT') { warn(`Impossible de supprimer le lanceur ${show(entry.path)}.`); failed = true; }
    }
  }
  return failed;
}
async function backupClone(destination, identity) {
  await mkdir(destination, { mode: 0o700 });
  const reservation = await lstat(destination);
  try {
    const current = await lstat(root);
    const target = await lstat(destination);
    if (current.dev !== identity.dev || current.ino !== identity.ino || current.isSymbolicLink() ||
        target.dev !== reservation.dev || target.ino !== reservation.ino || !target.isDirectory() || readdirSync(destination).length) {
      fail('L’installation ou la destination de sauvegarde a changé.');
    }
    await rename(root, destination);
  } catch (error) {
    const current = await optional(destination).catch(() => null);
    if (current && current.dev === reservation.dev && current.ino === reservation.ino) await rmdir(destination).catch(() => undefined);
    throw error;
  }
}
async function purgeClone(identity) {
  const current = await lstat(root);
  if (current.dev !== identity.dev || current.ino !== identity.ino || current.isSymbolicLink() || mounts().nested) fail('Installation ou montages modifiés ; purge annulée.');
  try {
    await execute('/usr/bin/rm', ['--recursive', '--force', '--one-file-system', '--preserve-root=all', '--', root], {
      env: { PATH: '/usr/bin:/bin', LANG: 'C' }, maxBuffer: 64 * 1024,
    });
  } catch (error) { fail(`Purge incomplète (${error.code || 'échec'}) ; inspecte les restes avant de réessayer.`); }
  if (await optional(root)) fail('Le répertoire existe encore ; purge incomplète.');
}
async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) { usage(); return; }
  let rootInfo;
  try { rootInfo = await verifyRoot(root); }
  catch { fail('Installation non vérifiée (propriétaire, chemin, fichiers ou origine Git) ; aucune suppression.'); }
  const backup = path.join(path.dirname(root), `${path.basename(root)}-ncraft-backup-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(6).toString('hex')}`);
  const owned = await assets();
  const runtime = await paths();
  const mount = mounts();
  const lifecycle = await lifecycleLock(runtime.data);
  const uninstallLock = await optional(path.join(root, lockName));
  const locks = await operationLocks();
  const processes = snapshot(runtime.server);
  say(options.dryRun ? 'PLAN — simulation, aucune modification :' : 'PLAN de désinstallation :');
  say(`  Installation vérifiée : ${show(root)}.`);
  say(`  Panneaux vérifiés à arrêter gracieusement : ${processes.panels.length}.`);
  if (options.purge) {
    say('  ATTENTION : PURGE IRRÉVERSIBLE de TOUS les fichiers dans le clone, y compris .env, secrets, mondes, sauvegardes et modifications locales.');
    say('  Les liens ne sont pas suivis ; les montages imbriqués sont refusés.');
  } else {
    say(`  Sauvegarder le clone ENTIER hors de son emplacement actuel : ${show(backup)}.`);
    say('  La sauvegarde conserve .env, secrets, mondes, données, fichiers inconnus, code, Git et dépendances ; elle ne libère pas cet espace.');
  }
  for (const entry of owned.launchers) say(`  Supprimer le lanceur vérifié : ${show(entry.path)}.`);
  for (const entry of owned.binaries) say(`  ${binaryInUse(processes, entry) ? 'Conserver (potentiellement utilisé)' : 'Supprimer si toujours identique et inutilisé'} : ${show(entry.path)}.`);
  for (const file of owned.retained) say(`  Conserver le binaire modifié ou non vérifiable : ${show(file)}.`);
  for (const file of owned.conflicts) say(`  Conserver le lanceur non vérifié : ${show(file)}.`);
  if (!owned.manifest || owned.invalid) say('  Les binaires sans preuve fiable de création, notamment historiques, sont conservés.');
  say('  Données et secrets externes, profils shell, paquets système et sessions de tunnel indépendantes restent inchangés.');
  if (!runtime.known || !runtime.data || !runtime.server || lifecycle === 'unknown') warn('Configuration ou verrou DATA_DIR partiellement inconnu ; vérifie les opérations concurrentes.');
  if (processes.inaccessible) warn(`${processes.inaccessible} processus partiellement visibles dans /proc ; une visibilité complète est requise avant toute action.`);
  blockers(processes, mount, lifecycle, uninstallLock, locks, runtime);
  if (options.dryRun) return;
  if (!await confirmation(options.purge, options.yes)) fail('Désinstallation annulée ; aucun processus ni fichier modifié.');
  let locked = false;
  let lockInfo = null;
  let moved = false;
  let removed = false;
  let cleanupFailed = false;
  try {
    try { await mkdir(path.join(root, lockName), { mode: 0o700 }); locked = true; lockInfo = await lstat(path.join(root, lockName)); }
    catch { fail('Impossible de prendre le verrou de désinstallation.'); }
    const currentRoot = await verifyRoot(root).catch(() => fail('Identité de l’installation modifiée.'));
    if (currentRoot.dev !== rootInfo.dev || currentRoot.ino !== rootInfo.ino) fail('Installation remplacée ; opération annulée.');
    const runtimeNow = await paths();
    const before = snapshot(runtimeNow.server);
    blockers(before, mounts(), await lifecycleLock(runtimeNow.data), null, await operationLocks(), runtimeNow);
    const after = await stopPanels(before, runtimeNow.server);
    blockers(after, mounts(), await lifecycleLock(runtimeNow.data), null, await operationLocks(), runtimeNow);
    if (after.panels.length) fail('Un panneau est toujours actif ; installation conservée.');
    await removeBinaries(owned.binaries, runtimeNow.server);
    const final = snapshot(runtimeNow.server);
    blockers(final, mounts(), await lifecycleLock(runtimeNow.data), null, await operationLocks(), runtimeNow);
    if (final.panels.length) fail('Un panneau a redémarré ; installation conservée.');
    if (options.purge) {
      await purgeClone(rootInfo); removed = true;
      say('  Installation et données internes supprimées ; données externes conservées.');
    } else {
      try { await backupClone(backup, rootInfo); }
      catch (error) { if (error instanceof SafetyError) throw error; fail(`Sauvegarde atomique impossible (${error.code || 'échec'}) ; données conservées.`); }
      moved = true;
      say(`  Sauvegarde intégrale : ${show(backup)}.`);
      say('  Protège cette sauvegarde : elle peut contenir des secrets et conserve ses permissions d’origine.');
    }
    if (await removeLaunchers(owned.launchers)) fail('Désinstallation partielle : un lanceur reste à inspecter manuellement.');
  } finally {
    if (locked && !removed) {
      try {
        const lock = path.join(moved ? backup : root, lockName);
        const current = await optional(lock);
        if (current && lockInfo && current.dev === lockInfo.dev && current.ino === lockInfo.ino && current.isDirectory() && !current.isSymbolicLink()) await rmdir(lock);
        else if (current) cleanupFailed = true;
      } catch { cleanupFailed = true; }
      if (cleanupFailed) warn('Verrou de désinstallation non retiré ; inspecte-le manuellement.');
    }
  }
  if (cleanupFailed) fail('Désinstallation partielle : nettoyage du verrou impossible.');
  say('Désinstallation terminée.');
}
main().catch((error) => {
  console.error(`ERREUR : ${error instanceof SafetyError ? error.message : `Opération impossible (${error?.code || 'erreur'}).`}`);
  process.exitCode = 1;
});
