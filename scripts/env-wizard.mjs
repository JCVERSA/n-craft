/**
 * Interactive `ncraft env` wizard.
 *
 * Design goals, in order: never lose a value, never print a secret, never trap
 * the user. Every mutation goes through `env-service`, which backs up and
 * writes atomically before returning.
 */

import { stdin as input, stdout as output } from 'node:process';
import readline from 'node:readline';
import {
  KNOWN_KEYS,
  SECRET_KEYS,
  VARIABLE_BY_KEY,
  VARIABLES,
  categoryTitle,
  isSecretKey,
  validateValue,
  variablesInCategory,
} from './env-schema.mjs';
import {
  SECRET_PLACEHOLDER,
  colorEnabled,
  createTheme,
  displayValue,
  padEnd,
  renderCategoryTable,
  renderMainMenu,
  renderValidationReport,
  renderVariableCard,
  statusOf,
  statusColor,
  truncate,
} from './env-format.mjs';
import * as service from './env-service.mjs';

const MENU_ACTIONS = [
  { id: 'categories', label: 'Parcourir par catégorie' },
  { id: 'all', label: 'Voir toutes les variables' },
  { id: 'add', label: 'Ajouter une variable personnalisée' },
  { id: 'import', label: 'Importer les valeurs par défaut manquantes' },
  { id: 'validate', label: 'Valider la configuration' },
  { id: 'edit', label: 'Ouvrir .env dans l’éditeur' },
  { id: 'restart', label: 'Redémarrer le panneau' },
  { id: 'exit', label: 'Quitter' },
];

class Cancelled extends Error {}

/**
 * Read one line with the terminal's echo disabled.
 *
 * Canonical-mode input is echoed by the TTY driver itself (not by Node), so
 * the only way to keep a secret out of the screen, the scrollback and any
 * transcript is to switch the terminal to raw mode and consume keystrokes
 * here without ever writing them back.
 *
 * Resolves the typed value, or null when input is unavailable/Ctrl+D.
 * Ctrl+C cancels the whole wizard.
 */
/**
 * @param {string} prompt
 * @param {{ input?: any, output?: any }} [streams]
 * @returns {Promise<string|null>}
 */
export function readHiddenLine(prompt, streams = { input, output }) {
  const { input: source, output: sink } = streams;
  return new Promise((resolve, reject) => {
    if (!source.isTTY || typeof source.setRawMode !== 'function') {
      // No terminal: refuse rather than risk echoing the value.
      reject(new Error('Saisie masquée impossible sans terminal ; utilise ncraft env set CLE au prompt masqué.'));
      return;
    }
    let buffer = '';
    sink.write(prompt);
    const finish = (value, error) => {
      source.removeListener('data', onData);
      try {
        source.setRawMode(false);
      } catch {
        /* terminal already gone */
      }
      // Keep flowing: a paused stdin would starve the next readline interface
      // (its `data` listener is attached to the same stream).
      source.resume();
      sink.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const char of chunk.toString()) {
        if (char === '\r' || char === '\n') {
          finish(buffer);
          return;
        }
        if (char === '\u0003') {
          finish(null, new Cancelled());
          return;
        }
        if (char === '\u0004') {
          if (buffer === '') {
            finish(null);
            return;
          }
          continue;
        }
        if (char === '\u007f' || char === '\b') {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (char >= ' ') buffer += char;
      }
    };
    // readline installs a process-wide keypress decoder on stdin; while it is
    // attached it tries to echo each keystroke to a closed interface's output.
    source.removeAllListeners('keypress');
    source.setEncoding('utf8');
    source.setRawMode(true);
    source.resume();
    source.on('data', onData);
  });
}

/**
 * Line-based terminal adapter for the real CLI.
 *
 * The menu interface is created lazily and dropped around every hidden prompt:
 * a live readline interface keeps the TTY in canonical mode, where the kernel
 * echoes keystrokes. Closing it first is what makes a masked entry actually
 * invisible (verified through a PTY in tests/envWizard.test.ts).
 */
