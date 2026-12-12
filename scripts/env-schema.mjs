/**
 * Central metadata for every environment variable Nebula Craft understands.
 *
 * This module is the single source of truth for:
 *   - the interactive `ncraft env` manager (categories, labels, ordering),
 *   - default values shown when a key is unset,
 *   - validation rules used by `ncraft env validate`,
 *   - secret classification (never render a secret value).
 *
 * The previous design spread this knowledge over two parallel Bash arrays in
 * `manage.sh` plus a separate list in `scripts/env-manager.mjs`; a missing
 * description there produced `descriptions[$i]: unbound variable` at runtime.
 * Keeping one record per variable removes that failure mode entirely.
 *
 * Fields:
 *   key        variable name written to `.env`
 *   category   one of CATEGORIES[].id
 *   label      short human title
 *   describe   one-line explanation (French, matches the rest of the CLI)
 *   default    documented default, or '' when the project derives one
 *   secret     true when the value must never be printed
 *   required   true when the panel/server cannot work without it
 *   restart    true when the running panel must be restarted to apply it
 *   internal   true when users should not edit it (still validated/listed)
 *   validate   (value, context) => null | { level: 'error'|'warning', message }
 */

import { isIP } from 'node:net';

export const CATEGORIES = [
  { id: 'general', title: 'Configuration générale' },
  { id: 'security', title: 'Dashboard et sécurité' },
  { id: 'ai', title: 'Fournisseurs IA' },
  { id: 'tunnels', title: 'Cloudflare et tunnels' },
  { id: 'storage', title: 'Stockage et données' },
  { id: 'network', title: 'Réseau et services' },
  { id: 'advanced', title: 'Réglages avancés' },
];

export const TUNNEL_PROVIDERS = ['portwarp', 'localtonet', 'playit'];

const MODEL_PATTERN = /^[A-Za-z0-9._/-]{1,120}$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

function trim(value) {
  return (value ?? '').trim();
}

function integerRule(min, max, unit = '') {
  return (value) => {
    const raw = trim(value);
    if (raw === '') return null;
    if (!/^\d+$/.test(raw)) {
      return { level: 'error', message: `Nombre entier attendu${unit ? ` (${unit})` : ''} ; reçu « ${raw} ».` };
    }
    const parsed = Number(raw);
    if (parsed < min || parsed > max) {
      return { level: 'error', message: `Valeur hors limites : ${min}–${max}${unit ? ` ${unit}` : ''}.` };
    }
    return null;
  };
}

function modelRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (!MODEL_PATTERN.test(raw)) {
    return { level: 'error', message: 'Identifiant de modèle invalide (lettres, chiffres, . _ / - uniquement).' };
  }
  return null;
}

function commandRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (/\s/.test(raw)) {
    return { level: 'error', message: 'Un nom de commande ou un chemin ne peut pas contenir d’espace.' };
  }
  return null;
}

function pathRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (/[\0\r\n]/.test(raw)) return { level: 'error', message: 'Chemin invalide (saut de ligne interdit).' };
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('/') || !raw.includes('..')) return null;
  return { level: 'error', message: 'Chemin relatif remontant hors du projet ; utilise un chemin absolu.' };
}

export function validatePort(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (!/^\d{1,5}$/.test(raw)) return { level: 'error', message: 'Port invalide : entier 1–65535 attendu.' };
  const port = Number(raw);
  if (port < 1 || port > 65535) return { level: 'error', message: 'Port hors limites : 1–65535 attendu.' };
  return null;
}

function originRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { level: 'error', message: 'URL invalide : origine attendue, ex. https://panel.exemple.com.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { level: 'error', message: 'Schéma non supporté : http ou https attendu.' };
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return { level: 'error', message: 'Indique une origine seule, sans identifiants, chemin, requête ni fragment.' };
  }
  if (parsed.protocol === 'http:') {
    return { level: 'warning', message: 'HTTP non chiffré : le panneau exige HTTPS en production.' };
  }
  return null;
}

function trustProxyRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (!Number.isSafeInteger(hops)) return { level: 'error', message: 'Nombre de hops trop grand.' };
    return hops === 0 ? null : { level: 'warning', message: 'Le nombre de hops est ignoré ; configure les IP/CIDR des proxies fiables avant le redémarrage.' };
  }
  if (raw.toLowerCase() === 'true' || raw.toLowerCase() === 'false') {
    return raw.toLowerCase() === 'true'
      ? { level: 'error', message: 'Ne fais pas confiance à tous les proxies : indique des IP/CIDR explicites.' }
      : null;
  }
  if (raw.includes('*')) {
    return { level: 'error', message: 'Joker refusé : indique des IP/CIDR explicites.' };
  }
  const entries = raw.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (entries.length === 0) return null;
  const invalid = entries.filter((entry) => {
    const [address, prefix, ...extra] = entry.split('/');
    const family = isIP(address);
    if (!family || address.includes('%') || extra.length > 0) return true;
    if (prefix === undefined) return false;
    if (!/^\d{1,3}$/.test(prefix)) return true;
    const bits = Number(prefix);
    if (bits < 1 || bits > (family === 4 ? 32 : 128)) return true;
    const mapped = family === 6 && new URL(`http://[${address}]/`).hostname.slice(1, -1).startsWith('::ffff:');
    return mapped && bits <= 96;
  });
  if (invalid.length > 0) {
    return { level: 'error', message: `Entrée(s) invalide(s) : ${invalid.join(', ')}.` };
  }
  return null;
}

function booleanRule(value) {
  const raw = trim(value).toLowerCase();
  if (raw === '') return null;
  if (['1', '0', 'true', 'false', 'yes', 'no', 'on', 'off'].includes(raw)) return null;
  return { level: 'error', message: 'Booléen attendu : true/false (ou 1/0, yes/no, on/off).' };
}

function timeOfDayRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  const match = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { level: 'error', message: 'Heure attendue au format HH:MM (ex. 04:00).' };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return { level: 'error', message: 'Heure invalide : 00:00–23:59 attendu.' };
  return null;
}

function timeZoneRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return null;
  } catch {
    return { level: 'error', message: 'Fuseau IANA inconnu (ex. Africa/Douala, Europe/Paris, UTC).' };
  }
}

function tunnelProviderRule(value) {
  const raw = trim(value).toLowerCase();
  if (raw === '') return null;
  if (!TUNNEL_PROVIDERS.includes(raw)) {
    return { level: 'error', message: `Fournisseur inconnu ; valeurs acceptées : ${TUNNEL_PROVIDERS.join(', ')}.` };
  }
  return null;
}

function panelTokenRule(value) {
  const raw = value ?? '';
  if (raw === '') return null; // missing is reported separately as "required"
  if (raw === 'replace-with-a-long-random-token') {
    return { level: 'error', message: 'Valeur d’exemple non modifiée : génère un jeton aléatoire.' };
  }
  if (raw.length < 32) return { level: 'error', message: 'Au moins 32 caractères requis.' };
  return null;
}

function apiKeyRule(value) {
  const raw = trim(value);
  if (raw === '') return null;
  if (/\s/.test(raw)) return { level: 'error', message: 'Une clé API ne contient pas d’espace.' };
  return null;
}

/**
 * @typedef {{ level: 'error'|'warning', message: string }} ValidationIssue
 * @typedef {object} VariableDefinition
 * @property {string} key
 * @property {string} category
 * @property {string} label
 * @property {string} describe
 * @property {string} default
 * @property {boolean} secret
 * @property {boolean} required
 * @property {boolean} restart
 * @property {boolean} [internal]
 * @property {boolean} [legacy]
 * @property {(value: string) => ValidationIssue | null} [validate]
 */

