/**
 * Regression tests for the interactive `ncraft env` manager.
 *
 * Nothing here prints a real secret at any point: every fixture uses obviously
 * fake values, and the assertions look for absence, not content.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  CATEGORIES,
  KNOWN_KEYS,
  SECRET_KEYS,
  VARIABLES,
  VARIABLE_BY_KEY,
  isSecretKey,
  validateValue,
} from '../scripts/env-schema.mjs';
import { EnvDocument, encodeValue, parseQuote, saveDocument, backupEnv } from '../scripts/env-doc.mjs';
import {
  SECRET_PLACEHOLDER,
  createTheme,
  displayValue,
  maskSecret,
  renderCategoryTable,
  renderMainMenu,
  renderValidationReport,
  statusOf,
} from '../scripts/env-format.mjs';
import * as service from '../scripts/env-service.mjs';
import { EnvWizard, readHiddenLine } from '../scripts/env-wizard.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperSource = path.join(projectRoot, 'scripts', 'env-manager.mjs');
const exampleSource = path.join(projectRoot, '.env.example');
const fakeToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const plain = createTheme(false);

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncraft-envwiz-'));
  await mkdir(path.join(root, 'scripts'));
  for (const script of ['env-manager.mjs', 'env-schema.mjs', 'env-doc.mjs', 'env-format.mjs', 'env-service.mjs', 'env-wizard.mjs']) {
    await copyFile(path.join(projectRoot, 'scripts', script), path.join(root, 'scripts', script));
  }
  await copyFile(exampleSource, path.join(root, '.env.example'));
  return root;
}

function invoke(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'env-manager.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

/**
 * Scripted wizard: answers are consumed in order from `questions`, while values
 * typed into a "Nouvelle valeur" prompt come from `typed` (in order).
 * Secrets are never rendered, so collecting output cannot leak them.
 */
interface Harness {
  wizard: EnvWizard;
  lines: string[];
  output: () => string;
  /** Queue values for upcoming free-text/secret prompts. */
  queueValues: (...queue: string[]) => void;
}

function scriptedWizard(root: string, questions: string[]): Harness {
  const lines: string[] = [];
  const typed: string[] = [];
  let position = 0;
  const wizard = new EnvWizard({
    envPath: path.join(root, '.env'),
    examplePath: path.join(root, '.env.example'),
    theme: plain,
    write: (batch) => { lines.push(...(Array.isArray(batch) ? batch : [batch])); },
    ask: async () => {
      const next = questions[position];
      position += 1;
      return next === undefined ? 'q' : next;
    },
    askValue: async () => {
      const next = typed.shift();
      return next === undefined ? '' : next;
    },
  });
  return {
    wizard,
    lines,
    output: () => lines.join('\n'),
    queueValues: (...queue: string[]) => { typed.push(...queue); },
  };
}

interface ReportEntry { key: string; level: string; message: string }
interface ValidationJson {
  results: ReportEntry[];
  counts: { valid: number; warning: number; error: number; optional: number };
  ok: boolean;
}

/** Parse `env validate --json`, failing loudly on a broken report. */
function parseReport(stdout: string): ValidationJson {
  const report = JSON.parse(stdout) as ValidationJson;
  assert.ok(Array.isArray(report.results), 'validation report must contain results');
  return report;
}

// ---------------------------------------------------------------------------
// 1. Schema integrity: categories, secrets, and full variable coverage
// ---------------------------------------------------------------------------

test('every variable belongs to a declared category and has a description', () => {
  const categoryIds = new Set(CATEGORIES.map((entry) => entry.id));
  for (const entry of VARIABLES) {
    assert.ok(categoryIds.has(entry.category), `${entry.key} has an unknown category`);
    assert.ok(entry.describe && entry.describe.length > 8, `${entry.key} needs a description`);
    assert.ok(entry.label, `${entry.key} needs a label`);
    assert.equal(typeof entry.restart, 'boolean', `${entry.key} must declare a restart requirement`);
  }
});

test('variable keys are unique, upper-case, and reachable from a category', () => {
  const seen = new Set();
  for (const entry of VARIABLES) {
    assert.match(entry.key, /^[A-Z][A-Z0-9_]*$/);
    assert.ok(!seen.has(entry.key), `${entry.key} is declared twice`);
    seen.add(entry.key);
    assert.ok(VARIABLES.some((candidate) => candidate.category === entry.category), entry.key);
  }
  assert.equal(seen.size, VARIABLES.length);
});

test('every key documented in .env.example is known to the schema (and vice versa)', async () => {
  const example = new EnvDocument(await readFile(exampleSource, 'utf8'));
  const documented = new Set([...example.values().keys(), ...example.commentedValues().keys()]);
  // Internal bookkeeping keys are intentionally undocumented.
  const undocumentedSchemaKeys = (VARIABLES as ReadonlyArray<{ key: string; internal?: boolean; legacy?: boolean }>)
    .filter((entry) => entry.internal || entry.legacy)
    .map((entry) => entry.key);
  for (const key of documented) {
    assert.ok(KNOWN_KEYS.includes(key), `.env.example documents ${key} but the schema does not know it`);
  }
  for (const key of KNOWN_KEYS) {
    if (undocumentedSchemaKeys.includes(key)) continue;
    assert.ok(documented.has(key), `${key} is in the schema but missing from .env.example`);
  }
});