export function createTerminalIO({ theme, streams = {} }) {
  const source = streams.input ?? input;
  const sink = streams.output ?? output;
  const SIGINT = '\u0003';
  let rl = null;

  const open = () => {
    if (rl && !rl.closed) return rl;
    rl = readline.createInterface({ input: source, output: sink, terminal: true });
    return rl;
  };

  /**
   * Close the menu interface *and* drop every keypress listener it installed on
   * stdin. `rl.close()` alone leaves a stale listener attached to the process
   * wide keypress emitter, which crashes on the next keystroke.
   */
  const detachInterface = () => {
    if (!rl) return;
    const current = rl;
    rl = null;
    current.close();
    source.removeAllListeners('keypress');
    current.removeAllListeners();
    if (source.isTTY && typeof source.setRawMode === 'function') {
      try {
        source.setRawMode(false);
      } catch {
        /* terminal already gone */
      }
    }
  };

  const askLine = (prompt) => new Promise((resolve) => {
    const current = open();
    current.question(`${theme.cyan}${prompt}${theme.reset} › `, (answer) => resolve(answer));
    current.once('SIGINT', () => resolve(SIGINT));
  });

  const ask = async (prompt) => {
    const answer = await askLine(prompt);
    if (answer === SIGINT) throw new Cancelled();
    return answer;
  };

  const askValue = async (prompt, { secret }) => {
    if (!secret) return ask(prompt);
    // Hand the TTY to the raw reader: no shared interface, no canonical echo,
    // and no keypress listener left behind that could consume the secret.
    if (rl) {
      detachInterface();
    }
    return readHiddenLine(`${theme.cyan}${prompt} (masqué)${theme.reset} › `, { input: source, output: sink });
  };

  return {
    write: (lines) => sink.write(`${lines.join('\n')}\n`),
    ask,
    askValue,
    close: () => detachInterface(),
  };
}

export class EnvWizard {
  /**
   * @param {object} options
   * @param {string} options.envPath
   * @param {string} options.examplePath
   * @param {object} [options.theme]
   * @param {(lines:string[])=>void} [options.write]
   * @param {(prompt:string)=>Promise<string>} [options.ask]
   * @param {(prompt:string,{secret:boolean})=>Promise<string|null>} [options.askValue]
   * @param {()=>Promise<void>|void} [options.restartPanel]
   * @param {()=>Promise<void>} [options.openEditor]
   */
  constructor({
    envPath,
    examplePath,
    theme = createTheme(false),
    write = (lines) => output.write(`${lines.join('\n')}\n`),
    ask = async () => '',
    askValue = async () => null,
    restartPanel = () => () => {},
    openEditor = async () => {},
  }) {
    this.envPath = envPath;
    this.examplePath = examplePath;
    this.theme = theme;
    this.write = write;
    this.ask = ask;
    this.askValue = askValue;
    this.restartPanel = restartPanel;
    this.openEditor = openEditor;
    this.pendingRestart = new Set();
  }

  log(lines) {
    this.write(Array.isArray(lines) ? lines : [lines]);
  }

  /**
   * Prompt for a menu entry.
   * @returns {Promise<{index:number}|{invalid:true}|null>} null = go back
   */
  async promptNumber(question, max) {
    const answer = await this.ask(question);
    const trimmed = String(answer ?? '').trim().toLowerCase();
    if (trimmed === '' || trimmed === 'b' || trimmed === 'q') return null;
    if (!/^\d+$/.test(trimmed)) return { invalid: true };
    const index = Number(trimmed);
    if (index < 1 || index > max) return { invalid: true };
    return { index };
  }

  async confirmAction(question) {
    const answer = await this.ask(question);
    return /^(o|oui|y|yes)$/i.test(String(answer ?? '').trim());
  }

