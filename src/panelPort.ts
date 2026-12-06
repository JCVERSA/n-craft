/**
 * Resolve the HTTP port the Nebula Craft panel listens on.
 *
 * Precedence: `NCRAFT_PORT` > `PORT` > `3000`.
 *
 * `NCRAFT_PORT` exists for hosts that inject a generic `PORT` for another
 * service — notably Railway, which sets `PORT=8080` for its Web Terminal
 * (`ttyd`). Setting `NCRAFT_PORT=3000` there makes the panel listen on 3000
 * without touching Railway's `PORT` or `ttyd`. When `NCRAFT_PORT` is unset,
 * the historical behavior is preserved exactly: system `PORT`, then the
 * `.env` `PORT` (already merged into `process.env` by `dotenv`), then 3000.
 *
 * `manage.sh` implements the identical precedence in Bash and exports both
 * `PORT` and `NCRAFT_PORT` set to the resolved value before launching
 * `build/server.js`, so the shell and Node.js can never disagree.
 */
export function resolvePanelPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.NCRAFT_PORT?.trim() || env.PORT?.trim() || '3000';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('NCRAFT_PORT (ou PORT) doit être un entier entre 1 et 65535.');
  }
  return port;
}
