import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import type { TunnelProvider } from './types/backend.ts';

/**
 * The manager sends its deferred migration decision over an inherited pipe.
 * A matching environment marker alone is not provenance: explicit host
 * TUNNEL_PROVIDER values must remain authoritative. Consume/close the pipe so
 * it is not inherited by Bedrock or tunnel children.
 */
export function consumeManagedProvider(environment: NodeJS.ProcessEnv): TunnelProvider | null {
  const raw = environment.NCRAFT_MANAGED_DEFERRED_FD;
  delete environment.NCRAFT_MANAGED_DEFERRED_FD;
  if (!raw || !/^(?:[3-9]|[1-9]\d{1,2}|10[0-1]\d|102[0-4])$/.test(raw)) return null;
  const fd = Number(raw);
  let pipe = false;
  let nonblocking: number | null = null;
  try {
    if (!fstatSync(fd).isFIFO()) return null;
    pipe = true;
    // Never let a stray inherited descriptor block panel startup. On systems
    // without procfs, fail closed and retain the inherited host override.
    nonblocking = openSync(`/proc/self/fd/${fd}`, constants.O_RDONLY | constants.O_NONBLOCK);
    const buffer = Buffer.alloc(64);
    const count = readSync(nonblocking, buffer, 0, buffer.length, null);
    const provider = buffer.subarray(0, count).toString('utf8');
    if ((provider === 'portwarp' || provider === 'playit' || provider === 'localtonet') && provider === environment.TUNNEL_PROVIDER) return provider;
    return null;
  } catch { return null; }
  finally {
    if (nonblocking !== null) { try { closeSync(nonblocking); } catch { /* Invalid descriptor. */ } }
    if (pipe) { try { closeSync(fd); } catch { /* Invalid descriptor. */ } }
  }
}