/** @type {ReadonlyArray<VariableDefinition>} */
export const VARIABLES = [
  // --------------------------------------------------------------------- general
  {
    key: 'TUNNEL_PROVIDER',
    category: 'general',
    label: 'Fournisseur de tunnel',
    describe: 'Portwarp par défaut ; Localtonet ou Playit en option.',
    default: 'portwarp',
    secret: false,
    required: false,
    restart: true,
    validate: tunnelProviderRule,
  },

  // -------------------------------------------------------------------- security
  {
    key: 'PANEL_TOKEN',
    category: 'security',
    label: 'Jeton du dashboard',
    describe: 'Jeton privé de connexion au dashboard (au moins 32 caractères).',
    default: '',
    secret: true,
    required: true,
    restart: true,
    validate: panelTokenRule,
  },
  {
    key: 'PANEL_ORIGIN',
    category: 'security',
    label: 'Origine publique',
    describe: 'Origine HTTPS publique exacte, si elle ne peut pas être déduite du proxy.',
    default: '',
    secret: false,
    required: false,
    restart: true,
    validate: originRule,
  },
  {
    key: 'PANEL_TRUST_PROXY',
    category: 'security',
    label: 'Proxies de confiance',
    describe: 'IP/CIDR explicites des proxies de confiance ; 0 par défaut. Les nombres de hops positifs sont ignorés.',
    default: '0',
    secret: false,
    required: false,
    restart: true,
    validate: trustProxyRule,
  },

  // -------------------------------------------------------------------------- ai
  {
    key: 'GEMINI_API_KEY',
    category: 'ai',
    label: 'Clé Gemini',
    describe: 'Clé Gemini côté serveur pour le chatbot et Pixel Studio (secret).',
    default: '',
    secret: true,
    required: false,
    restart: true,
    validate: apiKeyRule,
  },
  {
    key: 'NVIDIA_NIM_API_KEY',
    category: 'ai',
    label: 'Clé NVIDIA NIM',
    describe: 'Clé NVIDIA NIM de secours côté serveur (secret).',
    default: '',
    secret: true,
    required: false,
    restart: true,
    validate: apiKeyRule,
  },
  {
    key: 'CHATBOT_GEMINI_MODEL',
    category: 'ai',
    label: 'Modèle Gemini du chatbot',
    describe: 'Identifiant du modèle Gemini conversationnel.',
    default: 'gemini-2.5-flash',
    secret: false,
    required: false,
    restart: true,
    validate: modelRule,
  },
  {
    key: 'CHATBOT_NIM_MODEL',
    category: 'ai',
    label: 'Modèle NIM du chatbot',
    describe: 'Identifiant du modèle NVIDIA NIM de secours du chatbot.',
    default: 'meta/llama-3.3-70b-instruct',
    secret: false,
    required: false,
    restart: true,
    validate: modelRule,
  },
  {
    key: 'PIXEL_STUDIO_NIM_MODEL',
    category: 'ai',
    label: 'Modèle NIM de Pixel Studio',
    describe: 'Identifiant du modèle NVIDIA NIM primaire pour Pixel Studio.',
    default: 'nvidia/nemotron-3-super-120b-a12b',
    secret: false,
    required: false,
    restart: true,
    validate: modelRule,
  },
  {
    key: 'PIXEL_STUDIO_GEMINI_MODEL',
    category: 'ai',
    label: 'Modèle Gemini de Pixel Studio',
    describe: 'Identifiant du modèle Gemini de secours pour Pixel Studio.',
    default: 'gemini-2.5-flash',
    secret: false,
    required: false,
    restart: true,
    validate: modelRule,
  },
  {
    key: 'CHATBOT_DAILY_LIMIT',
    category: 'ai',
    label: 'Quota IA quotidien',
    describe: 'Requêtes IA acceptées par jour UTC ; 0 désactive les réponses.',
    default: '100',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(0, 100_000, 'requêtes'),
  },

  // --------------------------------------------------------------------- tunnels
  {
    key: 'PORTWARP_TUNNEL_NAME',
    category: 'tunnels',
    label: 'Tunnel Portwarp',
    describe: 'Nom exact du tunnel Portwarp UDP existant, créé manuellement.',
    default: 'Minecraft Bedrock',
    secret: false,
    required: false,
    restart: true,
    validate: (value) => (/[\r\n\0]/.test(value ?? '') ? { level: 'error', message: 'Nom invalide.' } : null),
  },
  {
    key: 'PORTWARP_BIN',
    category: 'tunnels',
    label: 'CLI Portwarp',
    describe: 'Chemin ou nom du CLI officiel Portwarp (pwrp).',
    default: 'pwrp',
    secret: false,
    required: false,
    restart: true,
    validate: commandRule,
  },
  {
    key: 'PORTWARP_POLL_INTERVAL_MS',
    category: 'tunnels',
    label: 'Intervalle Portwarp',
    describe: 'Intervalle de vérification et de reconnexion du tunnel Portwarp.',
    default: '20000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 3_600_000, 'ms'),
  },
  {
    key: 'LOCALTONET_BIN',
    category: 'tunnels',
    label: 'Client Localtonet',
    describe: 'Chemin ou nom du client Localtonet headless (optionnel).',
    default: 'localtonet',
    secret: false,
    required: false,
    restart: true,
    validate: commandRule,
  },
  {
    key: 'LOCALTONET_AUTH_TOKEN',
    category: 'tunnels',
    label: 'AuthToken Localtonet',
    describe: 'AuthToken du client Localtonet (secret, jamais affiché).',
    default: '',
    secret: true,
    required: false,
    restart: true,
    validate: apiKeyRule,
  },
  {
    key: 'LOCALTONET_API_KEY',
    category: 'tunnels',
    label: 'Clé API Localtonet',
    describe: 'Clé API Localtonet pour détecter l’adresse publique (secret).',
    default: '',
    secret: true,
    required: false,
    restart: true,
    validate: apiKeyRule,
  },
  {
    key: 'LOCALTONET_API_POLL_INTERVAL_MS',
    category: 'tunnels',
    label: 'Intervalle Localtonet',
    describe: 'Intervalle de détection de l’adresse Localtonet.',
    default: '30000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 3_600_000, 'ms'),
  },
  {
    key: 'LOCALTONET_API_TIMEOUT_MS',
    category: 'tunnels',
    label: 'Délai API Localtonet',
    describe: 'Délai maximal des requêtes API Localtonet.',
    default: '8000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 120_000, 'ms'),
  },
  {
    key: 'PLAYIT_BIN',
    category: 'tunnels',
    label: 'Daemon Playit',
    describe: 'Chemin ou nom du daemon officiel playitd.',
    default: 'playitd',
    secret: false,
    required: false,
    restart: true,
    validate: commandRule,
  },
  {
    key: 'PLAYIT_CLI_BIN',
    category: 'tunnels',
    label: 'CLI Playit',
    describe: 'Chemin ou nom du CLI officiel Playit utilisé pour le claim.',
    default: 'playit',
    secret: false,
    required: false,
    restart: true,
    validate: commandRule,
  },
  {
    key: 'PLAYIT_SECRET_PATH',
    category: 'tunnels',
    label: 'Fichier secret Playit',
    describe: 'Chemin facultatif du fichier secret Playit, jamais la clé elle-même.',
    default: '',
    secret: false,
    required: false,
    restart: true,
    validate: pathRule,
  },
  {
    key: 'PLAYIT_START_TIMEOUT_MS',
    category: 'tunnels',
    label: 'Démarrage Playit',
    describe: 'Délai de connexion IPC au daemon Playit.',
    default: '20000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 300_000, 'ms'),
  },
  {
    key: 'PLAYIT_ADDRESS_TIMEOUT_MS',
    category: 'tunnels',
    label: 'Adresse Playit',
    describe: 'Délai d’attente de l’adresse publique Playit.',
    default: '25000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 300_000, 'ms'),
  },

  // --------------------------------------------------------------------- storage
  {
    key: 'DATA_DIR',
    category: 'storage',
    label: 'Données du panneau',
    describe: 'Dossier persistant pour l’état, les journaux et les quotas du panneau.',
    default: './data',
    secret: false,
    required: false,
    restart: true,
    validate: pathRule,
  },
  {
    key: 'BEDROCK_SERVER_DIR',
    category: 'storage',
    label: 'Serveur Bedrock',
    describe: 'Dossier Bedrock persistant ; Deploy met à jour sans effacer les données.',
    default: './bedrock/server',
    secret: false,
    required: false,
    restart: true,
    validate: pathRule,
  },
  {
    key: 'BDS_MAX_ZIP_BYTES',
    category: 'storage',
    label: 'Taille maximale du ZIP',
    describe: 'Taille maximale autorisée pour l’archive BDS téléchargée.',
    default: '1073741824',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1, 4 * 1024 ** 3, 'octets'),
  },

  // --------------------------------------------------------------------- network
  {
    key: 'NCRAFT_PORT',
    category: 'network',
    label: 'Port dédié du panneau',
    describe: 'Port HTTP dédié ; défaut 3000. Le PORT générique est ignoré (Railway : ttyd sur 8080).',
    default: '3000',
    secret: false,
    required: false,
    restart: true,
    validate: (value) => trim(value) === ''
      ? { level: 'error', message: 'NCRAFT_PORT explicite ne peut pas être vide.' }
      : validatePort(value),
  },
  {
    key: 'PORT',
    category: 'network',
    label: 'Port générique historique',
    describe: 'Variable générique de l’hôte, ignorée par le panneau ; ne pas modifier le PORT de Railway.',
    default: '3000',
    secret: false,
    required: false,
    restart: true,
    validate: validatePort,
  },

  // -------------------------------------------------------------------- advanced
  {
    key: 'BDS_START_TIMEOUT_MS',
    category: 'advanced',
    label: 'Délai de démarrage Bedrock',
    describe: 'Délai maximal de démarrage de Bedrock.',
    default: '60000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 1_800_000, 'ms'),
  },
  {
    key: 'BDS_STOP_TIMEOUT_MS',
    category: 'advanced',
    label: 'Délai d’arrêt Bedrock',
    describe: 'Délai maximal d’arrêt gracieux de Bedrock.',
    default: '10000',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1_000, 600_000, 'ms'),
  },
  {
    key: 'BDS_RESTART_ENABLED',
    category: 'advanced',
    label: 'Redémarrage quotidien',
    describe: 'Active le redémarrage quotidien planifié de Bedrock.',
    default: 'true',
    secret: false,
    required: false,
    restart: true,
    validate: booleanRule,
  },
  {
    key: 'BDS_RESTART_TIME',
    category: 'advanced',
    label: 'Heure du redémarrage',
    describe: 'Heure locale du redémarrage quotidien de Bedrock.',
    default: '04:00',
    secret: false,
    required: false,
    restart: true,
    validate: timeOfDayRule,
  },
  {
    key: 'BDS_RESTART_TIMEZONE',
    category: 'advanced',
    label: 'Fuseau du redémarrage',
    describe: 'Fuseau IANA utilisé par le redémarrage quotidien.',
    default: 'Africa/Douala',
    secret: false,
    required: false,
    restart: true,
    validate: timeZoneRule,
  },
  {
    key: 'BDS_RESTART_WARNING_MINUTES',
    category: 'advanced',
    label: 'Avertissement en jeu',
    describe: 'Durée du compte à rebours annoncé en jeu avant redémarrage.',
    default: '5',
    secret: false,
    required: false,
    restart: true,
    validate: integerRule(1, 30, 'minutes'),
  },
  {
    key: 'PLAYIT_SECRET_KEY',
    category: 'advanced',
    label: 'Ancienne clé Playit',
    describe: 'Obsolète : Playit stocke son secret localement. À supprimer si présent.',
    default: '',
    secret: true,
    required: false,
    restart: true,
    legacy: true,
    validate: () => ({
      level: 'warning',
      message: 'Clé obsolète : supprime-la, Playit gère son secret dans un fichier privé.',
    }),
  },
  {
    key: 'NCRAFT_TUNNEL_PROVIDER_MIGRATION',
    category: 'advanced',
    label: 'Marqueur de migration',
    describe: 'Marqueur interne de migration du défaut Localtonet vers Portwarp.',
    default: '',
    secret: false,
    required: false,
    restart: true,
    internal: true,
    validate: () => null,
  },
];