test('regression: no parallel key/description arrays remain in manage.sh', async () => {
  // The original bug was `descriptions[$i]: unbound variable`; the menu now
  // derives everything from the schema, so these arrays must be gone for good.
  const manage = await readFile(path.join(projectRoot, 'manage.sh'), 'utf8');
  assert.doesNotMatch(manage, /^\s*keys=\(/m, 'Bash keys array must not come back');
  assert.doesNotMatch(manage, /^\s*descriptions=\(/m, 'Bash descriptions array must not come back');
  assert.match(manage, /node "\$ENV_HELPER" menu/, 'the menu must delegate to the JS manager');
});

test('every menu key is described by the metadata table', async () => {
  const helper = await readFile(helperSource, 'utf8');
  assert.doesNotMatch(helper, /\bknown\s*=\s*\[/, 'the duplicate key list must not come back');
  for (const category of CATEGORIES) {
    const entries = VARIABLES.filter((entry) => entry.category === category.id);
    for (const entry of entries) {
      assert.ok(entry.describe.trim().length > 0, `${entry.key} in ${category.id} lacks a description`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Main menu rendering and category navigation
// ---------------------------------------------------------------------------

test('main menu renders every category and action with stable numbering', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  const { wizard, output } = scriptedWizard(root, ['15']);
  await wizard.run();
  const text = output();
  for (const category of CATEGORIES) {
    assert.ok(text.includes(category.title), `menu must list ${category.title}`);
  }
  for (const label of ['Voir toutes les variables', 'Ajouter une variable personnalisée', 'Valider la configuration', 'Quitter']) {
    assert.ok(text.includes(label), `menu must list « ${label} »`);
  }
  // Numbers must be unique and sequential (the old menu drifted out of range).
  const numbers = [...text.matchAll(/^\s*(\d+)\)/gm)].map((match) => Number(match[1]));
  const unique = [...new Set(numbers)];
  assert.deepEqual(unique, Array.from({ length: unique.length }, (_, index) => index + 1));
});

test('category navigation lists only that category and returns cleanly', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nPORT=3000\n`, { mode: 0o600 });

  const { wizard, output } = scriptedWizard(root, ['2', 'b', '15']);
  await wizard.run();
  const text = output();
  assert.ok(text.includes('PANEL_TOKEN'), 'dashboard category must show PANEL_TOKEN');
  assert.ok(!text.includes('GEMINI_API_KEY'), 'dashboard category must not leak AI variables');
  assert.ok(text.includes('Nebula Craft — Configuration'), 'must return to the main menu');
});

test('every supported variable is reachable through the "all variables" screen', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  const { wizard, output } = scriptedWizard(root, ['9', 'b', '15']);
  await wizard.run();
  const text = output();
  for (const entry of VARIABLES as ReadonlyArray<{ key: string }>) {
    assert.ok(text.includes(entry.key), `${entry.key} must be reachable`);
  }
});

test('legacy proxy values are preserved but omitted from the catalog and default imports', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  const examplePath = path.join(root, '.env.example');
  const original = `# keep old values\nPANEL_TOKEN=${fakeToken}\nPANEL_ORIGIN='https://panel.example.test'\nPANEL_TRUST_PROXY=invalid-old-value\nCUSTOM_FLAG=kept\n`;
  await writeFile(envPath, original, { mode: 0o600 });
  const snapshot = await service.inspect(envPath);
  assert.equal(snapshot.values.get('PANEL_ORIGIN'), 'https://panel.example.test');
  assert.equal(snapshot.values.get('PANEL_TRUST_PROXY'), 'invalid-old-value');
  assert.equal(snapshot.known.some((item) => item.entry.key === 'PANEL_ORIGIN' || item.entry.key === 'PANEL_TRUST_PROXY'), false);
  assert.equal(snapshot.unknown.some((item) => item.key === 'PANEL_ORIGIN' || item.key === 'PANEL_TRUST_PROXY'), false);
  const report = await service.validateConfiguration({ envPath, examplePath });
  assert.equal(report.ok, true);
  assert.equal(report.results.some((item) => item.key === 'PANEL_ORIGIN' || item.key === 'PANEL_TRUST_PROXY'), false);
  const { wizard, output } = scriptedWizard(root, ['9', 'b', '15']);
  await wizard.run();
  assert.doesNotMatch(output(), /PANEL_ORIGIN|PANEL_TRUST_PROXY/);
  assert.equal(await readFile(envPath, 'utf8'), original);

  // Old templates must not reintroduce retired defaults either.
  await writeFile(examplePath, `${await readFile(examplePath, 'utf8')}\nPANEL_ORIGIN=https://old.example.test\nPANEL_TRUST_PROXY=1\n`);
  const freshPath = path.join(root, 'fresh.env');
  await writeFile(freshPath, `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });
  const imported = await service.importMissingDefaults({ envPath: freshPath, examplePath });
  assert.equal(imported.added.includes('PANEL_ORIGIN'), false);
  assert.equal(imported.added.includes('PANEL_TRUST_PROXY'), false);
  assert.doesNotMatch(await readFile(freshPath, 'utf8'), /PANEL_ORIGIN|PANEL_TRUST_PROXY/);
});

// ---------------------------------------------------------------------------
// 3. Variable browser states, masking, and status
// ---------------------------------------------------------------------------

test('missing and configured values get distinct statuses', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const token = VARIABLE_BY_KEY.get('PANEL_TOKEN')!;
  const optional = VARIABLE_BY_KEY.get('GEMINI_API_KEY')!;

  assert.equal(statusOf(token, fakeToken, null).code, 'CONFIGURED');
  assert.equal(statusOf(optional, undefined, null).code, 'OPTIONAL');
  assert.equal(statusOf(token, undefined, null).code, 'MISSING');
  assert.equal(statusOf(token, 'short', { level: 'error' }).code, 'INVALID');
});

test('secrets are never rendered, even truncated', () => {
  const gemini = VARIABLE_BY_KEY.get('GEMINI_API_KEY')!;
  const secret = 'fake-key-value-with-many-characters';
  assert.equal(displayValue(gemini, secret), SECRET_PLACEHOLDER);
  assert.ok(!displayValue(gemini, secret).includes('fake'));
  assert.ok(!maskSecret(secret).includes('fake'));
  assert.equal(displayValue(gemini, undefined), '', 'an unset secret renders as absent, not masked');
  assert.equal(displayValue(VARIABLE_BY_KEY.get('PORT')!, '3000'), '3000');
});

test('category table shows defaults, status and restart hints', () => {
  const rows = [
    { index: 1, entry: VARIABLE_BY_KEY.get('PANEL_TOKEN')!, storedValue: fakeToken, validation: null },
    { index: 2, entry: VARIABLE_BY_KEY.get('NCRAFT_PORT')!, storedValue: undefined, validation: null },
  ];
  const text = renderCategoryTable({ title: 'Test', rows: rows as never[], theme: plain }).join('\n');
  assert.ok(text.includes('CONFIGURÉ'));
  assert.ok(text.includes('OPTIONNEL'));
  assert.ok(text.includes('défaut 3000'), 'an unset variable must show its documented default');
  assert.ok(text.includes('redémarrage requis'));
  assert.ok(!text.includes(fakeToken), 'table must never print a secret');
});

// ---------------------------------------------------------------------------
// 4. Secret handling: masked input, reveal confirmation
// ---------------------------------------------------------------------------

test('readHiddenLine never echoes the typed characters', async () => {
  const { PassThrough } = await import('node:stream');
  let rawMode: boolean | null = null;
  const written: string[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (value: boolean) => { rawMode = value; },
  });
  const pending = readHiddenLine('secret › ', {
    input: input as unknown as NodeJS.ReadStream & { fd: 0 },
    output: { write: (chunk: string) => { written.push(chunk); return true; } } as never,
  });
  input.write('ab');
  input.write('\u007fc');
  input.write('\r');
  const value = await pending;
  assert.equal(value, 'ac');
  assert.equal(rawMode, false, 'raw mode must be restored');
  const rendered = written.join('');
  assert.ok(!rendered.includes('ac'), 'keystrokes must never be written back');
});

test('masked entry stores the value while the reveal stays behind a confirmation', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });
  const secret = 'sk-fake-not-a-real-key-0001';

  // Category 3 = AI providers, variable 1 = GEMINI_API_KEY, action 1 = edit.
  let harness = scriptedWizard(root, ['3', '1', '1', '15']);
  harness.queueValues(secret);
  await harness.wizard.run();
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), new RegExp(`^GEMINI_API_KEY=${secret}$`, 'm'));
  assert.ok(!harness.output().includes(secret), 'the wizard must not echo a masked secret');

  // Reveal declined → nothing printed.
  harness = scriptedWizard(root, ['3', '1', '2', 'n', '15']);
  await harness.wizard.run();
  assert.ok(!harness.output().includes(secret), 'declining reveal must print nothing');
  assert.ok(harness.output().includes('Révélation annulée'));

  // Reveal accepted → printed exactly once, with a warning.
  harness = scriptedWizard(root, ['3', '1', '2', 'o', '15']);
  await harness.wizard.run();
  const revealed = harness.output();
  assert.equal(revealed.split(secret).length - 1, 1, 'an explicit confirmation may print it exactly once');
  assert.ok(revealed.includes('Ne colle pas cette valeur'));
});

test('an empty entry never deletes a variable', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nPORT=3000\n`, { mode: 0o600 });

  const harness = scriptedWizard(root, ['6', '2', '1', '15']);
  harness.queueValues(''); // empty: must be a no-op
  await harness.wizard.run();
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /^PORT=3000$/m, 'empty input must not remove PORT');
  assert.ok(harness.output().includes('ne supprime jamais'));
});

// ---------------------------------------------------------------------------
// 5. Add / edit / delete / reset
// ---------------------------------------------------------------------------

test('add, edit, reset and delete each behave and back up the file', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600, });

  // Add a custom (non-secret) variable through the menu.
  let harness = scriptedWizard(root, ['10', 'MY_CUSTOM_FLAG', 'hello there', '15']);
  harness.queueValues('hello there');
  await harness.wizard.run();
  assert.match(await readFile(envPath, 'utf8'), /^MY_CUSTOM_FLAG="hello there"$/m);

  // Reset a documented default.
  harness = scriptedWizard(root, ['6', '2', '1', '1500', '15']);
  harness.queueValues('1500');
  await harness.wizard.run();
  assert.match(await readFile(envPath, 'utf8'), /^PORT=1500$/m);

  // Delete with confirmation. PORT is configured and has a documented default,
  // so the action list is [edit, reset, delete, back]: delete is 3.
  harness = scriptedWizard(root, ['6', '2', '3', 'o', '15']);
  await harness.wizard.run();
  assert.doesNotMatch(await readFile(envPath, 'utf8'), /^PORT=/m, 'PORT must be deleted after confirmation');

  const backups = (await readdir(root)).filter((name) => name.startsWith('.env.backup-'));
  assert.ok(backups.length >= 2, 'each write must leave a backup');
  for (const name of backups) {
    assert.equal((await stat(path.join(root, name))).mode & 0o777, 0o600, 'backups must stay private');
  }
});

test('deleting a variable requires confirmation and keeps it when declined', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  // Action list for a configured key with a default: [edit, reset, delete, back].
  const harness = scriptedWizard(root, ['6', '2', '3', 'n', '15']);
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nPORT=1500\n`, { mode: 0o600 });
  await harness.wizard.run();
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /^PORT=1500$/m);
  assert.ok(harness.output().includes('Suppression annulée'));
});

// ---------------------------------------------------------------------------
// 6. Custom variables: validation and duplicate handling
// ---------------------------------------------------------------------------

test('custom variable names are validated and dangerous names rejected', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  for (const bad of ['lower_case', '1LEADING', 'WITH-DASH', 'WITH SPACE', '']) {
    assert.equal(service.isEnvName(bad), false, `${bad || '(empty)'} must be rejected`);
  }
  for (const good of ['MY_FLAG', 'A1', 'ALREADY_SET']) {
    assert.equal(service.isEnvName(good), true);
  }

  const harness = scriptedWizard(root, ['10', 'bad-name', '15']);
  await harness.wizard.run();
  assert.ok(harness.output().includes('Nom invalide'));
  assert.doesNotMatch(await readFile(path.join(root, '.env'), 'utf8'), /bad-name/);
});

test('adding an existing key asks before replacing and preserves it when declined', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\nMY_FLAG=original\n`, { mode: 0o600 });

  let harness = scriptedWizard(root, ['10', 'MY_FLAG', 'n', '15']);
  await harness.wizard.run();
  assert.match(await readFile(envPath, 'utf8'), /^MY_FLAG=original$/m, 'declining must keep the old value');

  harness = scriptedWizard(root, ['10', 'MY_FLAG', 'o', '15']);
  harness.queueValues('replaced');
  await harness.wizard.run();
  assert.match(await readFile(envPath, 'utf8'), /^MY_FLAG=replaced$/m, 'confirming replaces it');
  // Never duplicated.
  assert.equal((await readFile(envPath, 'utf8')).match(/^MY_FLAG=/gm)!.length, 1);
});

