/** All browser API calls stay on the panel's own origin. */
export const API_BASE_PATH = '/api';
const READ_TIMEOUT_MS = 15_000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const URL_BASE = 'https://ncraft.invalid';

export type ApiErrorKind = 'unauthorized' | 'forbidden' | 'http' | 'network' | 'timeout' | 'aborted' | 'invalid-response' | 'invalid-request';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;

  constructor(message: string, readonly status: number, kind?: ApiErrorKind) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind ?? (status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'http');
  }
}

/** Session expiry and cancelled/obsolete work should not surface as a new-session error. */
export function isInterruptedRequest(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === 'unauthorized' || error.kind === 'aborted');
}

export interface ApiRequestOptions<T> extends RequestInit {
  /** Null disables the timeout for operations such as large uploads. */
  timeoutMs?: number | null;
  /** Validate or transform a successful JSON response. */
  parse?: (value: unknown) => T;
  /** Require a final response rather than accepting another 2xx such as 202. */
  expectedStatus?: number;
  /** Login failures must not be mistaken for an expired existing session. */
  suppressUnauthorized?: boolean;
}

let sessionEpoch = 0;
const unauthorizedListeners = new Set<() => void>();

/** Ignore late 401s from requests started before a login or logout. */
export function advanceSessionEpoch(): void {
  sessionEpoch += 1;
}

/** Guard delayed confirmations and cleanup against a different login or role. */
export function captureSessionGuard(): () => boolean {
  const captured = sessionEpoch;
  return () => sessionEpoch === captured;
}

export function onSessionUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => { unauthorizedListeners.delete(listener); };
}

/** Accept only paths under /api; neither credentials nor bodies can be sent to another origin. */
export function apiPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new ApiError('Chemin API invalide.', 0, 'invalid-request');
  }
  const prefixed = path === API_BASE_PATH || path.startsWith(`${API_BASE_PATH}/`) || path.startsWith(`${API_BASE_PATH}?`)
    ? path : `${API_BASE_PATH}${path}`;
  const url = new URL(prefixed, URL_BASE);
  if (url.origin !== URL_BASE || (url.pathname !== API_BASE_PATH && !url.pathname.startsWith(`${API_BASE_PATH}/`)) || url.hash) {
    throw new ApiError('Chemin API invalide.', 0, 'invalid-request');
  }
  return `${url.pathname}${url.search}`;
}

async function readBoundedText(response: Response): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_JSON_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('Response too large.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error('Response too large.');
      }
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function errorMessage(status: number, payload: unknown): string {
  if (status === 401) return 'Session expirée ou identifiants invalides.';
  if (status === 403) return 'Accès refusé ou origine non autorisée.';
  if (status >= 500) return 'Service du panneau indisponible. Réessaie plus tard.';
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const message = (payload as Record<string, unknown>).error;
    if (typeof message === 'string' && message.trim()) return message.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500);
  }
  return `Erreur HTTP ${status}.`;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions<T> = {}): Promise<T> {
  const { timeoutMs, parse, expectedStatus, suppressUnauthorized, signal, ...requestOptions } = options;
  const url = apiPath(path);
  const headers = new Headers(requestOptions.headers);
  if (typeof requestOptions.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const method = (requestOptions.method ?? 'GET').toUpperCase();
  // Reads have a bounded wait. Mutations are not automatically aborted because
  // a timed-out write may still complete on the server; callers may opt in.
  const limit = timeoutMs === undefined ? (method === 'GET' || method === 'HEAD' ? READ_TIMEOUT_MS : null) : timeoutMs;
  if (limit !== null && (!Number.isFinite(limit) || limit <= 0)) throw new ApiError('Délai API invalide.', 0, 'invalid-request');

  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = limit === null ? undefined : setTimeout(() => { timedOut = true; controller.abort(); }, limit);
  const requestEpoch = sessionEpoch;

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        ...requestOptions,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      // A network failure or timeout from an old session must not clear or
      // overwrite the new session's UI any more than a late 200/401 may.
      if (requestEpoch !== sessionEpoch) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (timedOut) {
        const suffix = method === 'GET' || method === 'HEAD' ? '' : ' L’action peut encore être en cours ; vérifie son état avant de réessayer.';
        throw new ApiError(`La réponse du panneau a expiré.${suffix}`, 0, 'timeout');
      }
      if (signal?.aborted) throw new ApiError('Requête annulée.', 0, 'aborted');
      throw new ApiError('Connexion au panneau indisponible. Vérifie le réseau et réessaie.', 0, 'network');
    }

    if (requestEpoch !== sessionEpoch) {
      void response.body?.cancel().catch(() => undefined);
      throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
    }
    let payload: unknown;
    try {
      const text = await readBoundedText(response);
      payload = text.trim() ? JSON.parse(text) as unknown : undefined;
    } catch {
      if (requestEpoch !== sessionEpoch) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
      if (timedOut) {
        const suffix = method === 'GET' || method === 'HEAD' ? '' : ' L’action peut encore être en cours ; vérifie son état avant de réessayer.';
        throw new ApiError(`La réponse du panneau a expiré.${suffix}`, 0, 'timeout');
      }
      if (signal?.aborted) throw new ApiError('Requête annulée.', 0, 'aborted');
      if (response.ok) throw new ApiError('Réponse JSON du panneau invalide ou illisible.', response.status, 'invalid-response');
    }

    if (requestEpoch !== sessionEpoch) throw new ApiError('Réponse d’une session précédente ignorée.', 0, 'aborted');
    if (!response.ok) {
      if (response.status === 401 && !suppressUnauthorized && requestEpoch === sessionEpoch) {
        for (const listener of [...unauthorizedListeners]) {
          try { listener(); } catch { /* One observer must not prevent the others from clearing their state. */ }
        }
      }
      throw new ApiError(errorMessage(response.status, payload), response.status);
    }
    if (expectedStatus !== undefined && response.status !== expectedStatus) {
      throw new ApiError('Le panneau n’a pas confirmé la fin de l’opération ; vérifie son état.', response.status, 'invalid-response');
    }
    if (payload === undefined && response.status !== 204 && response.status !== 205) {
      throw new ApiError('Réponse vide du panneau.', response.status, 'invalid-response');
    }
    if (!parse) return payload as T;
    try {
      return parse(payload);
    } catch {
      throw new ApiError('Réponse du panneau non conforme.', response.status, 'invalid-response');
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}