export const VARIABLE_BY_KEY = new Map(VARIABLES.map((entry) => [entry.key, entry]));
export const KNOWN_KEYS = VARIABLES.map((entry) => entry.key);

/**
 * Keys that must never be passed on a command line (shell history, `ps`).
 * Derived from the schema so a new secret is protected automatically.
 */
export const SECRET_KEYS = VARIABLES.filter((entry) => entry.secret).map((entry) => entry.key);

/** Keys the CLI refuses to write, with an explanation for the user. */
export const READ_ONLY_REASONS = new Map([
  ['PLAYIT_SECRET_KEY', 'PLAYIT_SECRET_KEY n’est plus demandé : configure Playit depuis le dashboard, puis supprime l’ancienne valeur.'],
  ['NODE_ENV', 'NODE_ENV ne doit pas figurer dans .env : `npm start` le définit déjà à production.'],
]);

export function isSecretKey(key) {
  const entry = VARIABLE_BY_KEY.get(key);
  if (entry) return entry.secret;
  // Unknown/custom keys: reuse the historic heuristic so a user-created
  // MY_SERVICE_TOKEN is masked like a built-in secret.
  return /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE)/i.test(key);
}

export function isEnvName(key) {
  return typeof key === 'string' && ENV_NAME_PATTERN.test(key);
}

export function categoryTitle(id) {
  return CATEGORIES.find((category) => category.id === id)?.title ?? 'Autres variables';
}

/** Variables belonging to a category, in schema order. */
export function variablesInCategory(id) {
  return VARIABLES.filter((entry) => entry.category === id);
}

/**
 * Validate one value against its schema rule.
 * @returns {{level:'error'|'warning', message:string}|null}
 */
export function validateValue(key, value) {
  const entry = VARIABLE_BY_KEY.get(key);
  if (!entry) return null;
  try {
    return entry.validate ? entry.validate(value ?? '') : null;
  } catch {
    return { level: 'error', message: 'Règle de validation interne indisponible.' };
  }
}