test('custom secret-looking keys are masked like built-in secrets', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nMY_SERVICE_TOKEN=abc123\n`, { mode: 0o600 });

  assert.equal(isSecretKey('MY_SERVICE_TOKEN'), true);
  assert.equal(isSecretKey('MY_SERVICE_PASSWORD'), true);
  assert.equal(isSecretKey('MY_PLAIN_FLAG'), false);

  const result = invoke(root, 'list');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes('abc123'), 'an unknown secret key must be masked in list');
});

// ---------------------------------------------------------------------------
// 7. .env safety: preservation, quoting, duplicates, atomic writes
// ---------------------------------------------------------------------------

test('comments, unknown keys, quoting and ordering survive an edit', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  const original = [
    '# operator notes',
    `PANEL_TOKEN=${fakeToken}`,
    'PORT="3000"  # dev value',
    "PANEL_ORIGIN='https://panel.example.test'",
    'UNKNOWN_KEY=keep me exactly',
    'export EXPORTED_FLAG=yes',
    'TRICKY="a # not a comment"',
    '',
  ].join('\n');
  await writeFile(envPath, original, { mode: 0o600 });

  await service.setVariable(envPath, 'CHATBOT_DAILY_LIMIT', '42', { force: true });
  const content = await readFile(envPath, 'utf8');
  assert.ok(content.includes('# operator notes'), 'comments are preserved');
  assert.ok(content.includes('UNKNOWN_KEY=keep me exactly'), 'unknown keys are preserved');
  assert.ok(content.includes('export EXPORTED_FLAG=yes'), 'export prefix is preserved');
  assert.ok(content.includes('PORT="3000"  # dev value'), 'untouched quoted line keeps its inline comment');
  assert.match(content, /^CHATBOT_DAILY_LIMIT=42$/m);
  assert.equal(parseQuote('"a # not a comment"'), 'a # not a comment');
});

test('quoted values and special characters round-trip exactly', () => {
  const cases = [
    'simple',
    'with space',
    'a#hash',
    'quote"inside',
    'back\\slash',
    'tab\there',
    "single'quote",
    'https://example.test/path?a=b&c=d',
  ];
  for (const value of cases) {
    const document = new EnvDocument('');
    document.set('TRICKY', value);
    const serialized = document.toString();
    const reparsed = new EnvDocument(serialized);
    assert.equal(reparsed.get('TRICKY'), value, `${value} must round-trip`);
    assert.equal(parseQuote(encodeValue(value)), value);
  }
  assert.throws(() => encodeValue('multi\nline'), /saut de ligne/);
});

test('duplicate definitions collapse to one line only when that key is written', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\nDUP=one\nOTHER=kept\nDUP=two\n`, { mode: 0o600 });

  const document = await EnvDocument.read(envPath);
  assert.deepEqual(document.duplicates(), [{ key: 'DUP', positions: [2, 4] }]);

  service.setVariable; // referenced for clarity
  const { EnvDocument: Doc } = await import('../scripts/env-doc.mjs');
  const mutable = new Doc(await readFile(envPath, 'utf8'));
  mutable.set('DUP', 'final');
  await saveDocument(envPath, mutable);
  const content = await readFile(envPath, 'utf8');
  assert.equal(content.match(/^DUP=/gm)!.length, 1, 'duplicate must collapse');
  assert.match(content, /^DUP=final$/m);
  assert.match(content, /^OTHER=kept$/m);
});

