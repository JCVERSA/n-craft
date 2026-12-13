import { randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { buildChildEnvironment } from '../childEnvironment.ts';
import type { AuditLog } from '../audit.ts';
import {
  hasMinimumRole,
  isOperatorConsoleCommandAllowed,
  redactPanelStateForRole,
  type PanelAuthService,
} from '../auth.ts';
import type { StateStore } from '../state.ts';
import type { ConsoleLog, LogLevel } from '../types/backend.ts';
import { isHttpsRequest, isSameOriginRequest, type ProxyTrustFunction } from '../security.ts';
import { parsePlayerLifecycleDetails } from './playerTracker.ts';

const MAX_RECENT_LINES = 500;
const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PENDING_LOG_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_LOG_LINES = 2_000;
const COMMAND_MAX_LENGTH = 1000;

/** The process did not emit Bedrock's completed-startup message in time. */
export class BedrockStartTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`bedrock_server n’a pas confirmé son démarrage après ${Math.round(timeoutMs / 1000)} secondes.`);
    this.name = 'BedrockStartTimeoutError';
  }
}

export class BedrockStopTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`bedrock_server n’a pas confirmé son arrêt après ${Math.round(timeoutMs / 1000)} secondes ; aucun nouveau processus n’a été démarré.`);
    this.name = 'BedrockStopTimeoutError';
  }
}

interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  wasReady: boolean;
  intentional: boolean;
}

interface StartOptions {
  binaryPath: string;
  workingDirectory: string;
  libraryDirectories?: string[];
  timeoutMs: number;
  signal?: AbortSignal;
  onEulaPrompt: () => void;
}

class BoundedLogFile {
  private stream: WriteStream | null = null;
  private sizeBytes = 0;
  private pendingBytes = 0;
  private pendingLines = 0;
  private droppedLines = 0;
  private failureReported = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  append(line: string): void {
    const content = Buffer.from(`${line}\n`, 'utf8');
    // A stalled disk must not retain an unbounded promise/buffer per log line.
    // Live/recent console output is independent, but the disk log can have gaps.
    if (this.pendingBytes + content.byteLength > MAX_PENDING_LOG_BYTES || this.pendingLines >= MAX_PENDING_LOG_LINES) {
      this.droppedLines += 1;
      if (this.droppedLines === 1) console.error('[console] Server log backlog is full; disk log lines are being dropped.');
      return;
    }
    this.pendingBytes += content.byteLength;
    this.pendingLines += 1;
    const write = this.queue.then(async () => {
      await this.ensureOpen();
      if (this.sizeBytes + content.byteLength > MAX_LOG_FILE_BYTES) await this.rotate();
      const stream = this.stream;
      if (!stream) throw new Error('Server log stream is unavailable.');
      await new Promise<void>((resolve, reject) => {
        stream.write(content, (error?: Error | null) => error ? reject(error) : resolve());
      });
      this.sizeBytes += content.byteLength;
      if (this.failureReported) {
        this.failureReported = false;
        console.warn('[console] Server log writing resumed; some lines may be missing.');
      }
    });
    this.queue = write.catch((error) => {
      if (this.stream?.destroyed) this.stream = null;
      this.reportFailure(error);
    }).finally(() => {
      this.pendingBytes -= content.byteLength;
      this.pendingLines -= 1;
      if (this.droppedLines > 0 && this.pendingBytes <= MAX_PENDING_LOG_BYTES / 2 && this.pendingLines <= MAX_PENDING_LOG_LINES / 2) {
        console.error(`[console] Dropped ${this.droppedLines} disk log line(s) while the backlog was full.`);
        this.droppedLines = 0;
      }
    });
  }

  async close(): Promise<void> {
    await this.queue;
    const stream = this.stream;
    this.stream = null;
    if (stream) await this.endStream(stream);
  }

  private reportFailure(error: unknown): void {
    if (this.failureReported) return;
    this.failureReported = true;
    console.error(`[console] Could not write server log; repeated failures will be suppressed until writing resumes: ${(error as Error).message}`);
  }

  private openStream(): void {
    const stream = createWriteStream(this.filePath, { flags: 'a', mode: 0o600 });
    // Write streams emit errors as well as invoking write callbacks. Without a
    // listener, an asynchronous open/write failure would terminate the panel.
    stream.on('error', (error) => {
      if (this.stream === stream) this.stream = null;
      this.reportFailure(error);
    });
    this.stream = stream;
  }

