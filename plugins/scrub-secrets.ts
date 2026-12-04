import { Plugin } from '@opencode/plugin';
import { Error as ToolError } from '@opencode/plugin/promise/tool';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isBlockedPath } from '../extensions/security/secret-paths.ts';

// Variable names whose values are treated as credentials. Delimited words avoid names such as TOKENIZERS_PARALLELISM.
const SECRET_NAME =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?)(?:_|$)/i;
// Names that locate a credential or store rather than holding one, such as AWS_WEB_IDENTITY_TOKEN_FILE.
const LOCATION_NAME = /(?:_FILE|_PATH|_DIR|_HOME)$|^PASSWORD_STORE_/i;
// Values that name an existing file, such as GOOGLE_APPLICATION_CREDENTIALS=/home/me/key.json. Checking existence
// keeps base64 secrets that happen to start with / from being mistaken for paths.
const PATH_VALUE = /^(?:\/|~\/|[a-z]:[\\/])\S+$/i;
const isExistingPath = (value: string): boolean =>
  PATH_VALUE.test(value) && existsSync(value.startsWith('~/') ? `${homedir()}${value.slice(1)}` : value);
// A URL with an embedded password, such as postgres://user:password@host/db or https://:token@host.
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+@/gi;
// Short values such as `postgres` would rewrite ordinary text, so only longer literal values are redacted.
const MIN_LITERAL_LENGTH = 12;
const MAX_DEPTH = 8;
// Preserve encoded payloads in MCP media/resources and built-in file attachments, not ordinary data fields.
type ResultContext = 'result' | 'content' | 'resource' | 'attachment' | 'ordinary';
const isBinaryPayload = (value: object, key: string, item: unknown, context: ResultContext): boolean => {
  if (typeof item !== 'string') {
    return false;
  }
  const type: unknown = Reflect.get(value, 'type');
  // Tool results carry attached files as { type: 'file', uri, mime } content, where the uri can be a data URL.
  if (context === 'content' && key === 'uri') {
    return type === 'file' && typeof Reflect.get(value, 'mime') === 'string' && item.startsWith('data:');
  }
  if (context === 'content' && key === 'data') {
    return (type === 'image' || type === 'audio') && typeof Reflect.get(value, 'mimeType') === 'string';
  }
  if (context === 'resource' && key === 'blob') {
    return typeof Reflect.get(value, 'uri') === 'string';
  }
  return (
    context === 'attachment' &&
    key === 'url' &&
    type === 'file' &&
    typeof Reflect.get(value, 'mime') === 'string' &&
    item.startsWith('data:')
  );
};

// Key blocks are matched by their body, so code that merely mentions a BEGIN or END marker stays readable.
// A line break is a real newline or an escaped \n inside a JSON or code string. Lines may be indented, as in YAML,
// and may carry the read tool's `N: ` or the grep tool's `Line N: ` prefix. Bodies are long base64 lines,
// optionally after armor headers.
const PREFIX = '[ \\t]*(?:\\d+: |Line \\d+: )?';
const LINE = `(?:\\r?\\n|\\\\n)${PREFIX}`;
const LINE_START = `(?:(?<=^|\\n)|(?<=\\\\n))${PREFIX}`;
const KEY_BEGIN = '-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----';
const KEY_END = '-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----';
const KEY_HEADERS = `(?:${LINE}(?:[A-Za-z][\\w-]*: [^\\n\\\\]*)?)*?`;
const KEY_BODY = `(?:${LINE}[A-Za-z0-9+/=]{32,})+(?:${LINE}[A-Za-z0-9+/=]+)?`;
// Body lines followed by END without BEGIN mean the text starts inside a key, as with an offset read.
// The search starts from each END marker and looks back over a bounded window, so large base64 text without
// a marker costs linear time. The window fits PEM and armored PGP private keys.
const KEY_END_MARKER = new RegExp(KEY_END, 'g');
const LONE_KEY_BODY = new RegExp(`${LINE_START}[A-Za-z0-9+/=]{32,}(?:${LINE}[A-Za-z0-9+/=]+)*${LINE}$`);
const KEY_WINDOW = 16_384;
const redactLoneKeyEnds = (text: string): string => {
  let result = '';
  let last = 0;
  for (const match of text.matchAll(KEY_END_MARKER)) {
    const start = Math.max(last, match.index - KEY_WINDOW);
    const body = LONE_KEY_BODY.exec(text.slice(start, match.index));
    if (body === null) {
      continue;
    }
    result += `${text.slice(last, start + body.index)}[REDACTED:private-key]`;
    last = match.index + match[0].length;
  }
  return last === 0 ? text : result + text.slice(last);
};