test('writes are atomic, private, and always leave a backup', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o644 });
  await chmod(envPath, 0o644);

  const result = await service.setVariable(envPath, 'PORT', '3100', { force: true });
  assert.ok(result.backup, 'a backup path must be returned');
  assert.equal((await stat(envPath)).mode & 0o777, 0o600, 'the file becomes private');
  assert.equal((await stat(result.backup)).mode & 0o777, 0o600, 'the backup is private too');
  assert.equal((await readFile(result.backup, 'utf8')).includes('PANEL_TOKEN'), true, 'backup keeps data');
  // No temporary files left behind.
  assert.equal((await readdir(root)).filter((name) => name.includes('.tmp-')).length, 0);
});

test('a symlinked .env is refused instead of rewritten', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'real.env');
  await writeFile(target, `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });
  await symlink(target, path.join(root, '.env'));

  await assert.rejects(
    () => service.setVariable(path.join(root, '.env'), 'PORT', '3101', { force: true }),
    /lien symbolique/,
  );
  assert.equal(await readFile(target, 'utf8'), `PANEL_TOKEN=${fakeToken}\n`, 'target untouched');
});

test('backups are unique even within the same second', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, 'A=1\n', { mode: 0o600 });
  const first = await backupEnv(envPath);
  const second = await backupEnv(envPath);
  assert.ok(first && second);
  assert.notEqual(first, second, 'two backups in the same second must not collide');
});

// ---------------------------------------------------------------------------
// 8. Importing defaults never overwrites
// ---------------------------------------------------------------------------

test('importing defaults only adds missing keys', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\nPORT=4321\nCHATBOT_DAILY_LIMIT=7\n`, { mode: 0o600 });

  const result = await service.importMissingDefaults({ envPath, examplePath: path.join(root, '.env.example') });
  assert.ok(result.added.includes('NCRAFT_PORT') || result.added.includes('BDS_RESTART_TIME'));
  const content = await readFile(envPath, 'utf8');
  assert.match(content, /^PORT=4321$/m, 'an existing value must never be overwritten');
  assert.match(content, /^CHATBOT_DAILY_LIMIT=7$/m);
  assert.equal(content.match(/^PORT=/gm)!.length, 1, 'import must not duplicate PORT');

  const again = await service.importMissingDefaults({ envPath, examplePath: path.join(root, '.env.example') });
  assert.deepEqual(again.added, [], 'a second import adds nothing');
});