  refresh() {
    return service.inspect(this.envPath);
  }

  /**
   * Single source of truth for the main menu: each row carries the action it
   * dispatches, so a rendered number can never point at another entry.
   */
  mainMenuItems(snapshot) {
    const items = service.categories().map((category) => ({
      kind: 'category',
      id: category.id,
      title: category.title,
      meta: `${snapshot.known.filter((item) => item.entry.category === category.id && item.configured).length}/${category.count} défini(s)`,
    }));
    for (const action of MENU_ACTIONS) {
      items.push({ kind: action.id === 'exit' ? 'exit' : 'action', id: action.id, title: action.label, meta: '' });
    }
    return items.map((item, position) => ({ ...item, index: position + 1 }));
  }

  async run() {
    await service.initEnvironment({ envPath: this.envPath, examplePath: this.examplePath });
    for (;;) {
      const snapshot = await this.refresh();
      const items = this.mainMenuItems(snapshot);
      this.renderMain(snapshot, items);
      const choice = await this.promptNumber('Choix', items.length);
      if (choice?.invalid) {
        this.log([`${this.theme.red}Choix invalide : saisis un nombre entre 1 et ${items.length}.${this.theme.reset}`]);
        continue;
      }
      if (choice === null) break;
      const item = items[choice.index - 1];
      if (item.kind === 'exit') break;
      try {
        await this.dispatch(item);
      } catch (error) {
        if (error instanceof Cancelled) break;
        this.log([`${this.theme.red}✗ ${error.message}${this.theme.reset}`]);
      }
    }
    this.finish();
  }

  renderMain(snapshot, items) {
    this.log(renderMainMenu({
      entries: items,
      theme: this.theme,
      configuredCount: snapshot.known.filter((item) => item.configured).length,
      totalKnown: VARIABLES.length,
      unknownCount: snapshot.unknown.length,
      envPath: this.envPath,
    }));
    if (this.pendingRestart.size > 0) {
      this.log([`  ${this.theme.yellow}⚠ Redémarrage en attente : ${[...this.pendingRestart].join(', ')}${this.theme.reset}`]);
    }
  }

  async dispatch(item) {
    if (item.kind === 'category') return this.browseCategory(item.id);
    switch (item.id) {
      case 'categories':
        return this.browseCategories();
      case 'all':
        return this.browseAll();
      case 'add':
        return this.addCustom();
      case 'import':
        return this.importDefaults();
      case 'validate':
        return this.showValidation();
      case 'edit':
        return this.editFile();
      case 'restart':
        return this.restartNow();
      default:
        return undefined;
    }
  }

  async browseCategories() {
    const snapshot = await this.refresh();
    const categories = service.categories();
    this.log(['', `${this.theme.cyan}Catégories${this.theme.reset}`]);
    categories.forEach((category, position) => {
      const configured = snapshot.known.filter((item) => item.entry.category === category.id && item.configured).length;
      this.log([`  ${String(position + 1).padStart(2, ' ')}) ${padEnd(category.title, 30)} ${this.theme.dim}${configured}/${category.count} défini(s)${this.theme.reset}`]);
    });
    this.log(['   0) Retour']);
    const choice = await this.promptNumber('Catégorie', categories.length);
    if (choice === null || choice?.invalid) return;
    await this.browseCategory(categories[choice.index - 1].id);
  }

  async browseCategory(categoryId) {
    for (;;) {
      const snapshot = await this.refresh();
      const rows = variablesInCategory(categoryId).map((entry, position) => {
        const item = snapshot.known.find((candidate) => candidate.entry.key === entry.key);
        return { index: position + 1, entry, storedValue: item?.storedValue, validation: item?.validation };
      });
      this.log(renderCategoryTable({ title: categoryTitle(categoryId), rows, theme: this.theme }));
      this.log([`  ${this.theme.dim}* valeur requise · « b » ou 0 pour revenir${this.theme.reset}`, '']);
      const choice = await this.promptNumber('Variable', rows.length);
      if (choice === null) return;
      if (choice.invalid) {
        this.log([`${this.theme.red}Choix invalide : saisis un nombre entre 1 et ${rows.length}.${this.theme.reset}`]);
        continue;
      }
      await this.editVariable(rows[choice.index - 1].entry.key);
    }
  }

