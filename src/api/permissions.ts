import type { AuthStatus } from '../types/backend.ts';

/** Presentation hints only. The server remains authoritative for every request. */
export function permissionsForSession(session: AuthStatus | null) {
  const role = session?.authenticated ? session.role : null;
  const isOwner = role === 'owner';
  const canAdmin = isOwner || role === 'admin';
  const canOperate = canAdmin || role === 'operator';
  const canRead = canOperate || role === 'viewer';
  return {
    canRead,
    canOperate,
    canAdmin,
    isOwner,
    canViewRawConsole: canAdmin,
    canViewPlayerXuids: canAdmin,
    canManageAccounts: isOwner,
  };
}
