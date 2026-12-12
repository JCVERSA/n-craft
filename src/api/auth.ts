import type { AuthStatus, PanelRole, PanelUserSummary } from '../types/backend.ts';
import { advanceSessionEpoch, apiRequest, ApiError } from './client.ts';

const roles = new Set<PanelRole>(['viewer', 'operator', 'admin', 'owner']);
const accountRoles = new Set<Exclude<PanelRole, 'owner'>>(['viewer', 'operator', 'admin']);

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
  return value as Record<string, unknown>;
}

function role(value: unknown): PanelRole {
  if (typeof value !== 'string' || !roles.has(value as PanelRole)) throw new Error('Invalid role.');
  return value as PanelRole;
}

function username(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 32) throw new Error('Invalid username.');
  return value;
}

export function parseAuthStatus(value: unknown): AuthStatus {
  const data = object(value);
  if (typeof data.configured !== 'boolean' || typeof data.authenticated !== 'boolean') throw new Error('Invalid session.');
  if (!data.authenticated) {
    if (data.role !== null || data.username !== null) throw new Error('Unauthenticated session contains a principal.');
    return { configured: data.configured, authenticated: false, role: null, username: null };
  }
  if (!data.configured) throw new Error('An unconfigured panel cannot authenticate.');
  return { configured: true, authenticated: true, role: role(data.role), username: username(data.username) };
}

function parseLogin(value: unknown): { authenticated: true; role: PanelRole; username: string } {
  const data = object(value);
  if (data.authenticated !== true) throw new Error('Login not confirmed.');
  return { authenticated: true, role: role(data.role), username: username(data.username) };
}

function parseUser(value: unknown): PanelUserSummary {
  const data = object(value);
  const userRole = role(data.role);
  if (!accountRoles.has(userRole as Exclude<PanelRole, 'owner'>)
      || typeof data.id !== 'string' || !data.id
      || typeof data.createdAt !== 'string' || Number.isNaN(Date.parse(data.createdAt))
      || 'passwordHash' in data || 'salt' in data) throw new Error('Invalid account.');
  return { id: data.id, username: username(data.username), role: userRole as Exclude<PanelRole, 'owner'>, createdAt: data.createdAt };
}

export type LoginCredentials =
  | { kind: 'owner'; token: string }
  | { kind: 'account'; username: string; password: string };

export function restoreSession(signal?: AbortSignal): Promise<AuthStatus> {
  return apiRequest('/auth/status', { signal, parse: parseAuthStatus, suppressUnauthorized: true });
}

export async function login(credentials: LoginCredentials): Promise<AuthStatus> {
  const body = credentials.kind === 'owner'
    ? { token: credentials.token }
    : { username: credentials.username, password: credentials.password };
  await apiRequest('/auth/login', {
    method: 'POST', body: JSON.stringify(body), timeoutMs: 15_000,
    parse: parseLogin, suppressUnauthorized: true,
  });
  advanceSessionEpoch();
  const session = await restoreSession();
  if (!session.authenticated) {
    throw new ApiError('Connexion non confirmée : la session du panneau est indisponible.', 0, 'invalid-response');
  }
  return session;
}

export async function logout(): Promise<void> {
  await apiRequest('/auth/logout', {
    method: 'POST', body: '{}', timeoutMs: 15_000,
    parse: (value) => {
      if (object(value).authenticated !== false) throw new Error('Logout not confirmed.');
    },
  });
  advanceSessionEpoch();
}

export async function listPanelUsers(): Promise<PanelUserSummary[]> {
  return apiRequest('/auth/users', { parse: (value) => {
    const users = object(value).users;
    if (!Array.isArray(users)) throw new Error('Invalid user list.');
    return users.map(parseUser);
  } });
}

export async function createPanelUser(input: {
  username: string; password: string; role: Exclude<PanelRole, 'owner'>;
}): Promise<PanelUserSummary> {
  return apiRequest('/auth/users', {
    method: 'POST', timeoutMs: 15_000,
    body: JSON.stringify({ username: input.username, password: input.password, role: input.role }),
    parse: (value) => parseUser(object(value).user),
  });
}

export async function updatePanelUserRole(id: string, nextRole: Exclude<PanelRole, 'owner'>): Promise<PanelUserSummary> {
  return apiRequest(`/auth/users/${encodeURIComponent(id)}`, {
    method: 'PATCH', timeoutMs: 15_000, body: JSON.stringify({ role: nextRole }),
    parse: (value) => parseUser(object(value).user),
  });
}

export async function deletePanelUser(id: string): Promise<void> {
  await apiRequest(`/auth/users/${encodeURIComponent(id)}`, {
    method: 'DELETE', body: '{}', timeoutMs: 15_000,
    parse: (value) => {
      const data = object(value);
      if (data.deleted !== true || data.id !== id) throw new Error('Deletion not confirmed.');
    },
  });
}