test('importing never injects blank or placeholder values', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await service.importMissingDefaults({
    envPath: path.join(root, '.env'),
    examplePath: path.join(root, '.env.example'),
  });
  const content = await readFile(path.join(root, '.env'), 'utf8');
  assert.ok(!/^PANEL_TOKEN=$/m.test(content), 'a blank token must not be imported');
  assert.ok(!content.includes('replace-with-a-long-random-token'));
  assert.ok(!result.added.includes('PANEL_TOKEN'));
});

// ---------------------------------------------------------------------------
// 9. Validation rules
// ---------------------------------------------------------------------------

test('validation rules match the values the server actually accepts', () => {
  assert.equal(validateValue('NCRAFT_PORT', '3000'), null);
  assert.equal(validateValue('NCRAFT_PORT', '0')?.level, 'error');
  assert.equal(validateValue('NCRAFT_PORT', '70000')?.level, 'error');
  assert.equal(validateValue('NCRAFT_PORT', 'abc')?.level, 'error');
  assert.equal(validateValue('NCRAFT_PORT', '')?.level, 'error');
  assert.equal(validateValue('PORT', '8080'), null);

  assert.equal(validateValue('BDS_RESTART_ENABLED', 'true'), null);
  assert.equal(validateValue('BDS_RESTART_ENABLED', 'off'), null);
  assert.equal(validateValue('BDS_RESTART_ENABLED', 'maybe')?.level, 'error');

  assert.equal(validateValue('BDS_RESTART_TIME', '04:00'), null);
  assert.equal(validateValue('BDS_RESTART_TIME', '24:00')?.level, 'error');
  assert.equal(validateValue('BDS_RESTART_TIME', '4h00')?.level, 'error');

  assert.equal(validateValue('BDS_RESTART_TIMEZONE', 'Africa/Douala'), null);
  assert.equal(validateValue('BDS_RESTART_TIMEZONE', 'Mars/Olympus')?.level, 'error');

  assert.equal(validateValue('BDS_RESTART_WARNING_MINUTES', '5'), null);
  assert.equal(validateValue('BDS_RESTART_WARNING_MINUTES', '31')?.level, 'error');

  assert.equal(validateValue('CHATBOT_DAILY_LIMIT', '0'), null);
  assert.equal(validateValue('CHATBOT_DAILY_LIMIT', '1000000')?.level, 'error');

  assert.equal(VARIABLE_BY_KEY.has('PANEL_ORIGIN'), false);
  assert.equal(VARIABLE_BY_KEY.has('PANEL_TRUST_PROXY'), false);

  assert.equal(validateValue('TUNNEL_PROVIDER', 'portwarp'), null);
  assert.equal(validateValue('TUNNEL_PROVIDER', 'gopher')?.level, 'error');

  assert.equal(validateValue('PANEL_TOKEN', 'short')?.level, 'error');
  assert.equal(validateValue('PANEL_TOKEN', fakeToken), null);
});

