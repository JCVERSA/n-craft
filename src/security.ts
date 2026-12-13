import type { Request, RequestHandler } from 'express';
import type { IncomingHttpHeaders } from 'node:http';

interface OriginRequest {
  headers?: IncomingHttpHeaders;
  socket?: { encrypted?: boolean };
  get?: (name: string) => string | undefined;
}

function header(request: OriginRequest, name: string): string | undefined {
  const fromExpress = request.get?.(name);
  if (fromExpress) return fromExpress;
  const value = request.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function normalizedOrigin(value: string | undefined, originOnly = false): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    if (originOnly && (url.pathname !== '/' || url.search || url.hash)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function forwardedProtocol(request: OriginRequest): string | null | undefined {
  const raw = request.headers?.['x-forwarded-proto'];
  if (Array.isArray(raw) && raw.length !== 1) return null;
  const value = header(request, 'x-forwarded-proto');
  if (value === undefined) return undefined;
  // HTTPS-terminating proxies must replace, not append to, this header.
  if (value.includes(',') || !value.trim()) return null;
  return value.trim();
}

/**
 * Direct TLS or the scheme supplied by an external TLS terminator. A forwarded
 * header does not authenticate its sender: the HTTP listener must not be
 * exposed to untrusted clients when HTTPS terminates in a reverse proxy.
 */
export function isHttpsRequest(request: OriginRequest | Request): boolean {
  const originRequest = request as OriginRequest;
  if (originRequest.socket?.encrypted === true) return true;
  return forwardedProtocol(originRequest)?.toLowerCase() === 'https';
}

export function isSameOriginRequest(request: OriginRequest | Request): boolean {
  const originRequest = request as OriginRequest;
  const forwardedProto = forwardedProtocol(originRequest);
  if (forwardedProto === null || (forwardedProto && !/^(?:http|https)$/i.test(forwardedProto))) return false;

  // X-Forwarded-Host can be supplied by a visitor; it is never an authority.
  // Preserve an explicitly configured legacy origin for proxies that rewrite Host.
  const configured = process.env.PANEL_ORIGIN?.trim();
  const host = header(originRequest, 'host');
  const protocol = isHttpsRequest(request) ? 'https' : 'http';
  const expected = normalizedOrigin(configured || (host ? `${protocol}://${host}` : undefined), true);
  if (configured && expected && !expected.startsWith(`${protocol}://`)) return false;

  // Modern browsers send Origin. Referer is accepted as a fallback for clients
  // that omit Origin, but an absent/opaque origin is rejected on every mutation.
  const originHeader = header(originRequest, 'origin');
  const candidate = originHeader !== undefined
    ? normalizedOrigin(originHeader, true)
    : normalizedOrigin(header(originRequest, 'referer'));
  return expected !== null && candidate !== null && candidate === expected;
}

/** In production, interactive requests require direct TLS or a proxy's HTTPS scheme. */
export const requireHttpsInProduction: RequestHandler = (request, response, next) => {
  if (process.env.NODE_ENV === 'production' && !isHttpsRequest(request)) {
    response.status(400).type('text/plain').send('HTTPS requis : ouvre le dashboard avec une URL HTTPS.');
    return;
  }
  next();
};

export const requireSameOrigin: RequestHandler = (request, response, next) => {
  if (!isSameOriginRequest(request)) {
    response.status(403).json({ error: 'Requête refusée : origine invalide (protection CSRF).' });
    return;
  }
  next();
};
