/**
 * Removes secrets before data leaves the process.
 * The same file is in the Node.js, Bun and Deno agents.
 */

const HIDDEN = '[hidden]';

const SECRET_NAME =
  /pass(word|wd|phrase)?$|pwd|secret|token|api_?key|access_?key|private_?key|credential|authorization|cookie|session_?id|dsn$|connection_?string/i;

const SECRET_TEXT: Array<[RegExp, string]> = [
  // user:password@host in a URL
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(@)/gi, `$1${HIDDEN}$2`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/\b((?:password|passwd|pwd|secret|token|api_?key)["']?\s*[=:]\s*["']?)[^\s"'&,;}]+/gi, `$1${HIDDEN}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, HIDDEN],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abpr]|aiv_mon|AKIA)[-_]?[A-Za-z0-9_-]{12,}/g, HIDDEN],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
];

export function scrubText(text: string): string {
  for (const [pattern, replacement] of SECRET_TEXT) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** A copy without secrets that JSON.stringify always accepts (no cycles, no bigint). */
export function scrub(value: unknown, depth = 0, parents: unknown[] = []): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  if (typeof value === 'function') return undefined;
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 24 || parents.includes(value)) return '[not shown]';
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Error) return scrubText(`${value.name}: ${value.message}`);
  const path = [...parents, value];
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1, path));

  const source = value as Record<string, unknown>;
  // A captured variable: { name: 'password', type: 'string', value: '...' }
  if (typeof source.name === 'string' && 'value' in source && SECRET_NAME.test(source.name)) {
    return { name: source.name, type: source.type, value: HIDDEN };
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    // A captured variable is an object with its own name. Any other value of a secret name goes.
    const item = source[key];
    result[key] = SECRET_NAME.test(key) && item !== null && item !== undefined ? HIDDEN : scrub(item, depth + 1, path);
  }
  return result;
}