  private async endStream(stream: WriteStream): Promise<void> {
    if (stream.destroyed || stream.writableFinished) return;
    await new Promise<void>((resolve) => stream.end(() => resolve()));
  }

  private async ensureOpen(): Promise<void> {
    if (this.stream) return;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const current = await stat(this.filePath);
      this.sizeBytes = current.size;
      if (this.sizeBytes > MAX_LOG_FILE_BYTES) {
        await this.rotateExistingFile();
        this.sizeBytes = 0;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.sizeBytes = 0;
    }
    this.openStream();
  }

  private async rotate(): Promise<void> {
    const stream = this.stream;
    this.stream = null;
    if (stream) await this.endStream(stream);
    await this.rotateExistingFile();
    this.openStream();
    this.sizeBytes = 0;
  }

  private async rotateExistingFile(): Promise<void> {
    await rm(`${this.filePath}.1`, { force: true });
    await rename(this.filePath, `${this.filePath}.1`).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

/** Owns only the Bedrock child process and its console stream. */
export class BedrockConsole extends EventEmitter {
  private child: ChildProcess | null = null;
  private ready = false;
  private recentLines: ConsoleLog[] = [];
  private readonly logFile: BoundedLogFile;
  private readonly readyChildren = new WeakSet<ChildProcess>();
  private readonly intentionalStops = new WeakSet<ChildProcess>();
  private readonly closedChildren = new WeakSet<ChildProcess>();
  private readonly onlinePlayerKeys = new Set<string>();
  private stopPromise: Promise<void> | null = null;

  constructor(dataDirectory: string) {
    super();
    this.logFile = new BoundedLogFile(path.join(dataDirectory, 'server.log'));
  }

  get isRunning(): boolean {
    return Boolean(this.child && this.child.pid !== undefined && this.child.exitCode === null && this.child.signalCode === null);
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  get isReady(): boolean {
    return this.ready && this.isRunning;
  }

  get onlinePlayersCount(): number {
    return this.onlinePlayerKeys.size;
  }

  getRecentLines(): ConsoleLog[] {
    return this.recentLines.map((line) => ({ ...line }));
  }

  async start(options: StartOptions): Promise<void> {
    if (this.isRunning) throw new Error('bedrock_server est déjà en cours d’exécution.');
    this.ready = false;
    this.onlinePlayerKeys.clear();
    this.emit('players', 0);

    const existingLibraryPath = process.env.LD_LIBRARY_PATH;
    const environment = buildChildEnvironment();
    environment.LD_LIBRARY_PATH = [
      ...(options.libraryDirectories ?? []),
      ...(existingLibraryPath ?? '').split(path.delimiter).filter(Boolean),
    ].join(path.delimiter);

    let child: ChildProcess;
    try {
      child = spawn(options.binaryPath, [], {
        cwd: options.workingDirectory,
        env: environment,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      throw new Error(`Impossible de lancer bedrock_server : ${(error as Error).message}`);
    }
    this.child = child;

    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const pendingLines: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
    const truncatedLines: Record<'stdout' | 'stderr', boolean> = { stdout: false, stderr: false };
    let rollingOutput = '';

    // A child can close stdin between our writable check and a write. Node
    // reports that asynchronously (for example as EPIPE), so a try/catch
    // around write() alone would leave an unhandled stream error in the panel.
    child.stdin?.on('error', () => {
      this.appendLine('PROCESS', 'L’entrée console Bedrock est fermée ou inaccessible ; aucune commande n’est confirmée.', 'warn');
    });
    let eulaAnswered = false;
    let settled = false;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(new BedrockStartTimeoutError(options.timeoutMs));
      }, options.timeoutMs);

      const onAbort = () => {
        const reason = options.signal?.reason;
        fail(reason instanceof Error ? reason : new Error('Démarrage Bedrock annulé.'));
      };
      const cleanStartListeners = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      const succeed = () => {
        if (settled) return;
        settled = true;
        if (this.child === child && child.exitCode === null && child.signalCode === null) {
          this.readyChildren.add(child);
          this.ready = true;
        }
        cleanStartListeners();
        resolve();
      };

      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanStartListeners();
        reject(error);
      };

      const consumeText = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
        const decoded = decoders[stream].write(chunk);
        if (!decoded) return;
        rollingOutput = `${rollingOutput}${decoded}`.slice(-6000);
        pendingLines[stream] += decoded;

        if (!eulaAnswered && this.isEulaPrompt(rollingOutput)) {
          eulaAnswered = true;
          try {
            child.stdin?.write('y\n');
            options.onEulaPrompt();
            this.appendLine('EULA', 'Prompt EULA reconnu ; réponse automatique « y » envoyée.', 'warn');
          } catch (error) {
            this.appendLine('EULA', `Échec de l’envoi de la réponse EULA : ${(error as Error).message}`, 'error');
          }
        }

        const buffer = pendingLines[stream];
        const parts = buffer.split(/\r?\n/);
        pendingLines[stream] = parts.pop() ?? '';
        for (const line of parts) {
          this.consumeLine(line, stream);
          // A complete, untruncated line is required. A suffix of an
          // oversized warning or a partial write is not evidence of startup.
          if (!truncatedLines[stream] && this.isReadyMessage(line)) succeed();
          truncatedLines[stream] = false;
        }

        while (pendingLines[stream].length > 16_384) {
          this.consumeLine(pendingLines[stream].slice(0, 16_384), stream);
          pendingLines[stream] = pendingLines[stream].slice(16_384);
          truncatedLines[stream] = true;
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => consumeText('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => consumeText('stderr', chunk));

      child.once('error', (error) => {
        this.appendLine('PROCESS', `Erreur du processus Bedrock : ${error.message}`, 'error');
        fail(new Error(`Impossible de lancer bedrock_server : ${error.message}`));
      });

      child.once('close', (code, signal) => {
        this.closedChildren.add(child);
        for (const stream of ['stdout', 'stderr'] as const) {
          const tail = pendingLines[stream] + decoders[stream].end();
          if (tail.trim()) this.consumeLine(tail, stream);
        }
        const wasReady = this.readyChildren.has(child);
        const intentional = this.intentionalStops.has(child);
        if (this.child === child) {
          this.child = null;
          this.ready = false;
        }
        this.onlinePlayerKeys.clear();
        this.emit('players', 0);
        const description = signal ? `signal ${signal}` : `code ${code ?? 'inconnu'}`;
        const level: LogLevel = code === 0 || intentional ? 'warn' : 'error';
        this.appendLine('PROCESS', `bedrock_server arrêté (${description}).`, level);
        const exit: ProcessExit = { code, signal, wasReady, intentional };
        this.emit('exit', exit);
        if (!settled) fail(new Error(`bedrock_server s’est arrêté avant d’être prêt (${description}).`));
      });

      if (options.signal?.aborted) onAbort();
      else options.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  sendCommand(command: string): boolean {
    if (!this.isReady || !this.child?.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) return false;
    if (!command || command.length > COMMAND_MAX_LENGTH || /[\r\n\0]/.test(command)) return false;
    try {
      this.child.stdin.write(`${command}\n`);
      this.appendLine('CONSOLE', `> ${command}`, 'exec');
      return true;
    } catch {
      return false;
    }
  }

  /** Captures bounded Bedrock output for a command without exposing process stdin or shell access. */
  waitForCommandOutput(
    command: string,
    complete: (lines: readonly string[]) => boolean,
    timeoutMs = 4_000,
    quietMs = 180,
  ): Promise<string[] | null> {
    return new Promise<string[] | null>((resolve, reject) => {
      const lines: string[] = [];
      let size = 0;
      let settled = false;
      let timeout: NodeJS.Timeout;
      let quietTimer: NodeJS.Timeout | null = null;
      const cleanup = () => {
        clearTimeout(timeout);
        if (quietTimer) clearTimeout(quietTimer);
        this.removeListener('line', onLine);
        this.removeListener('exit', onExit);
      };
      const finish = (result: string[] | null, error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(result);
      };
      const onLine = (line: ConsoleLog) => {
        if (line.tag !== 'BDS' && line.tag !== 'BDS STDERR') return;
        const message = line.message.slice(0, 4096);
        size += Buffer.byteLength(message, 'utf8');
        if (size > 96 * 1024 || lines.length >= 256) {
          finish(null, new Error('La réponse de Bedrock est trop volumineuse pour être capturée en toute sécurité.'));
          return;
        }
        lines.push(message);
        try {
          if (complete(lines)) {
            if (quietTimer) clearTimeout(quietTimer);
            quietTimer = setTimeout(() => finish([...lines]), quietMs);
            quietTimer.unref?.();
          }
        } catch (error) {
          finish(null, error as Error);
        }
      };
      const onExit = () => finish(null);

      timeout = setTimeout(() => finish(null), timeoutMs);
      timeout.unref?.();
      this.on('line', onLine);
      this.once('exit', onExit);
      if (!this.sendCommand(command)) finish(null);
    });
  }

  /** A restart must not force-kill an unresponsive world and then reopen it. */
  async stopForRestart(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Redémarrage annulé.');
    const child = this.child;
    if (!child || !this.isReady) throw new Error('Bedrock n’est plus prêt pour un arrêt gracieux.');
    const stopPromise = (async () => {
      if (!this.sendCommand('stop')) throw new Error('La commande d’arrêt Bedrock n’a pas pu être envoyée.');
      this.intentionalStops.add(child);
      this.ready = false;
      // Wait for the streams to close as well as the process to exit, and do
      // not reopen the world after a crash or signal during the stop request.
      if (!await this.waitForClose(child, timeoutMs, signal)) throw new BedrockStopTimeoutError(timeoutMs);
      if (child.exitCode !== 0 || child.signalCode !== null) {
        throw new Error('Bedrock ne s’est pas arrêté proprement ; aucun nouveau processus n’a été démarré.');
      }
    })();
    this.stopPromise = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (this.stopPromise === stopPromise) this.stopPromise = null;
    }
  }

  async stop(timeoutMs: number): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const stopPromise = this.performStop(timeoutMs);
    this.stopPromise = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (this.stopPromise === stopPromise) this.stopPromise = null;
    }
  }

  private async performStop(timeoutMs: number): Promise<void> {
    const child = this.child;
    if (!child) {
      this.ready = false;
      return;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      this.ready = false;
      await this.waitForExit(child, 5000);
      return;
    }

    this.intentionalStops.add(child);
    const sentGracefulCommand = this.sendCommand('stop');
    this.ready = false;

    const gracefulWaitMs = sentGracefulCommand ? Math.max(250, Math.floor(timeoutMs / 2)) : 0;
    if (sentGracefulCommand && await this.waitForExit(child, gracefulWaitMs)) return;

    if (sentGracefulCommand) {
      this.appendLine('PROCESS', 'La commande console « stop » n’a pas arrêté Bedrock ; envoi de SIGTERM.', 'warn');
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // Continue to the bounded wait and SIGKILL fallback.
    }

    const termWaitMs = sentGracefulCommand ? Math.max(250, timeoutMs - gracefulWaitMs) : timeoutMs;
    if (await this.waitForExit(child, termWaitMs)) return;

    this.appendLine('PROCESS', 'Aucun arrêt après SIGTERM ; envoi de SIGKILL.', 'warn');
    try {
      child.kill('SIGKILL');
    } catch {
      // The child may have exited between the timeout and kill.
    }
    const killed = await this.waitForExit(child, 5000);
    if (!killed && child.exitCode === null && child.signalCode === null) {
      throw new Error('bedrock_server est toujours actif après SIGKILL ; arrêt annulé pour protéger les données.');
    }
  }

  async close(): Promise<void> {
    await this.logFile.close();
  }

  private async waitForClose(child: ChildProcess, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.closedChildren.has(child)) return true;
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Redémarrage annulé.');
    return new Promise<boolean>((resolve, reject) => {
      let finished = false;
      let timer: NodeJS.Timeout;
      const finish = (closed: boolean, error?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        child.removeListener('close', onClose);
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(closed || this.closedChildren.has(child));
      };
      const onClose = () => finish(true);
      const onAbort = () => finish(false, signal?.reason instanceof Error ? signal.reason : new Error('Redémarrage annulé.'));
      child.once('close', onClose);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finish(false), timeoutMs);
      if (signal?.aborted) onAbort();
      else if (this.closedChildren.has(child)) finish(true);
    });
  }

