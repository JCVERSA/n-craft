/**
 * Pure rendering helpers for the `ncraft env` manager.
 *
 * Everything here is a pure function of its arguments so the exact output can
 * be asserted in tests without a terminal. Colors are opt-in: `createTheme`
 * returns empty strings unless the caller detected a color-capable TTY.
 */

export const PLAIN_THEME = Object.freeze({
  reset: '',
  bold: '',
  dim: '',
  cyan: '',
  green: '',
  red: '',
  yellow: '',
  magenta: '',
});

const ANSI = Object.freeze({
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  cyan: '\u001b[1;36m',
  green: '\u001b[1;32m',
  red: '\u001b[1;31m',
  yellow: '\u001b[1;33m',
  magenta: '\u001b[1;35m',
});

/** @returns {typeof PLAIN_THEME} */
export function createTheme(enabled) {
  return enabled ? { ...ANSI } : PLAIN_THEME;
}

/**
 * Decide whether to emit ANSI colours.
 * Requires a TTY, no NO_COLOR, and no TERM=dumb.
 * @param {{ isTTY?: boolean, env?: NodeJS.ProcessEnv }} [options]
 */
export function colorEnabled({ isTTY = false, env = process.env } = {}) {
  if (!isTTY) return false;
  if (env.NO_COLOR) return false;
  if ((env.TERM ?? '').toLowerCase() === 'dumb') return false;
  return true;
}

export const SECRET_PLACEHOLDER = '(masqué)';

/**
 * Mask a secret for the non-interactive `get`/`list` output.
 *
 * Short values are fully hidden; longer ones keep the historical
 * `abc…yz (N caractères)` shape so scripts and operators that already parse
 * this output keep working. The interactive tables never use this helper: they
 * show a fixed placeholder instead.
 */