  async browseAll() {
    for (;;) {
      const snapshot = await this.refresh();
      const rows = VARIABLES.map((entry, position) => {
        const item = snapshot.known.find((candidate) => candidate.entry.key === entry.key);
        return { index: position + 1, entry, storedValue: item?.storedValue, validation: item?.validation };
      });
      this.log(['', `${this.theme.cyan}Toutes les variables${this.theme.reset}`]);
      for (const row of rows) {
        const status = statusOf(row.entry, row.storedValue, row.validation);
        const value = displayValue(row.entry, row.storedValue) || 'non défini';
        this.log([
          ` ${String(row.index).padStart(2, ' ')}) ${padEnd(row.entry.key, 30)} ${padEnd(truncate(value, 26), 27)} ${statusColor(this.theme, status.code)}${status.label}${this.theme.reset}`,
        ]);
      }
      if (snapshot.unknown.length > 0) {
        this.log(['', `  ${this.theme.dim}Clés personnalisées conservées : ${snapshot.unknown.map((item) => item.key).join(', ')}${this.theme.reset}`]);
      }
      this.log(['   0) Retour']);
      const choice = await this.promptNumber('Variable', rows.length);
      if (choice === null) return;
      if (choice.invalid) {
        this.log([`${this.theme.red}Choix invalide : saisis un nombre entre 1 et ${rows.length}.${this.theme.reset}`]);
        continue;
      }
      await this.editVariable(rows[choice.index - 1].entry.key);
    }
  }

  async editVariable(key) {
    const entry = VARIABLE_BY_KEY.get(key);
    for (;;) {
      const snapshot = await this.refresh();
      const item = snapshot.known.find((candidate) => candidate.entry.key === key);
      const storedValue = item?.storedValue;
      this.log(renderVariableCard({ entry, storedValue, validation: item?.validation, theme: this.theme }));

      const actions = [
        { id: 'edit', label: entry.secret ? 'Définir / remplacer la valeur (saisie masquée)' : 'Modifier la valeur' },
        ...(entry.secret && storedValue ? [{ id: 'reveal', label: 'Révéler la valeur (confirmation requise)' }] : []),
        ...(entry.default ? [{ id: 'reset', label: `Rétablir le défaut (${truncate(entry.default, 30)})` }] : []),
        ...(storedValue !== undefined ? [{ id: 'delete', label: 'Supprimer la variable (confirmation requise)' }] : []),
        { id: 'back', label: 'Retour' },
      ];
      actions.forEach((action, position) => {
        this.log([`  ${String(position + 1).padStart(2, ' ')}) ${action.label}`]);
      });
      const choice = await this.promptNumber('Action', actions.length);
      if (choice === null || choice?.invalid) return;
      const action = actions[choice.index - 1];
      if (action.id === 'back') return;
      if (action.id === 'edit') {
        await this.setValueInteractively(entry, { replacing: storedValue !== undefined });
        return;
      }
      if (action.id === 'reveal') {
        const ok = await this.confirmAction(`${this.theme.yellow}Révéler ${key} en clair sur ce terminal ? (o/N)${this.theme.reset}`);
        if (!ok) {
          this.log([`${this.theme.dim}Révélation annulée ; la valeur reste masquée.${this.theme.reset}`]);
          return;
        }
        const current = await service.getValue(this.envPath, key);
        this.log([`${this.theme.yellow}${key}=${current}${this.theme.reset}`]);
        this.log([`${this.theme.dim}Ne colle pas cette valeur dans un chat, un ticket ou un journal.${this.theme.reset}`]);
        return;
      }
      if (action.id === 'reset') {
        const error = await this.trySet(entry, entry.default, { force: true });
        if (error) this.log([`${this.theme.red}✗ ${error}${this.theme.reset}`]);
        else {
          this.markRestart(entry);
          this.log([`${this.theme.green}✓ ${key} rétabli au défaut documenté.${this.theme.reset}`]);
        }
        return;
      }
      if (action.id === 'delete') {
        const ok = await this.confirmAction(`${this.theme.yellow}Supprimer ${key} de .env ? (o/N)${this.theme.reset}`);
        if (!ok) {
          this.log([`${this.theme.dim}Suppression annulée ; la variable est conservée.${this.theme.reset}`]);
          return;
        }
        const result = await service.unsetVariable(this.envPath, key);
        this.markRestart(entry);
        this.log([`${this.theme.green}✓ ${key} supprimé.${this.theme.reset}`]);
        if (result.backup) this.log([`${this.theme.dim}Sauvegarde : ${result.backup}${this.theme.reset}`]);
        return;
      }
    }
  }