  private async waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (this.closedChildren.has(child)) return true;
    return new Promise<boolean>((resolve) => {
      let finished = false;
      let timer: NodeJS.Timeout;
      const finish = (closed: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        child.removeListener('close', onClose);
        resolve(closed || this.closedChildren.has(child) || child.exitCode !== null || child.signalCode !== null);
      };
      const onClose = () => finish(true);
      child.once('close', onClose);
      timer = setTimeout(() => finish(false), timeoutMs);
      if (this.closedChildren.has(child)) finish(true);
    });
  }

  private isEulaPrompt(text: string): boolean {
    return /(?:do you (?:agree to|accept).{0,100}(?:eula|end user license)|(?:eula|end user license).{0,100}(?:agree|accept).{0,50}(?:\?|\by\/n\b|yes\/no))/is.test(text);
  }

  private isReadyMessage(text: string): boolean {
    // BDS can announce UDP before loading finishes. Recognize only an exact
    // startup message with no prefix, [INFO], or the observed timestamped
    // INFO prefix. Arbitrary bracketed player/chat text is not a log prefix.
    // Other BDS formats remain unconfirmed rather than being guessed ready.
    return /^[ \t]*(?:\[(?:(?:\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?::\d{1,6}|\.\d{1,6})?)[ \t]+)?INFO\][ \t]*)?server started\.?[ \t]*$/i.test(text);
  }

  private consumeLine(rawLine: string, stream: 'stdout' | 'stderr'): void {
    const message = rawLine.replace(/\0/g, '').trimEnd();
    if (!message.trim()) return;

    const playerEvent = parsePlayerLifecycleDetails(message);
    if (playerEvent) {
      const previousCount = this.onlinePlayerKeys.size;
      if (playerEvent.action === 'connected') this.onlinePlayerKeys.add(playerEvent.playerKey);
      else this.onlinePlayerKeys.delete(playerEvent.playerKey);
      if (previousCount !== this.onlinePlayerKeys.size) this.emit('players', this.onlinePlayerKeys.size);
      this.emit('player', { ...playerEvent });
    }

    const level: LogLevel = /\b(error|fatal|failed|exception)\b/i.test(message)
      ? 'error'
      : /\b(warn|warning)\b/i.test(message)
        ? 'warn'
        : 'info';
    this.appendLine(stream === 'stderr' ? 'BDS STDERR' : 'BDS', message, level);
  }

  private appendLine(tag: string, message: string, level: LogLevel): void {
    const line: ConsoleLog = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      tag,
      message,
      level,
    };
    this.recentLines.push(line);
    if (this.recentLines.length > MAX_RECENT_LINES) this.recentLines.splice(0, this.recentLines.length - MAX_RECENT_LINES);
    this.logFile.append(`${line.timestamp} [${line.tag}] ${line.message}`);
    this.emit('line', { ...line });
  }
}