const REDACTIONS: readonly (readonly [string, RegExp])[] = [
  // A block ends at its END line or, when output was cut, after its last body line.
  ['private-key', new RegExp(`${KEY_BEGIN}${KEY_HEADERS}${KEY_BODY}(?:${LINE}${KEY_END})?`, 'g')],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['github-token', /\bgh[opsur]_[A-Za-z0-9]{36,255}\b/g],
  ['github-token', /\bgithub_pat_\w{22,255}\b/g],
  ['gitlab-token', /\bglpat-[\w-]{20,}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['api-key', /\bsk-[\w-]{20,}\b/g],
  ['stripe-key', /\b[rs]k_live_[A-Za-z0-9]{20,}\b/g],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['google-api-key', /\bAIza[\w-]{35}\b/g],
  ['jwt', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g],
];
// Patches of files that block-secrets denies, as printed by `git diff`, `git log -p`, `git show <commit>`, or
// `diff -ru`. A `diff ` header or a `--- ` and `+++ ` pair names each file. Hunk lines of a denied file are dropped,
// and so is the text after its hunk headers, because Git copies a nearby file line there. An ordinary hunk ends when
// its header counts run out, or at the first line that cannot belong to it, so a cut or combined (`@@@`) hunk cannot
// hide the next `diff ` header. A denied hunk fails closed instead: after it, every line is dropped until a new file,
// commit, or hunk header, so word diffs and cut markers cannot leak its values. `GIT binary patch` data of a denied
// file is dropped up to its second blank line. Color codes are ignored when matching. Graph prefixes, indented or
// numbered lines, and escaped text are not recognized.
const SECRET_DIFF = '[REDACTED:secret-file-diff]';
const HUNK_HEADER = /^@{2,} [^@]*@{2,}/;
const HUNK_COUNTS = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const HUNK_LINE = /^[ +\-\\]|^$/;
const BINARY_PATCH = 'GIT binary patch';
const NEW_UNIT = /^(?:diff |commit |From [\da-f]{7,} |@@|GIT binary patch|Binary files )/;
// eslint-disable-next-line no-control-regex -- Terminal color sequences start with ESC.
const COLOR = /\x1b\[[\d;]*m/g;
const BINARY_LINE = /^(?:(?:literal|delta) \d+|[A-Za-z][\w!#$%&()*+;<=>?@^`{|}~-]*)?$/;
const namesBlockedPath = (paths: readonly string[]): boolean =>
  paths.some((path) => !path.startsWith('-') && isBlockedPath(path.replace(/["']/g, '')) !== undefined);
// An omitted hunk count means one line.
const hunkCount = (value: string | undefined): number => (value === undefined ? 1 : Number(value));
const headerPath = (line: string): string => line.slice(4).split('\t')[0] ?? '';
const redactSecretDiffs = (text: string): string => {
  if (!text.includes('@@') && !text.includes(BINARY_PATCH)) {
    return text;
  }
  let secret = false;
  let headerSecret = false;
  // Lines left in the current hunk from each side; undefined outside a hunk, and NaN in a combined hunk.
  let oldLeft: number | undefined;
  let newLeft = 0;
  // Blank lines left in a denied binary patch: one after the forward data and one after the reverse data.
  let binaryBlanks = 0;
  let changed = false;
  const lines: string[] = [];
  // Set after a denied hunk, until the next unit or a header-less `--- ` and `+++ ` pair.
  let deniedTail = false;
  const strip = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line).replace(COLOR, '');
  const source = text.split('\n');
  for (const [index, line] of source.entries()) {
    const eol = line.endsWith('\r') ? '\r' : '';
    const content = strip(line);
    if (deniedTail) {
      const pair = content.startsWith('--- ') && strip(source[index + 1] ?? '').startsWith('+++ ');
      if (!NEW_UNIT.test(content) && !pair) {
        continue;
      }
      deniedTail = false;
    }
    if (binaryBlanks > 0) {
      if (BINARY_LINE.test(content)) {
        if (content === '') {
          binaryBlanks--;
        }
        continue;
      }
      binaryBlanks = 0;
    }
    if (oldLeft !== undefined && !HUNK_LINE.test(content)) {
      // A denied hunk fails closed: word-diff or cut-marker lines drop until a new unit starts.
      if (secret && !NEW_UNIT.test(content)) {
        continue;
      }
      oldLeft = undefined;
      deniedTail = false;
    }
    if (oldLeft !== undefined) {
      if (!Number.isNaN(oldLeft)) {
        const marker = content[0];
        if (marker !== '+' && marker !== '\\') {
          oldLeft--;
        }
        if (marker !== '-' && marker !== '\\') {
          newLeft--;
        }
        if (oldLeft <= 0 && newLeft <= 0) {
          oldLeft = undefined;
          if (secret) {
            deniedTail = true;
          }
        }
      }
      if (secret) {
        continue;
      }
      lines.push(line);
      continue;
    }
    const hunk = HUNK_HEADER.exec(content);
    if (content.startsWith('diff ')) {
      headerSecret = namesBlockedPath(content.split(/\s+/).slice(1));
      secret = headerSecret;
    } else if (content.startsWith('--- ')) {
      // The first pair after a `diff ` header keeps its verdict; later pairs belong to header-less patches.
      secret = headerSecret || namesBlockedPath([headerPath(content)]);
      headerSecret = false;
    } else if (content.startsWith('+++ ')) {
      secret ||= namesBlockedPath([headerPath(content)]);
    } else if (content === BINARY_PATCH && secret) {
      lines.push(line, SECRET_DIFF + eol);
      binaryBlanks = 2;
      changed = true;
      continue;
    } else if (hunk !== null) {
      const counts = HUNK_COUNTS.exec(content);
      oldLeft = counts === null ? Number.NaN : hunkCount(counts[1]);
      newLeft = counts === null ? 0 : hunkCount(counts[2]);
      if (oldLeft === 0 && newLeft === 0) {
        oldLeft = undefined;
      }
      if (secret) {
        lines.push(hunk[0] + eol, SECRET_DIFF + eol);
        changed = true;
        continue;
      }
    }
    lines.push(line);
  }
  return changed ? lines.join('\n') : text;
};

const BEARER = /(authorization:\s*bearer\s+)[\w.~+/-]+=*/gi;

const hasUrlPassword = (value: string): boolean => {
  URL_PASSWORD.lastIndex = 0;
  return URL_PASSWORD.test(value);
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const createScrubber = () => {
  // OPENCODE_SCRUB_ENV_ALLOW names variables that shell commands still need, separated by commas.
  const allowed = new Set(
    (process.env.OPENCODE_SCRUB_ENV_ALLOW ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name.length > 0),
  );
  const secrets = Object.entries(process.env).flatMap(([name, value]) => {
    if (value === undefined || value === '' || allowed.has(name)) {
      return [];
    }
    const named = SECRET_NAME.test(name) && !LOCATION_NAME.test(name) && !isExistingPath(value);
    return named || hasUrlPassword(value) ? [[name, value] as const] : [];
  });
  const secretNames = secrets.map(([name]) => name);
  // Literal values of scrubbed variables are also redacted if a tool prints them from another source.
  const literals = secrets
    .filter(([, value]) => value.length >= MIN_LITERAL_LENGTH)
    .map(([name, value]) => [name, new RegExp(escapeRegExp(value), 'g')] as const);

  const redact = (text: string, kinds: Set<string>): string => {
    let result = text;
    const apply = (kind: string, pattern: RegExp, replacement: string) => {
      const next = result.replace(pattern, replacement);
      if (next !== result) {
        kinds.add(kind);
        result = next;
      }
    };
    const withoutSecretDiffs = redactSecretDiffs(result);
    if (withoutSecretDiffs !== result) {
      kinds.add('secret file diff');
      result = withoutSecretDiffs;
    }
    for (const [name, pattern] of literals) {
      apply('environment value', pattern, `[REDACTED:env:${name}]`);
    }
    for (const [kind, pattern] of REDACTIONS) {
      apply(kind, pattern, `[REDACTED:${kind}]`);
    }
    const withoutKeyEnds = redactLoneKeyEnds(result);
    if (withoutKeyEnds !== result) {
      kinds.add('private-key');
      result = withoutKeyEnds;
    }
    apply('bearer', BEARER, '$1[REDACTED:bearer]');
    apply('url-password', URL_PASSWORD, '$1[REDACTED:url-password]@');
    return result;
  };

  // Tool results hold { output, content, metadata }; content is a string or a list of text and file parts.
  // Every string in the result is redacted in a copy, except encoded binary payloads. Plain objects and arrays are
  // copied because the host can share or freeze the original result. Other objects keep their prototype unless one of
  // their own fields holds a secret. Then a plain copy of those fields replaces them, because the host sends results
  // to the model as JSON. Byte arrays, buffers, and dates are returned unchanged.
  function walk(value: unknown, kinds: Set<string>, depth: number, context: ResultContext): unknown {
    if (typeof value === 'string') {
      return redact(value, kinds);
    }
    if (depth >= MAX_DEPTH || typeof value !== 'object' || value === null) {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item: unknown) => walk(item, kinds, depth + 1, context));
    }
    const copyFields = (target: Set<string>) => {
      const copy: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (isBinaryPayload(value, key, item, context)) {
          copy[key] = item;
        } else {
          let childContext: ResultContext = 'ordinary';
          if (context === 'result' && Array.isArray(item)) {
            if (key === 'content') {
              childContext = 'content';
            } else if (key === 'attachments') {
              childContext = 'attachment';
            }
          } else if (context === 'content' && Reflect.get(value, 'type') === 'resource' && key === 'resource') {
            childContext = 'resource';
          }
          copy[key] = walk(item, target, depth + 1, childContext);
        }
      }
      return copy;
    };
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Date) {
        return value;
      }
      const found = new Set<string>();
      const copy = copyFields(found);
      for (const kind of found) {
        kinds.add(kind);
      }
      return found.size > 0 ? copy : value;
    }
    return copyFields(kinds);
  }

  return { secretNames, redact, walk };
};

export default Plugin.define({
  id: 'scrub-secrets',
  async setup(context) {
    const { secretNames, redact, walk } = createScrubber();
    // An undefined value removes the variable from the command's environment.
    await context.shell.hook('create.before', (event) => {
      for (const name of secretNames) {
        event.env[name] = undefined;
      }
    });
    await context.tool.hook('execute.after', (event) => {
      if (event.status === 'completed') {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- walk keeps the result's structure.
        event.result = walk(event.result, new Set(), 0, 'result') as typeof event.result;
        return;
      }
      const kinds = new Set<string>();
      const message = redact(event.error.message, kinds);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- walk keeps the metadata's structure.
      const metadata = walk(event.error.metadata, kinds, 0, 'ordinary') as typeof event.error.metadata;
      // The cause is the original thrown value. A rebuilt error keeps only its redacted message.
      const cause: unknown = event.error.error;
      const causeText =
        cause instanceof Error ? redact(cause.message, kinds) : typeof cause === 'string' ? redact(cause, kinds) : '';
      if (kinds.size > 0) {
        event.error = new ToolError({
          message,
          metadata,
          ...(cause === undefined ? {} : { error: new Error(causeText) }),
        });
      }
    });
  },
});