  async setValueInteractively(entry, { replacing }) {
    const hint = entry.secret
      ? 'saisie masquée, rien ne sera affiché'
      : (entry.default ? `défaut ${entry.default}` : 'entrée vide = inchangé');
    this.log([`${this.theme.dim}${entry.key} — ${hint}. Une entrée vide annule ; rien n’est jamais supprimé ici.${this.theme.reset}`]);
    const raw = await this.askValue('Nouvelle valeur', { secret: entry.secret });
    if (raw === null) {
      this.log([`${this.theme.dim}Saisie annulée.${this.theme.reset}`]);
      return;
    }
    const value = entry.secret ? raw.trim() : raw;
    if (value === '') {
      this.log([`${this.theme.dim}Aucun changement : une valeur vide ne supprime jamais une variable.${this.theme.reset}`]);
      return;
    }
    const error = await this.trySet(entry, value, { force: replacing });
    if (error) {
      this.log([`${this.theme.red}✗ ${error}${this.theme.reset}`]);
      return;
    }
    this.markRestart(entry);
    this.log([`${this.theme.green}✓ ${entry.key} enregistré.${this.theme.reset}`]);
  }

  async trySet(entry, value, { force }) {
    const error = service.checkAssignment(entry.key, value);
    if (error) return error;
    try {
      const result = await service.setVariable(this.envPath, entry.key, value, { force });
      if (result.backup) this.log([`${this.theme.dim}Sauvegarde : ${result.backup}${this.theme.reset}`]);
    } catch (writeError) {
      return writeError.message;
    }
    return null;
  }

  markRestart(entry) {
    if (entry?.restart) this.pendingRestart.add(entry.key);
  }

