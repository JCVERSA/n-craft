import type { ConsoleLog, PersistentPanelState } from '../types/backend.ts';
import { parseConsoleLog, parsePanelState } from './contracts.ts';

export type ConsoleMessage =
  | { type: 'snapshot'; lines: ConsoleLog[]; state: PersistentPanelState }
  | { type: 'line'; line: ConsoleLog }
  | { type: 'state'; state: PersistentPanelState }
  | { type: 'error'; error: string };

export function parseConsoleMessage(value: unknown): ConsoleMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid socket message.');
  const data = value as Record<string, unknown>;
  if (data.type === 'snapshot' && Array.isArray(data.lines) && data.lines.length <= 500) {
    return { type: 'snapshot', lines: data.lines.map(parseConsoleLog), state: parsePanelState(data.state) };
  }
  if (data.type === 'line') return { type: 'line', line: parseConsoleLog(data.line) };
  if (data.type === 'state') return { type: 'state', state: parsePanelState(data.state) };
  if (data.type === 'error' && typeof data.error === 'string' && data.error.length <= 2000) {
    return { type: 'error', error: data.error };
  }
  throw new Error('Invalid socket message.');
}

/** Construct the existing console bridge URL from the page's actual origin. */
export function consoleWebSocketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') {
    throw new Error('La console nécessite une origine HTTP ou HTTPS.');
  }
  if (!location.host || /[\\/@\s]/.test(location.host)) throw new Error('Origine de console invalide.');
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/api/server/console`;
}
