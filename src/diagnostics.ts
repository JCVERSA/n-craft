import type { ConsoleLog, MonitoringSample, OperationAlert, SystemPreflight } from './types/backend.ts';

/** Export only explicitly selected operational values; regex redaction is not a privacy boundary. */
export function diagnosticTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function diagnosticNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function diagnosticSystemSummary(system: SystemPreflight) {
  return {
    checkedAt: diagnosticTimestamp(system.checkedAt),
    glibcVersion: system.glibcVersion && /^\d+(?:\.\d+){0,3}$/.test(system.glibcVersion) ? system.glibcVersion : null,
    checks: {
      glibc: system.glibc.ok === true,
      libcurl: system.libcurl.ok === true,
      legacyOpenSsl: system.legacyOpenSsl.ok === true,
      portwarpBinary: system.portwarpBinary.ok === true,
      localtonetBinary: system.localtonetBinary.ok === true,
      playitBinary: system.playitBinary.ok === true,
      playitCliBinary: system.playitCliBinary.ok === true,
      bedrockBinary: system.bedrockBinary.ok === true,
    },
    deployReady: system.deployReady === true,
    memoryLimitBytes: diagnosticNumber(system.memoryLimitBytes),
    memoryRequirementBytes: diagnosticNumber(system.memoryRequirementBytes),
    memoryWarning: system.memoryWarning === true,
    dataDiskFreeBytes: diagnosticNumber(system.dataDiskFreeBytes),
    serverDiskFreeBytes: diagnosticNumber(system.serverDiskFreeBytes),
    dataDiskRequiredBytes: diagnosticNumber(system.dataDiskRequiredBytes),
    serverDiskRequiredBytes: diagnosticNumber(system.serverDiskRequiredBytes),
    sharedDiskVolume: typeof system.sharedDiskVolume === 'boolean' ? system.sharedDiskVolume : null,
    diskWarning: system.diskWarning === true,
    warningCount: system.warnings.length,
  };
}

export function diagnosticSamples(samples: readonly MonitoringSample[]) {
  return samples.slice(-240).map((sample) => ({
    timestamp: diagnosticTimestamp(sample.timestamp),
    cpuPercent: diagnosticNumber(sample.cpuPercent),
    memoryBytes: diagnosticNumber(sample.memoryBytes),
    playersOnline: diagnosticNumber(sample.playersOnline),
    dataDiskFreeBytes: diagnosticNumber(sample.dataDiskFreeBytes),
    serverDiskFreeBytes: diagnosticNumber(sample.serverDiskFreeBytes),
  }));
}

export function redactDiagnosticText(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:(?:access|refresh|id)[_-]?)?(?:token|secret|password|passwd)|api[_ -]?key|client[_ -]?secret|authorization|cookie)\b\s*[:=]\s*["']?[^\s,;"']+/gi, '$1=[REDACTED]')
    .replace(/\b[A-Z0-9]{4,8}-[A-Z0-9]{4,8}\b/g, '[CODE REDACTED]')
    .replace(/(^|[^A-Za-z0-9])xuid(?:\s*[:=]\s*|\s+)\d{1,20}\b/gi, '$1xuid=[REDACTED]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP REDACTED]')
    .replace(/(?:[A-Za-z]:\\|\/)(?:[^\s"'<>|]+[\\/])+[^\s"'<>|]*/g, '[PATH REDACTED]')
    .replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

export function sanitizedSystemReport(system: SystemPreflight): Omit<SystemPreflight, 'warnings'> & { warnings: string[] } {
  return {
    ...system,
    glibc: { ...system.glibc, detail: redactDiagnosticText(system.glibc.detail) },
    libcurl: { ...system.libcurl, detail: redactDiagnosticText(system.libcurl.detail) },
    legacyOpenSsl: { ...system.legacyOpenSsl, detail: redactDiagnosticText(system.legacyOpenSsl.detail) },
    portwarpBinary: { ...system.portwarpBinary, detail: redactDiagnosticText(system.portwarpBinary.detail) },
    localtonetBinary: { ...system.localtonetBinary, detail: redactDiagnosticText(system.localtonetBinary.detail) },
    playitBinary: { ...system.playitBinary, detail: redactDiagnosticText(system.playitBinary.detail) },
    playitCliBinary: { ...system.playitCliBinary, detail: redactDiagnosticText(system.playitCliBinary.detail) },
    bedrockBinary: { ...system.bedrockBinary, detail: redactDiagnosticText(system.bedrockBinary.detail) },
    warnings: system.warnings.map(redactDiagnosticText),
  };
}

export function sanitizedLogLines(lines: readonly ConsoleLog[]): ConsoleLog[] {
  return lines
    .filter((line) => line.tag !== 'CONSOLE' && !/chat|message received|\bplayer\b|\bxuid\b|gamertag|joined the game|left the game/i.test(line.message))
    .slice(-120)
    .map((line) => ({ ...line, message: redactDiagnosticText(line.message) }));
}

export function sanitizedSamples(samples: readonly MonitoringSample[]): MonitoringSample[] {
  return samples.slice(-240).map((sample) => ({ ...sample }));
}

export function sanitizedAlerts(alerts: readonly OperationAlert[]): OperationAlert[] {
  return alerts.map((alert) => ({ ...alert, detail: redactDiagnosticText(alert.detail) }));
}