export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 3)}…${value.slice(-2)} (${value.length} caractères)`;
}

/** Crop long values so a table row stays on one line. */
export function truncate(value, max = 44) {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Display value for a variable.
 * Secrets always render as a fixed placeholder: the manager never shows even a
 * prefix of a secret in a listing.
 */
export function displayValue(entry, storedValue) {
  const configured = storedValue !== undefined && storedValue !== '';
  if (entry.secret) return configured ? SECRET_PLACEHOLDER : '';
  if (!configured) return '';
  return storedValue;
}

/** One of: REQUIS MANQUANT | CONFIGURÉ | DÉFAUT | OPTIONNEL | INVALIDE | OBSOLÈTE */
export function statusOf(entry, storedValue, validation) {
  const configured = storedValue !== undefined;
  if (validation && validation.level === 'error') return { code: 'INVALID', label: 'INVALIDE' };
  if (entry.legacy && configured) return { code: 'LEGACY', label: 'OBSOLÈTE' };
  if (entry.required && (!configured || storedValue === '')) return { code: 'MISSING', label: 'REQUIS MANQUANT' };
  if (configured && storedValue !== '') return { code: 'CONFIGURED', label: 'CONFIGURÉ' };
  if (entry.required) return { code: 'MISSING', label: 'REQUIS MANQUANT' };
  return { code: 'OPTIONAL', label: 'OPTIONNEL' };
}

export function statusColor(theme, code) {
  switch (code) {
    case 'INVALID':
      return theme.red;
    case 'MISSING':
      return theme.red;
    case 'CONFIGURED':
      return theme.green;
    case 'LEGACY':
      return theme.yellow;
    default:
      return theme.dim;
  }
}

/** Pad without breaking ANSI-coloured strings (colours are added after padding). */
export function padEnd(text, width) {
  const visible = text.length;
  return visible >= width ? text : text + ' '.repeat(width - visible);
}

/**
 * Render one category table.
 *
 * @param {object} options
 * @param {string} options.title    category title
 * @param {Array<{index:number, entry:object, storedValue?:string, validation?:object}>} options.rows
 * @param {object} options.theme
 * @param {number} [options.width]  terminal width hint
 * @returns {string[]} lines
 */
export function renderCategoryTable({ title, rows, theme, width = 100 }) {
  const lines = [];
  const titleLabel = title.toUpperCase();
  const heading = `${theme.cyan}${titleLabel}${theme.reset}`;
  const rule = '─'.repeat(Math.min(76, Math.max(24, width)));
  lines.push('');
  lines.push(`${heading}  ${theme.dim}${rule}${theme.reset}`);

  if (rows.length === 0) {
    lines.push(`  ${theme.dim}Aucune variable dans cette catégorie.${theme.reset}`);
    return lines;
  }

  const nameWidth = Math.max(...rows.map((row) => row.entry.key.length), 12) + 2;
  for (const row of rows) {
    const { entry, storedValue, validation } = row;
    const status = statusOf(entry, storedValue, validation);
    const color = statusColor(theme, status.code);
    const rawValue = displayValue(entry, storedValue);
    const shownValue = rawValue === '' ? 'non défini' : truncate(rawValue, 40);
    const valueText = rawValue === '' ? `${theme.dim}${shownValue}${theme.reset}` : shownValue;
    const number = String(row.index).padStart(2, ' ');
    const required = entry.required ? `${theme.yellow}*${theme.reset}` : ' ';
    lines.push(
      ` ${theme.bold}${number})${theme.reset} ${padEnd(entry.key, nameWidth)}${required} `
        + `${valueText}  ${color}${status.label}${theme.reset}`,
    );
    const hint = entry.restart ? `${theme.dim}redémarrage requis${theme.reset}` : `${theme.dim}sans redémarrage${theme.reset}`;
    const detail = entry.default && storedValue === undefined
      ? `défaut ${entry.default} · ${hint}`
      : hint;
    lines.push(`     ${theme.dim}${entry.describe}${theme.reset}`);
    lines.push(`     ${detail}`);
  }
  return lines;
}

/** Format a category list for the main menu. */
export function renderMainMenu({ entries, theme, configuredCount, totalKnown, unknownCount, envPath }) {
  const lines = [];
  const rule = '═'.repeat(64);
  lines.push('');
  lines.push(`${theme.cyan}${rule}${theme.reset}`);
  lines.push(`  ${theme.bold}Nebula Craft — Configuration .env${theme.reset}`);
  lines.push(`  ${theme.dim}${envPath}${theme.reset}`);
  lines.push(`  ${theme.dim}${configuredCount} valeur(s) définie(s) · ${unknownCount} clé(s) personnalisée(s) · ${totalKnown} variables connues${theme.reset}`);
  lines.push(`${theme.cyan}${rule}${theme.reset}`);
  lines.push('');
  for (const item of entries) {
    const label = padEnd(item.title, 30);
    const meta = item.meta ? `${theme.dim}${item.meta}${theme.reset}` : '';
    lines.push(`  ${theme.bold}${String(item.index).padStart(2, ' ')})${theme.reset} ${label} ${meta}`);
  }
  lines.push('');
  return lines;
}

/** Format the detail card shown before editing one variable. */
export function renderVariableCard({ entry, storedValue, validation, theme }) {
  const lines = [];
  const configured = storedValue !== undefined;
  const status = statusOf(entry, storedValue, validation);
  lines.push('');
  lines.push(`${theme.cyan}┌─ ${entry.key}${theme.reset}`);
  lines.push(`│ ${theme.dim}${entry.describe}${theme.reset}`);
  const shown = entry.secret
    ? (configured ? `${SECRET_PLACEHOLDER}${theme.dim} — valeur jamais affichée${theme.reset}` : `${theme.dim}non défini${theme.reset}`)
    : (configured ? truncate(storedValue || '(vide)', 60) : `${theme.dim}non défini${theme.reset}`);
  lines.push(`│ Valeur actuelle : ${shown}`);
  lines.push(`│ Défaut documenté : ${entry.default || `${theme.dim}aucun${theme.reset}`}`);
  lines.push(`│ Statut : ${statusColor(theme, status.code)}${status.label}${theme.reset}`);
  lines.push(`│ Redémarrage : ${entry.restart ? 'nécessaire après modification' : 'non nécessaire'}`);
  if (entry.legacy) lines.push(`│ ${theme.yellow}Variable obsolète : suppression recommandée.${theme.reset}`);
  if (entry.internal) lines.push(`│ ${theme.yellow}Variable interne : modification déconseillée.${theme.reset}`);
  if (validation) {
    const color = validation.level === 'error' ? theme.red : theme.yellow;
    lines.push(`│ ${color}${validation.level === 'error' ? 'Invalide' : 'Avertissement'} : ${validation.message}${theme.reset}`);
  } else {
    lines.push(`│ Validation : ${theme.green}conforme${theme.reset}`);
  }
  lines.push(`${theme.cyan}└─${theme.reset}`);
  return lines;
}

/** Render the validation report. */
export function renderValidationReport({ results, theme, counts }) {
  const lines = [];
  lines.push('');
  lines.push(`${theme.cyan}Résultat de la validation${theme.reset}`);
  lines.push('─'.repeat(64));
  const symbols = {
    VALID: `${theme.green}✓ VALIDE${theme.reset}`,
    CONFIGURED: `${theme.green}✓ CONFIGURÉ${theme.reset}`,
    WARNING: `${theme.yellow}! AVERTISSEMENT${theme.reset}`,
    OPTIONAL: `${theme.dim}○ OPTIONNEL${theme.reset}`,
  };
  for (const result of results) {
    const label = symbols[result.level] ?? `${theme.dim}${result.level}${theme.reset}`;
    lines.push(` ${label.padEnd(1)} ${result.key.padEnd(28)} ${result.message}`);
  }
  lines.push('─'.repeat(64));
  lines.push(
    ` ${theme.green}${counts.valid} valide(s)${theme.reset} · `
      + `${theme.yellow}${counts.warning} avertissement(s)${theme.reset} · `
      + `${theme.red}${counts.error} erreur(s)${theme.reset} · `
      + `${theme.dim}${counts.optional} optionnel(s) non défini(s)${theme.reset}`,
  );
  return lines;
}