  async addCustom() {
    this.log(['', `${this.theme.cyan}Nouvelle variable personnalisée${this.theme.reset}`]);
    const name = await this.ask('Nom (A-Z, 0-9, _ ; première lettre A-Z)');
    const key = String(name ?? '').trim();
    if (!service.isEnvName(key)) {
      this.log([`${this.theme.red}✗ Nom invalide : A-Z, 0-9 et _ uniquement, en commençant par une lettre.${this.theme.reset}`]);
      return;
    }
    const refusal = service.checkAssignment(key, 'x');
    if (refusal) {
      this.log([`${this.theme.red}✗ ${refusal}${this.theme.reset}`]);
      return;
    }
    const document = await service.loadDocument(this.envPath);
    const hasKey = document.has(key);
    if (hasKey) {
      const ok = await this.confirmAction(`${this.theme.yellow}${key} existe déjà dans .env. Remplacer sa valeur ? (o/N)${this.theme.reset}`);
      if (!ok) {
        this.log([`${this.theme.dim}Conservé : ${key} n’a pas été modifié.${this.theme.reset}`]);
        return;
      }
    }
    const secret = isSecretKey(key);
    if (secret) this.log([`${this.theme.dim}Nom assimilé à un secret : saisie masquée, valeur jamais réaffichée.${this.theme.reset}`]);
    const raw = await this.askValue('Valeur', { secret });
    if (raw === null) {
      this.log([`${this.theme.dim}Création annulée.${this.theme.reset}`]);
      return;
    }
    const value = secret ? raw.trim() : raw;
    if (value === '') {
      this.log([`${this.theme.dim}Création annulée : une valeur vide ne crée rien.${this.theme.reset}`]);
      return;
    }
    const error = service.checkAssignment(key, value);
    if (error) {
      this.log([`${this.theme.red}✗ ${error}${this.theme.reset}`]);
      return;
    }
    const result = await service.setVariable(this.envPath, key, value, { force: hasKey });
    this.log([`${this.theme.green}✓ ${key} ${hasKey ? 'mis à jour' : 'ajouté'}.${this.theme.reset}`]);
    if (result.backup) this.log([`${this.theme.dim}Sauvegarde : ${result.backup}${this.theme.reset}`]);
    if (!VARIABLE_BY_KEY.has(key)) this.pendingRestart.add(key);
  }

  async importDefaults() {
    const result = await service.importMissingDefaults({ envPath: this.envPath, examplePath: this.examplePath });
    if (result.added.length === 0) {
      this.log([`${this.theme.dim}Aucune valeur par défaut manquante ; .env n’a pas été modifié.${this.theme.reset}`]);
      return;
    }
    this.log([`${this.theme.green}✓ ${result.added.length} variable(s) ajoutée(s) : ${result.added.join(', ')}${this.theme.reset}`]);
    this.log([`${this.theme.dim}Les valeurs déjà présentes n’ont pas été modifiées.${this.theme.reset}`]);
    if (result.backup) this.log([`${this.theme.dim}Sauvegarde : ${result.backup}${this.theme.reset}`]);
    this.log([`${this.theme.yellow}Redémarre le panneau pour appliquer ces valeurs.${this.theme.reset}`]);
  }

  async showValidation() {
    const report = await service.validateConfiguration({ envPath: this.envPath, examplePath: this.examplePath });
    this.log(renderValidationReport({ results: report.results, theme: this.theme, counts: report.counts }));
    if (!report.ok) {
      this.log([`${this.theme.red}La configuration comporte ${report.counts.error} erreur(s) bloquante(s).${this.theme.reset}`]);
    } else {
      this.log([`${this.theme.green}Configuration exploitable.${this.theme.reset}`]);
    }
  }

  async editFile() {
    await service.initEnvironment({ envPath: this.envPath, examplePath: this.examplePath });
    await this.openEditor();
    this.log([`${this.theme.dim}Fichier édité : reviens ici et lance « Valider la configuration ».${this.theme.reset}`]);
  }

  async restartNow() {
    const ok = await this.confirmAction(`${this.theme.yellow}Redémarrer le panneau maintenant ? (o/N)${this.theme.reset}`);
    if (!ok) {
      this.log([`${this.theme.dim}Redémarrage non effectué ; les modifications restent enregistrées.${this.theme.reset}`]);
      return;
    }
    this.log([`${this.theme.dim}Redémarrage du panneau…${this.theme.reset}`]);
    await this.restartPanel();
    this.pendingRestart.clear();
  }

  finish() {
    if (this.pendingRestart.size > 0) {
      this.log([`${this.theme.yellow}⚠ Modification(s) non appliquée(s) : ${[...this.pendingRestart].join(', ')}${this.theme.reset}`]);
      this.log([`${this.theme.dim}Relance « ncraft restart » quand tu le souhaites ; aucun redémarrage n’est automatique.${this.theme.reset}`]);
    }
    this.log([`${this.theme.dim}Configuration enregistrée dans ${this.envPath}.${this.theme.reset}`]);
  }
}
