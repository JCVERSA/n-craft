/*!
 * Dependency-free dotenv-compatible scanning. Offsets refer to the original
 * text so a caller can preserve comments, line endings and multiline values.
 *
 * Portions derived from dotenv:
 * Copyright (c) 2015, Scott Motte
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * * Redistributions of source code must retain the above copyright notice, this
 *   list of conditions and the following disclaimer.
 *
 * * Redistributions in binary form must reproduce the above copyright notice,
 *   this list of conditions and the following disclaimer in the documentation
 *   and/or other materials provided with the distribution.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

// Mirrors the locked dotenv parser. Capture indices let us recognize multiline
// values without mistaking assignment-shaped text inside them for real keys.
const ASSIGNMENT = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/dmg;

function normalizeLines(source) {
  const characters = [];
  const offsets = [0];
  for (let index = 0; index < source.length;) {
    if (source[index] === '\r') {
      characters.push('\n');
      index += source[index + 1] === '\n' ? 2 : 1;
    } else {
      characters.push(source[index]);
      index += 1;
    }
    offsets.push(index);
  }
  return { text: characters.join(''), offsets };
}

function decodeValue(raw) {
  let value = (raw ?? '').trim();
  const quote = value[0];
  value = value.replace(/^(['"`])([\s\S]*)\1$/mg, '$2');
  if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
  return value;
}

/** @param {string} source */
export function scanEnvironment(source) {
  const { text, offsets } = normalizeLines(source);
  const entries = [];
  const issues = [];
  const lineAt = (offset) => text.slice(0, offset).split('\n').length;
  const matcher = new RegExp(ASSIGNMENT.source, ASSIGNMENT.flags);
  let match;
  while ((match = matcher.exec(text)) !== null) {
    const [keyStart, keyEnd] = match.indices[1];
    const [rawStart, rawEnd] = match.indices[2] ?? [keyEnd, keyEnd];
    const lineStart = text.lastIndexOf('\n', keyStart - 1) + 1;
    const nextNewline = text.indexOf('\n', Math.max(keyEnd, rawEnd));
    const lineEnd = nextNewline === -1 ? text.length : nextNewline;
    const leading = text.slice(lineStart, keyStart);
    const prior = text.slice(match.index, lineStart);
    // dotenv accepts Unicode horizontal whitespace (including an initial BOM).
    // Never let those classes consume a line break into the next assignment.
    const operator = text.slice(keyEnd).match(/^(?:[^\S\r\n\u2028\u2029]*=[^\S\r\n\u2028\u2029]*|:[^\S\r\n\u2028\u2029]+)/);
    const raw = match[2] ?? '';
    const trimmed = raw.trim();
    const quote = trimmed[0];
    const startsQuoted = quote === '"' || quote === "'" || quote === '`';
    const malformedQuote = startsQuoted && (trimmed.length < 2 || trimmed.at(-1) !== quote);
    const leadingRaw = (raw.match(/^[^\S\r\n\u2028\u2029]*/) ?? [''])[0].length;
    const valueStart = match.indices[2] ? rawStart + leadingRaw : keyEnd + (operator?.[0].length ?? 0);
    if (!/^[^\S\r\n\u2028\u2029]*(?:export[^\S\r\n\u2028\u2029]+)?$/.test(leading) || prior.trim() || !operator ||
      /[\n\u2028\u2029]/.test(text.slice(keyEnd, valueStart)) || malformedQuote) issues.push({ line: lineAt(lineStart) });
    entries.push({ key: match[1], value: decodeValue(raw), line: lineAt(lineStart), start: offsets[lineStart], end: offsets[lineEnd] });
  }
  // Do not treat an unparseable setting as safely absent. Ignore lines covered
  // by a parsed multiline value, including assignment-shaped secret text.
  let lineStart = 0;
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const sourceStart = offsets[lineStart];
    const covered = entries.some((entry) => entry.start <= sourceStart && sourceStart <= entry.end);
    const line = text.slice(lineStart, lineEnd);
    if (!covered && /^[^\S\r\n\u2028\u2029]*(?:export[^\S\r\n\u2028\u2029]+)?(?:PANEL_TOKEN|NCRAFT_PORT)(?![\w.-])/.test(line)) issues.push({ line: lineAt(lineStart) });
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  const values = Object.create(null);
  for (const entry of entries) values[entry.key] = entry.value;
  return { values, entries, issues };
}