test('validate command reports blocking errors and never claims a key is verified', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');

  await writeFile(envPath, 'PORT=not-a-port\n', { mode: 0o600 });
  let result = invoke(root, 'validate');
  assert.notEqual(result.status, 0, 'blocking errors must exit non-zero');
  assert.match(result.stdout, /ERREUR/);
  assert.match(result.stdout, /PANEL_TOKEN/);
  assert.match(result.stdout, /PORT/);

  await writeFile(envPath, `PANEL_TOKEN=${fakeToken}\nGEMINI_API_KEY=fake-present-key\n`, { mode: 0o600 });
  result = invoke(root, 'validate');
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /GEMINI_API_KEY .*présent \(non vérifié auprès du fournisseur\)/);
  assert.doesNotMatch(result.stdout, /fake-present-key/, 'validation must not echo key values');
});

test('a missing optional API key is never a blocking error', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });
  const result = invoke(root, 'validate', '--json');
  assert.equal(result.status, 0, result.stdout);
  const report = parseReport(result.stdout);
  const gemini = report.results.find((entry) => entry.key === 'GEMINI_API_KEY')!;
  assert.equal(gemini.level, 'OPTIONAL');
  assert.equal(report.ok, true);
});

test('tunnel consistency produces warnings, not errors', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nTUNNEL_PROVIDER=localtonet\n`, { mode: 0o600 });
  const result = invoke(root, 'validate', '--json');
  const report = parseReport(result.stdout);
  const authToken = report.results.filter((entry) => entry.key === 'LOCALTONET_AUTH_TOKEN');
  assert.ok(authToken.some((entry) => entry.level === 'WARNING'), 'a missing provider token must warn');
  assert.equal(report.counts.error, 0, 'tunnel gaps must not block startup');
});

test('validation report renders every severity distinctly', () => {
  const text = renderValidationReport({
    theme: plain,
    counts: { valid: 1, warning: 1, error: 1, optional: 1 },
    results: [
      { key: 'A', level: 'VALID', message: 'conforme.' },
      { key: 'B', level: 'WARNING', message: 'attention.' },
      { key: 'C', level: 'ERROR', message: 'bloquant.' },
      { key: 'D', level: 'OPTIONAL', message: 'non défini.' },
    ],
  }).join('\n');
  assert.ok(text.includes('VALIDE'));
  assert.ok(text.includes('AVERTISSEMENT'));
  assert.ok(text.includes('erreur(s)'));
  assert.ok(text.includes('OPTIONNEL'));
});

// ---------------------------------------------------------------------------
// 10. Non-TTY behaviour and CLI compatibility
// ---------------------------------------------------------------------------

test('non-TTY invocation explains the subcommands and exits with a usage code', () => {
  const result = spawnSync(process.execPath, [helperSource, 'menu'], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  assert.equal(result.status, 2, 'a missing TTY is a usage condition');
  assert.match(result.stdout, /exige un terminal/);
  assert.match(result.stdout, /ncraft env list/);
  assert.match(result.stdout, /ncraft env validate/);
});

test('existing CLI subcommands keep working', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  let result = invoke(root, 'init');
  assert.equal(result.status, 0, result.stderr);
  const token = (await readFile(path.join(root, '.env'), 'utf8')).match(/^PANEL_TOKEN=(.+)$/m)![1];
  assert.equal(token.length, 64);

  result = invoke(root, 'set', 'PORT', '3005');
  assert.equal(result.status, 0, result.stderr);
  result = invoke(root, 'get', 'PORT');
  assert.equal(result.stdout.trim(), '3005');
  result = invoke(root, 'get', 'PANEL_TOKEN');
  assert.ok(!result.stdout.includes(token), 'get must mask a secret by default');
  result = invoke(root, 'get', 'PANEL_TOKEN', '--reveal');
  assert.equal(result.stdout.trim(), token, '--reveal is the explicit opt-in');
  result = invoke(root, 'unset', 'PORT');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(await readFile(path.join(root, '.env'), 'utf8'), /^PORT=/m);

  result = invoke(root, 'status');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /variables connues/);
});

test('secrets are still refused as command-line arguments', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  for (const key of SECRET_KEYS) {
    const result = invoke(root, 'set', key, 'leaked-on-the-command-line');
    assert.notEqual(result.status, 0, `${key} must be refused via argv`);
    assert.match(result.stderr, /saisie masquée/);
  }
  assert.doesNotMatch(await readFile(path.join(root, '.env'), 'utf8'), /leaked-on-the-command-line/);
});

test('legacy removed key is still refused', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invoke(root, 'set', 'PLAYIT_SECRET_KEY', 'must-not-be-stored');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PLAYIT_SECRET_KEY/);
});

test('help lists every supported subcommand', () => {
  const result = spawnSync(process.execPath, [helperSource, 'help'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0);
  for (const command of ['list', 'get', 'set', 'add', 'reset', 'unset', 'validate', 'status', 'import', 'paths']) {
    assert.ok(result.stdout.includes(command), `help must document ${command}`);
  }
});

// ---------------------------------------------------------------------------
// 11. Dedicated dashboard port behaviour
// ---------------------------------------------------------------------------

test('schema and validation describe PORT as ignored by the dashboard', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nNCRAFT_PORT=3000\nPORT=8080\n`, { mode: 0o600 });

  const result = invoke(root, 'validate', '--json');
  const report = parseReport(result.stdout);
  const note = report.results.find((entry) => entry.key === 'NCRAFT_PORT' && entry.message.includes('PORT générique'));
  assert.ok(note, 'validation must state that generic PORT is ignored');
  assert.match(note.message, /ignoré/);

  // The manager must never rewrite PORT on its own.
  const content = await readFile(path.join(root, '.env'), 'utf8');
  assert.match(content, /^PORT=8080$/m);
  assert.match(content, /^NCRAFT_PORT=3000$/m);
});

