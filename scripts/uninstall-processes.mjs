#!/usr/bin/env node
/** Read-only Linux process inspection. Ports and PID files never prove ownership. */
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { within } from './install-manifest.mjs';

const missing = new Set(['ENOENT', 'ESRCH']);
const denied = new Set(['EACCES', 'EPERM']);
const stripped = (value) => value?.replace(/ \(deleted\)$/, '') ?? null;
function read(action) {
  try { return { value: action() }; }
  catch (error) {
    if (missing.has(error?.code)) return { missing: true };
    if (denied.has(error?.code)) return { denied: true };
    throw error;
  }
}
function inspect(pid) {
  const base = `/proc/${pid}`;
  const stat = read(() => readFileSync(`${base}/stat`, 'utf8'));
  if (stat.missing) return null;
  if (stat.denied) return { pid, unknown: true };
  const end = stat.value.lastIndexOf(')');
  const items = end < 0 ? [] : stat.value.slice(end + 1).trim().split(/\s+/);
  if (items.length < 20 || !/^\d+$/.test(items[1]) || !/^\d+$/.test(items[19])) return { pid, unknown: true };
  if (items[0] === 'Z' || items[0] === 'X') return null;
  const argsResult = read(() => readFileSync(`${base}/cmdline`));
  if (argsResult.missing) return null;
  const args = argsResult.denied ? null : argsResult.value.toString('utf8').split('\0').filter(Boolean);
  if (args?.length === 0 && (Number(items[6]) & 0x00200000)) return null; // kernel thread
  const cwd = read(() => readlinkSync(`${base}/cwd`));
  const exe = read(() => readlinkSync(`${base}/exe`));
  if (cwd.missing && exe.missing && args?.length && read(() => readFileSync(`${base}/stat`, 'utf8')).missing) return null;
  return { pid, ppid: Number(items[1]), start: items[19], args, cwd: cwd.value ?? null, exe: exe.value ?? null,
    hidden: Boolean(argsResult.denied || cwd.denied || cwd.missing || exe.denied || exe.missing || (!cwd.value && !exe.value && args?.length === 0)) };
}
function panelEntry(root) {
  try {
    const file = path.join(root, 'build/server.js');
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && realpathSync(file) === file;
  } catch (error) {
    if (missing.has(error?.code) || denied.has(error?.code)) return false;
    throw error;
  }
}
function isPanel(item, root, safe) {
  if (!safe || item.cwd !== root || !item.exe || !item.args || item.args.length !== 2 || !item.args[1] || item.args[1].startsWith('-')) return false;
  return /^node(?:js)?(?:[-.0-9]*)$/.test(path.basename(stripped(item.exe))) &&
    path.resolve(root, item.args[1]) === path.join(root, 'build/server.js');
}
function managerArgument(argument, cwd, root) {
  if (!argument || argument.startsWith('-')) return false;
  const file = path.isAbsolute(argument) ? path.normalize(argument) : cwd ? path.resolve(cwd, argument) : null;
  if (!file) return ['manage.sh', './manage.sh', 'ncraft'].includes(argument);
  if (file === path.join(root, 'manage.sh')) return true;
  if (path.basename(file) !== 'ncraft') return false;
  try { return realpathSync(file) === path.join(root, 'manage.sh'); } catch { return false; }
}
function openUnderRoot(pid, root) {
  const base = `/proc/${pid}/fd`;
  const fds = read(() => readdirSync(base));
  // A vanished process has no remaining descriptors; a denied listing cannot
  // prove that it is independent of the installation.
  if (!fds.value) return { related: false, unknown: Boolean(fds.denied) };
  let unknown = false;
  for (const fd of fds.value) {
    const result = read(() => readlinkSync(`${base}/${fd}`));
    if (result.denied) unknown = true;
    if (result.value && path.isAbsolute(result.value) && within(root, stripped(result.value))) return { related: true, unknown };
  }
  return { related: false, unknown };
}
function tree(processes, seeds) {
  const result = new Set(seeds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const proc of processes.values()) {
      if (!result.has(proc.pid) && result.has(proc.ppid)) { result.add(proc.pid); changed = true; }
    }
  }
  return result;
}
export function inspectProcesses(root, bedrockDirectory) {
  const processes = new Map();
  for (const entry of readdirSync('/proc').filter((name) => /^[1-9]\d*$/.test(name))) {
    const processInfo = inspect(Number(entry));
    if (processInfo) processes.set(processInfo.pid, processInfo);
  }
  const safe = panelEntry(root);
  const panels = [...processes.values()].filter((item) => isPanel(item, root, safe));
  const owned = tree(processes, panels.map((item) => item.pid));
  const ancestors = new Set();
  let parent = process.pid;
  while (parent && !ancestors.has(parent)) { ancestors.add(parent); parent = processes.get(parent)?.ppid; }
  const related = [];
  const uncertain = [];
  let inaccessible = 0;
  const bedrock = bedrockDirectory ? path.join(bedrockDirectory, 'bedrock_server') : null;
  for (const item of processes.values()) {
    if (panels.some((panel) => panel.pid === item.pid)) { if (ancestors.has(item.pid)) uncertain.push(item.pid); continue; }
    if (ancestors.has(item.pid) || owned.has(item.pid)) continue;
    if (item.hidden || item.unknown) {
      // A visible command line alone cannot rule out a hidden cwd, executable,
      // or open descriptor under the clone or an external Bedrock directory.
      inaccessible++;
      uncertain.push(item.pid);
      continue;
    }
    const exe = stripped(item.exe);
    const argv0 = item.args?.[0] ?? '';
    const descriptors = openUnderRoot(item.pid, root);
    const inRoot = [item.cwd, exe, ...(item.args ?? [])].some((value) => value && path.isAbsolute(value) && within(root, stripped(value))) ||
      (item.args ?? []).slice(0, 3).some((value) => managerArgument(value, item.cwd, root)) || descriptors.related;
    const usesBedrock = bedrock && (exe === bedrock || (path.isAbsolute(argv0) && path.normalize(argv0) === bedrock) ||
      (item.cwd === bedrockDirectory && path.basename(exe ?? argv0) === 'bedrock_server'));
    if (inRoot || usesBedrock) related.push(item.pid);
    else if (descriptors.unknown) { inaccessible++; uncertain.push(item.pid); }
  }
  return { processes, panels, related, uncertain, inaccessible };
}
export function verifiedPanel(root, identity) {
  const current = inspect(identity.pid);
  return current?.start === identity.start && isPanel(current, root, panelEntry(root));
}
export function stillAlive(processes, identity) {
  const current = processes.get(identity.pid);
  return current && current.start === identity.start ? current : null;
}
export function collectChildren(snapshot, tracked) {
  const seeds = [...tracked.values()].filter((item) => stillAlive(snapshot.processes, item)).map((item) => item.pid);
  for (const pid of tree(snapshot.processes, seeds)) {
    const item = snapshot.processes.get(pid);
    if (item?.start) tracked.set(`${pid}:${item.start}`, { pid, start: item.start });
  }
}
export function binaryInUse(snapshot, binary) {
  return [...snapshot.processes.values()].some((item) => {
    if (item.unknown || (item.hidden && !item.args?.length)) return true;
    if (stripped(item.exe) === binary.path || item.args?.some((arg) => path.isAbsolute(arg) && path.normalize(arg) === binary.path)) return true;
    return item.hidden && path.basename(item.args?.[0] ?? '') === binary.name;
  });
}