function sendUpgradeError(socket: import('node:stream').Duplex, status: number, message: string): void {
  const label = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Not Found';
  socket.write(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${message}`);
  socket.destroy();
}

/** Authenticated WebSocket bridge. The browser never gets process or shell access. */
export function attachConsoleWebSocket(
  httpServer: HttpServer,
  auth: PanelAuthService,
  bedrockConsole: BedrockConsole,
  stateStore: StateStore,
  /** External commands must not bypass an active lifecycle or world reservation. */
  isOperationBusy: () => boolean,
  audit?: Pick<AuditLog, 'record'>,
  trustProxy?: ProxyTrustFunction,
): { close: () => Promise<void> } {
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });

  const onUpgrade = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const host = request.headers.host;
    if (!host) return sendUpgradeError(socket, 404, 'Not found');
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', `http://${host}`).pathname;
    } catch {
      return sendUpgradeError(socket, 404, 'Not found');
    }
    if (pathname !== '/api/server/console') {
      socket.destroy();
      return;
    }

    // WebSocket upgrades do not pass through Express middleware. Re-check HTTPS,
    // the HttpOnly session cookie, and Origin before accepting the upgrade.
    const requestLike = request as unknown as import('express').Request;
    if (process.env.NODE_ENV === 'production' && !isHttpsRequest(requestLike, trustProxy)) {
      return sendUpgradeError(socket, 403, 'HTTPS required');
    }
    if (!auth.getPrincipal(requestLike)) return sendUpgradeError(socket, 401, 'Authentication required');
    if (!isSameOriginRequest(requestLike, trustProxy)) return sendUpgradeError(socket, 403, 'Invalid origin');

    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
    });
  };

  httpServer.on('upgrade', onUpgrade);
  webSocketServer.on('connection', (webSocket, request) => {
    const requestLike = request as unknown as import('express').Request;
    const send = (payload: unknown) => {
      if (webSocket.readyState !== WebSocket.OPEN) return;
      if (!auth.getPrincipal(requestLike)) {
        webSocket.close(4401, 'Session expired');
        return;
      }
      webSocket.send(JSON.stringify(payload));
    };

    const initialPrincipal = auth.getPrincipal(requestLike);
    if (!initialPrincipal) {
      webSocket.close(4401, 'Session expired');
      return;
    }
    send({
      type: 'snapshot',
      lines: hasMinimumRole(initialPrincipal.role, 'admin') ? bedrockConsole.getRecentLines() : [],
      state: redactPanelStateForRole(stateStore.getSnapshot(), initialPrincipal.role),
    });

    const onLine = (line: ConsoleLog) => {
      const current = auth.getPrincipal(requestLike);
      if (current && hasMinimumRole(current.role, 'admin')) send({ type: 'line', line });
    };
    const onState = (state: ReturnType<StateStore['getSnapshot']>) => {
      const current = auth.getPrincipal(requestLike);
      if (!current) {
        if (webSocket.readyState === WebSocket.OPEN) webSocket.close(4401, 'Session expired');
        return;
      }
      send({ type: 'state', state: redactPanelStateForRole(state, current.role) });
    };
    const unsubscribeSessions = auth.onSessionChange(() => {
      const current = auth.getPrincipal(requestLike);
      if (webSocket.readyState !== WebSocket.OPEN) return;
      if (!current) webSocket.close(4401, 'Session expired');
      else if (current.role !== initialPrincipal.role) webSocket.close(4403, 'Permissions changed');
    });
    bedrockConsole.on('line', onLine);
    stateStore.on('change', onState);
    const sessionTimer = setInterval(() => {
      if (!auth.getPrincipal(requestLike) && webSocket.readyState === WebSocket.OPEN) {
        webSocket.close(4401, 'Session expired');
      }
    }, 30_000);
    sessionTimer.unref();

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(sessionTimer);
      unsubscribeSessions();
      bedrockConsole.removeListener('line', onLine);
      stateStore.removeListener('change', onState);
    };

    webSocket.on('message', (data) => {
      let message: unknown;
      try {
        message = JSON.parse(data.toString()) as unknown;
      } catch {
        send({ type: 'error', error: 'Message JSON invalide.' });
        return;
      }
      if (typeof message !== 'object' || message === null || (message as { type?: unknown }).type !== 'command') {
        send({ type: 'error', error: 'Type de message non pris en charge.' });
        return;
      }
      const principal = auth.getPrincipal(requestLike);
      if (!principal || !hasMinimumRole(principal.role, 'operator')) {
        send({ type: 'error', error: 'Le rôle opérateur est requis pour envoyer des commandes Bedrock.' });
        return;
      }
      const command = (message as { command?: unknown }).command;
      if (typeof command !== 'string' || !command.trim() || command.length > COMMAND_MAX_LENGTH || /[\r\n\0]/.test(command)) {
        send({ type: 'error', error: 'Commande invalide : une seule ligne de 1 000 caractères maximum est acceptée.' });
        return;
      }
      const trimmed = command.trim();
      if (!hasMinimumRole(principal.role, 'admin') && !isOperatorConsoleCommandAllowed(trimmed)) {
        send({ type: 'error', error: 'Le rôle administrateur est requis pour cette commande Bedrock.' });
        return;
      }
      let operationBusy = true;
      try { operationBusy = isOperationBusy(); } catch { /* Fail closed if the reservation state is unavailable. */ }
      if (operationBusy) {
        send({ type: 'error', error: 'Une opération Bedrock ou une sauvegarde est en cours ; commandes console temporairement suspendues.' });
        return;
      }
      if (!bedrockConsole.sendCommand(trimmed)) {
        send({ type: 'error', error: 'Le serveur Bedrock n’est pas prêt ou la console est fermée.' });
        return;
      }
      if (audit) {
        void audit.record(principal, 'bedrock-console-command', 'Commande transmise à stdin Bedrock ; résultat non confirmé.').catch(() => undefined);
      }
    });

    webSocket.once('close', cleanup);
    webSocket.once('error', cleanup);
  });

  return {
    close: async () => {
      httpServer.removeListener('upgrade', onUpgrade);
      const clients = [...webSocketServer.clients];
      const closed = new Promise<void>((resolve) => webSocketServer.close(() => resolve()));
      for (const client of clients) client.close(1001, 'Panel shutting down');
      const terminateTimer = setTimeout(() => {
        for (const client of clients) {
          if (client.readyState !== WebSocket.CLOSED) client.terminate();
        }
      }, 1000);
      terminateTimer.unref();
      try {
        await closed;
      } finally {
        clearTimeout(terminateTimer);
      }
    },
  };
}
