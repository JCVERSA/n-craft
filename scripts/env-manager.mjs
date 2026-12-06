#!/usr/bin/env node
/**
 * `ncraft env` helper.
 *
 * Non-interactive subcommands keep their historical names, output shape, and
 * exit codes so existing scripts and automation keep working:
 *   init, list, get, set, set-stdin, unset, edit(handled in Bash),
 *   migrate-tunnel-provider-default
 *
 * New, additive subcommands:
 *   validate, status, add, reset, paths, backup-list
 *
 * Secrets are masked unless `--reveal` is passed explicitly to `get`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_KEYS, SECRET_KEYS, isSecretKey } from './env-schema.mjs';
import { colorEnabled, createTheme, maskSecret, truncate } from './env-format.mjs';
import * as service from './env-service.mjs';
import { EnvWizard, createTerminalIO } from './env-wizard.mjs';

const appDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { envPath, examplePath } = service.resolvePaths(appDirectory);

function fail(message) {
  const error = new Error(message);
  error.userFacing = true;
  throw error;
}

/** Read a whole stdin stream as a value (used by the masked prompts). */
async function readStdin() {
  let value = '';
  for await (const chunk of process.stdin) value += chunk.toString();
  return value;
}

const commands = {
  async init() {
    const result = await service.initEnvironment({ envPath, examplePath });
    console.log(result.output);
    if (result.tokenGenerated) {
      console.log('Pour afficher le jeton sur cette machine : ncraft env get PANEL_TOKEN --reveal');
    }
  },

  async list() {
    const snapshot = await service.inspect(envPath);
    for (const { entry, storedValue } of snapshot.known) {
      const shown = entry.secret
        ? (storedValue ? maskSecret(storedValue) : '(non défini)')
        : (storedValue || '(non défini)');
      console.log(`${entry.key}=${shown}`);
      console.log(`  ${entry.describe}`);
    }
    for (const item of snapshot.unknown) {
      const shown = item.secret ? (item.value ? maskSecret(item.value) : '(vide)') : (item.value || '(vide)');
      console.log(`${item.key}=${shown}  (clé avancée)`);
    }
  },

  async get(args) {
    const key = args[0];
    if (!key) fail('Usage : ncraft env get CLE [--reveal]');
    const value = await service.getValue(envPath, key);
    const reveal = args.includes('--reveal');
    if (value === '') {
      console.log('');
      return;
    }
    console.log(isSecretKey(key) && !reveal ? maskSecret(value) : value);
  },

  async set(args) {
    if (args.length < 2) fail('Usage : ncraft env set CLE VALEUR');
    const [key, ...valueParts] = args;
    service.assertNotOnCommandLine(key);
    const value = valueParts.join(' ');
    const refusal = service.checkAssignment(key, value);
    if (refusal) fail(refusal);
    await service.setVariable(envPath, key, value, { force: true });
    console.log(`${key} mis à jour dans .env (permissions 0600).`);
  },

  async 'set-stdin'(args) {
    const key = args[0];
    if (!key || args.length !== 1) fail('Usage interne : ncraft env set-stdin CLE < valeur');
    const refusal = service.checkAssignment(key, '');
    if (refusal && !SECRET_KEYS.includes(key)) fail(refusal);
    const value = await readStdin();
    await service.setVariable(envPath, key, value, { force: true });
    console.log(`${key} mis à jour dans .env (permissions 0600).`);
  },

  async unset(args) {
    const key = args[0];
    if (!key) fail('Usage : ncraft env unset CLE');
    const result = await service.unsetVariable(envPath, key);
    if (!result.existed) {
      console.log(`${key} était absente de .env ; rien n’a changé.`);
      return;
    }
    console.log(`${key} supprimée de .env.`);
    if (result.backup) console.log(`Sauvegarde : ${result.backup}`);
  },

  async add(args) {
    const key = args[0];
    if (!key) fail('Usage : ncraft env add CLE VALEUR (ou sans VALEUR pour une saisie masquée)');
    if (KNOWN_KEYS.includes(key)) fail(`${key} est une variable connue ; utilise ncraft env set ${key}.`);
    if (SECRET_KEYS.includes(key) || isSecretKey(key)) {
      fail(`Utilise la saisie masquée du menu interactif pour ajouter ${key}.`);
    }
    const value = args.slice(1).join(' ');
    if (!value) fail('Valeur vide : une variable n’est jamais créée sans valeur.');
    const refusal = service.checkAssignment(key, value);
    if (refusal) fail(refusal);
    const exists = (await service.loadDocument(envPath)).has(key);
    if (exists) fail(`${key} existe déjà ; utilise ncraft env set ${key} VALEUR.`);
    await service.setVariable(envPath, key, value, { force: true });
    console.log(`${key} ajoutée à .env (permissions 0600).`);
  },

  async reset(args) {
    const key = args[0];
    if (!key) fail('Usage : ncraft env reset CLE');
    const entry = service.VARIABLE_BY_KEY.get(key);
    if (!entry) fail(`${key} n’est pas une variable connue : aucun défaut documenté.`);
    if (!entry.default) fail(`${key} n’a pas de valeur par défaut documentée.`);
    await service.setVariable(envPath, key, entry.default, { force: true });
    console.log(`${key} rétablie au défaut documenté (${entry.default}).`);
  },

  async validate(args) {
    const json = args.includes('--json');
    const report = await service.validateConfiguration({ envPath, examplePath });
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const theme = createTheme(colorEnabled({ isTTY: process.stdout.isTTY }));
      const labels = { VALID: 'VALIDE     ', WARNING: 'AVERTISSEM.', ERROR: 'ERREUR     ', OPTIONAL: 'OPTIONNEL  ' };
      for (const result of report.results) {
        console.log(`${(labels[result.level] ?? result.level).padEnd(11)} ${result.key.padEnd(30)} ${result.message}`);
      }
      console.log(
        `\n${report.counts.valid} valide(s), ${report.counts.warning} avertissement(s), `
          + `${report.counts.error} erreur(s), ${report.counts.optional} optionnel(s) non défini(s).`,
      );
    }
    if (!report.ok) process.exitCode = 1;
  },

  async status() {
    const snapshot = await service.inspect(envPath);
    const unknown = snapshot.unknown.length;
    let configured = 0;
    for (const { entry, storedValue } of snapshot.known) {
      const configuredHere = storedValue !== undefined && storedValue !== '';
      if (configuredHere) configured += 1;
      const state = entry.secret
        ? (configuredHere ? 'CONFIGURÉ' : 'NON DÉFINI')
        : (configuredHere ? truncate(storedValue, 32) : '(défaut)');
      console.log(`${entry.key.padEnd(30)} ${entry.secret && configuredHere ? '(masqué)' : state}`);
    }
    console.log(`\n${configured}/${snapshot.known.length} variables connues définies, ${unknown} clé(s) personnalisée(s).`);
    for (const duplicate of snapshot.duplicates) {
      console.log(`Attention : ${duplicate.key} défini plusieurs fois (lignes ${duplicate.positions.join(', ')}).`);
    }
  },

  async import() {
    const result = await service.importMissingDefaults({ envPath, examplePath });
    if (result.added.length === 0) {
      console.log('Aucune valeur par défaut manquante ; .env inchangé.');
      return;
    }
    console.log(`${result.added.length} variable(s) ajoutée(s) : ${result.added.join(', ')}`);
    if (result.backup) console.log(`Sauvegarde : ${result.backup}`);
  },

  async paths() {
    console.log(`env: ${envPath}`);
    console.log(`example: ${examplePath}`);
  },

  async 'migrate-tunnel-provider-default'() {
    const document = await service.loadDocument(envPath);
    const values = document.values();
    const marker = values.get('NCRAFT_TUNNEL_PROVIDER_MIGRATION');
    let provider = (values.get('TUNNEL_PROVIDER') ?? '').trim().toLowerCase();
    if (marker !== 'portwarp-v1') {
      if (!provider || provider === 'localtonet') {
        await service.setVariable(envPath, 'TUNNEL_PROVIDER', 'portwarp', { force: true });
        provider = 'portwarp';
      }
      await service.setVariable(envPath, 'NCRAFT_TUNNEL_PROVIDER_MIGRATION', 'portwarp-v1', { force: true });
    }
    console.log(provider || 'portwarp');
  },

  async menu() {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      const usage = [
        'Le menu interactif de `ncraft env` exige un terminal (stdin et stdout TTY).',
        '',
        'En mode non interactif, utilise les sous-commandes :',
        '  ncraft env list                 liste les variables (secrets masqués)',
        '  ncraft env get CLE [--reveal]   lit une valeur',
        '  ncraft env set CLE VALEUR       définit une valeur',
        '  ncraft env add CLE VALEUR       ajoute une variable personnalisée',
        '  ncraft env reset CLE            rétablit un défaut documenté',
        '  ncraft env unset CLE            supprime une variable',
        '  ncraft env validate [--json]    valide la configuration',
        '  ncraft env status               état résumé',
      ];
      console.log(usage.join('\n'));
      process.exitCode = 2;
      return;
    }
    const theme = createTheme(colorEnabled({ isTTY: process.stdout.isTTY }));
    const io = createTerminalIO({ theme });
    const wizard = new EnvWizard({
      envPath,
      examplePath,
      theme,
      write: io.write,
      ask: io.ask,
      askValue: io.askValue,
      restartPanel: async () => {
        const { spawnSync } = await import('node:child_process');
        const result = spawnSync(path.join(appDirectory, 'manage.sh'), ['restart'], { stdio: 'inherit' });
        if (result.status !== 0) io.write(['Le redémarrage a échoué ; lance `ncraft restart` manuellement.']);
      },
      openEditor: async () => {
        const { spawnSync } = await import('node:child_process');
        io.close();
        const editor = process.env.EDITOR || 'vi';
        spawnSync(editor, [envPath], { stdio: 'inherit', shell: false });
      },
    });
    try {
      await wizard.run();
    } finally {
      io.close();
    }
  },

  help() {
    console.log('Usage : ncraft env [menu | list | get CLE [--reveal] | set CLE VALEUR | add CLE VALEUR]');
    console.log('              [reset CLE | unset CLE | validate [--json] | status | import | paths | edit]');
    console.log('Sans sous-commande, ouvre le gestionnaire interactif. Les secrets sont masqués par défaut.');
    console.log('');
    console.log('Variables masquées automatiquement :');
    console.log(`  ${SECRET_KEYS.join(', ')}`);
  },
};

async function main() {
  const [command = 'menu', ...args] = process.argv.slice(2);
  // `ncraft env` with no argument opens the wizard; the wizard itself explains
  // the non-interactive subcommands when no TTY is available.
  const name = command === '--help' || command === '-h' ? 'help' : command;
  const handler = commands[name];
  if (!handler) {
    const known = Object.keys(commands).join(', ');
    fail(`Sous-commande env inconnue : ${name}. Sous-commandes : ${known}.`);
  }
  await handler(args);
}

main().catch((error) => {
  const message = error?.userFacing ? error.message : `Erreur .env : ${error?.message ?? error}`;
  console.error(message);
  process.exitCode = 1;
});
