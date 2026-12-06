/** Dashboard port rules shared by the server and the dependency-free CLI. */
export const DEFAULT_PANEL_PORT = 3000;

/**
 * NCRAFT_PORT in the process environment wins over the dotenv value; generic
 * PORT belongs to the host and is never used for the dashboard.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {NodeJS.ProcessEnv} [fileEnv]
 * @returns {number}
 */
export function resolvePanelPort(env = process.env, fileEnv = {}) {
  const raw = env.NCRAFT_PORT !== undefined ? env.NCRAFT_PORT
    : fileEnv.NCRAFT_PORT !== undefined ? fileEnv.NCRAFT_PORT : String(DEFAULT_PANEL_PORT);
  const value = raw.trim();
  const port = Number(value);
  if (!/^\d{1,5}$/.test(value) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('NCRAFT_PORT doit être un entier décimal entre 1 et 65535.');
  }
  return port;
}
