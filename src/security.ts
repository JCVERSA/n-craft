import type { Request, RequestHandler } from 'express';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

export type ProxyTrustSetting = boolean | number | string[];

/** Parse a narrow, explicit Express trust-proxy setting. Wildcard trust is rejected. */
export function parseProxyTrust(value = process.env.PANEL_TRUST_PROXY): ProxyTrustSetting {
  const normalized = value?.trim();
  if (!normalized || normalized.toLowerCase() === 'false') return false;
  if (/^\d+$/.test(normalized)) {
    const hops = Number(normalized);
    if (!Number.isSafeInteger(hops)) throw new Error('PANEL_TRUST_PROXY doit être un nombre sûr de hops.');
    return hops;
  }
  if (normalized.toLowerCase() === 'true' || normalized.includes('*')) {
    throw new Error('PANEL_TRUST_PROXY ne peut pas faire confiance à tous les proxies ; utilise des IP/CIDR explicites.');
  }

  const proxies = normalized.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (proxies.length === 0) return false;
  for (const entry of proxies) {
    const [address, prefix, ...extra] = entry.split('/');
    const family = isIP(address);
    if (!family || address.includes('%') || extra.length || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) {
      throw new Error('PANEL_TRUST_PROXY exige des adresses IP/CIDR explicites et valides.');
    }
    if (prefix === undefined) continue;
    const bits = Number(prefix);
    if (bits === 0) throw new Error('PANEL_TRUST_PROXY ne peut pas inclure un réseau CIDR universel (/0).');
    if (bits > (family === 4 ? 32 : 128)) throw new Error('PANEL_TRUST_PROXY contient un préfixe CIDR invalide.');
    // Express treats IPv4-mapped ::ffff:0:0/96 as matching every IPv4 peer.
    // Canonicalize alternate IPv6 spellings before rejecting that universal range.
    const mapped = family === 6 && new URL(`http://[${address}]/`).hostname.slice(1, -1).startsWith('::ffff:');
    if (mapped && bits <= 96) throw new Error('PANEL_TRUST_PROXY ne peut pas inclure un réseau IPv4 universel mappé.');
  }
  return proxies;
}

/** Hop counts do not identify the peer and are unsafe if the panel is directly reachable. */
export function explicitProxyPeerTrust(setting: ProxyTrustSetting): false | string[] {
  return Array.isArray(setting) ? setting : false;
}

export type ProxyTrustFunction = (address: string, hop: number) => boolean;

interface OriginRequest {
  headers: IncomingHttpHeaders;
  socket?: { encrypted?: boolean; remoteAddress?: string };
  app?: { get: (name: string) => unknown };
  get?: (name: string) => string | undefined;
}

function trustedProxyPeer(request: OriginRequest, explicitTrust?: ProxyTrustFunction): boolean {
  const address = request.socket?.remoteAddress;
  if (!address) return false;
  const trust = explicitTrust ?? request.app?.get('trust proxy fn');
  if (typeof trust !== 'function') return false;
  try { return trust(address, 0) === true; } catch { return false; }
}

function header(request: OriginRequest, name: string): string | undefined {
  const fromExpress = request.get?.(name);
  if (fromExpress) return fromExpress;
  const value = request.headers[name.toLowerCase()];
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

function forwardedHeader(request: OriginRequest, name: string): string | null | undefined {
  const raw = request.headers[name.toLowerCase()];
  if (Array.isArray(raw) && raw.length !== 1) return null;
  const value = header(request, name);
  if (value === undefined) return undefined;
  // Require the trusted edge to replace, not append to, client-supplied values.
  if (value.includes(',') || !value.trim()) return null;
  return value.trim();
}

export function isSameOriginRequest(request: OriginRequest | Request, trustProxy?: ProxyTrustFunction): boolean {
  const originRequest = request as OriginRequest;
  const configured = process.env.PANEL_ORIGIN?.trim();
  const trusted = trustedProxyPeer(originRequest, trustProxy);
  const forwardedHost = trusted ? forwardedHeader(originRequest, 'x-forwarded-host') : undefined;
  const forwardedProto = trusted ? forwardedHeader(originRequest, 'x-forwarded-proto') : undefined;
  if (forwardedHost === null || forwardedProto === null) return false;
  if (forwardedProto && !/^(?:http|https)$/i.test(forwardedProto)) return false;
  const host = forwardedHost || header(originRequest, 'host');
  const protocol = isHttpsRequest(request, trustProxy) ? 'https' : 'http';
  const expected = normalizedOrigin(configured || (host ? `${protocol}://${host}` : undefined), true);

  // Modern browsers send Origin. Referer is accepted as a fallback for clients
  // that omit Origin, but an absent/opaque origin is rejected on every mutation.
  const originHeader = header(originRequest, 'origin');
  const candidate = originHeader !== undefined
    ? normalizedOrigin(originHeader, true)
    : normalizedOrigin(header(originRequest, 'referer'));
  return expected !== null && candidate !== null && candidate === expected;
}

export function isHttpsRequest(request: OriginRequest | Request, trustProxy?: ProxyTrustFunction): boolean {
  const originRequest = request as OriginRequest;
  if (originRequest.socket?.encrypted === true) return true;
  // Express and raw WebSocket upgrades both need the actual socket peer checked.
  if (trustedProxyPeer(originRequest, trustProxy)) {
    return forwardedHeader(originRequest, 'x-forwarded-proto')?.toLowerCase() === 'https';
  }
  return false;
}

/** In production, mutations and the UI are served only over a trusted HTTPS hop. */
export const requireHttpsInProduction: RequestHandler = (request, response, next) => {
  if (process.env.NODE_ENV === 'production' && !isHttpsRequest(request)) {
    response.status(400).type('text/plain').send('HTTPS requis : configure une terminaison TLS et PANEL_TRUST_PROXY.');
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