test('validation rejects an explicitly blank NCRAFT_PORT rather than claiming a default', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\nNCRAFT_PORT=\n`, { mode: 0o600 });
  const result = invoke(root, 'validate', '--json');
  assert.notEqual(result.status, 0);
  const report = parseReport(result.stdout);
  assert.ok(report.results.some((entry) => entry.key === 'NCRAFT_PORT' && entry.level === 'ERROR'));
});

test('NCRAFT_PORT is editable from the interactive manager', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  // Category 6 = Network & services, variable 1 = NCRAFT_PORT.
  const harness = scriptedWizard(root, ['6', '1', '1', '15']);
  harness.queueValues('3100');
  await harness.wizard.run();
  assert.match(await readFile(path.join(root, '.env'), 'utf8'), /^NCRAFT_PORT=3100$/m);
  assert.ok(harness.output().includes('NCRAFT_PORT'));
});

// ---------------------------------------------------------------------------
// 12. Ctrl+C / cancel handling and restart awareness
// ---------------------------------------------------------------------------

test('cancelling any prompt exits the wizard without changing the file', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const envPath = path.join(root, '.env');
  const original = `PANEL_TOKEN=${fakeToken}\nPORT=3000\n`;
  await writeFile(envPath, original, { mode: 0o600 });

  // A null answer models Ctrl+C / closed stdin: the wizard must end quietly.
  const wizard = new EnvWizard({
    envPath,
    examplePath: path.join(root, '.env.example'),
    theme: plain,
    write: () => {},
    ask: async () => null as unknown as string,
    askValue: async () => null,
  });
  await wizard.run();
  assert.equal(await readFile(envPath, 'utf8'), original, 'a cancelled run must not write');
});

test('modifications are reported as needing a restart, never restarted automatically', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });

  let restarted = false;
  const lines: string[] = [];
  const wizard = new EnvWizard({
    envPath: path.join(root, '.env'),
    examplePath: path.join(root, '.env.example'),
    theme: plain,
    write: (batch) => lines.push(...(Array.isArray(batch) ? batch : [batch])),
    ask: (() => {
      const answers = ['6', '1', '1', '15'];
      let index = 0;
      return async () => answers[index++] ?? 'q';
    })(),
    askValue: async () => '3200',
    restartPanel: (() => { restarted = true; }) as () => void,
  });
  await wizard.run();
  assert.equal(restarted, false, 'the wizard must not restart the panel on its own');
  assert.ok(lines.join('\n').includes('Redémarrage en attente'), 'the pending restart must be announced');
});

// ---------------------------------------------------------------------------
// 13. Colors are opt-in
// ---------------------------------------------------------------------------

test('colors are only used on a capable terminal', async () => {
  const { colorEnabled } = await import('../scripts/env-format.mjs');
  assert.equal(colorEnabled({ isTTY: false, env: {} }), false);
  assert.equal(colorEnabled({ isTTY: true, env: {} }), true);
  assert.equal(colorEnabled({ isTTY: true, env: { NO_COLOR: '1' } }), false);
  assert.equal(colorEnabled({ isTTY: true, env: { TERM: 'dumb' } }), false);
  assert.equal(createTheme(false).cyan, '', 'a non-TTY theme emits no escape codes');
});

// ---------------------------------------------------------------------------
// 14. Real PTY behaviour (regressions found while hardening the wizard)
// ---------------------------------------------------------------------------

/**
 * Run a Node script under a real pseudo-terminal and feed it keystrokes.
 *
 * The script is written to a temp file (not a heredoc, so nothing is escaped),
 * and `script(1)` gives the child a PTY — the only way to exercise raw-mode
 * masking. Returns null when no PTY helper is installed.
 *
 * The driver's own keystrokes are written to a pipe, so they appear in the
 * transcript before the child renders anything; callers must assert only on the
 * part of the output produced by the child terminal.
 */
function runPty(script: string, inputs: Array<{ delay: number; text: string }>): Promise<string> | null {
  const probe = spawnSync('bash', ['-c', 'command -v script'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const dir = path.join(os.tmpdir(), `ncraft-pty-${process.pid}-${Math.random().toString(16).slice(2)}`);
  spawnSync('mkdir', ['-p', dir]);
  const scriptPath = path.join(dir, 'run.mjs');
  spawnSync('bash', ['-c', `cat > ${JSON.stringify(scriptPath)}`, ], { input: script });
  const feed = inputs.map(({ delay, text }) => `sleep ${delay}; printf '%s\n' ${JSON.stringify(text)}`).join('; ');
  const wrapped = `(${feed}) | script -qec "node ${scriptPath}" /dev/null`;
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', wrapped], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('close', () => {
      spawnSync('rm', ['-rf', dir]);
      resolve(output);
    });
  });
}

test('PTY: a hidden prompt never echoes and the next prompt still receives input', async (t) => {
  const script = `
import { readHiddenLine } from ${JSON.stringify(path.join(projectRoot, 'scripts', 'env-wizard.mjs'))};
import { stdin, stdout } from 'node:process';
const value = await readHiddenLine('hidden> ');
stdout.write('\\nLEN=' + (value === null ? 'null' : value.length) + '\\n');
stdout.write('next> ');
stdin.setEncoding('utf8');
stdin.once('data', (chunk) => {
  stdout.write('\\nNEXT=' + chunk.trim() + '\\n');
  process.exit(0);
});
setTimeout(() => { stdout.write('\\nSECOND_PROMPT_STARVED\\n'); process.exit(1); }, 4000);
`;
  const output = await runPty(script, [
    { delay: 1.5, text: 'HIDDEN-VALUE-XYZ' },
    { delay: 1.5, text: 'visible-answer' },
  ]);
  if (output === null) {
    t.skip('no PTY available');
    return;
  }
  // The harness feeds keystrokes through a pipe, so the driver's own `printf`
  // shows up in the transcript; what matters is what the *child* terminal
  // renders. Everything before the prompt belongs to the driver.
  const terminalPart = output.slice(output.indexOf('hidden> ') + 'hidden> '.length);
  assert.ok(!terminalPart.includes('HIDDEN-VALUE-XYZ'), 'the child terminal must never echo the secret');
  assert.match(terminalPart, /^\s*\n/, 'the hidden prompt completes with a bare newline, no echo');
  assert.match(output, /LEN=16/, 'the value must still be captured');
  assert.match(output, /NEXT=visible-answer/, 'stdin must keep flowing after a hidden prompt');
  assert.doesNotMatch(output, /SECOND_PROMPT_STARVED/);
});

test('PTY: the wizard renders a colored menu and quits on demand', async (t) => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, '.env'), `PANEL_TOKEN=${fakeToken}\n`, { mode: 0o600 });
  const script = `
import { EnvWizard, createTerminalIO } from ${JSON.stringify(path.join(projectRoot, 'scripts', 'env-wizard.mjs'))};
import { colorEnabled, createTheme } from ${JSON.stringify(path.join(projectRoot, 'scripts', 'env-format.mjs'))};
const theme = createTheme(colorEnabled({ isTTY: process.stdout.isTTY }));
const io = createTerminalIO({ theme });
const wizard = new EnvWizard({
  envPath: ${JSON.stringify(path.join(root, '.env'))},
  examplePath: ${JSON.stringify(path.join(root, '.env.example'))},
  theme,
  write: io.write,
  ask: io.ask,
  askValue: io.askValue,
});
await wizard.run();
io.close();
process.exit(0);
`;
  const output = await runPty(script, [{ delay: 2.0, text: '15' }]);
  if (output === null) {
    t.skip('no PTY available');
    return;
  }
  assert.match(output, /Nebula Craft — Configuration/, 'the banner must render');
  assert.match(output, /Dashboard et sécurité/, 'categories must render');
  assert.match(output, /\(\^\[\[|\u001b\[/, 'colours must be emitted on a TTY');
  assert.ok(/\u001b\[[0-9;]*m/.test(output), 'colours must be emitted on a TTY');
  assert.match(output, /Configuration enregistrée/, 'quitting must print the summary');
});
