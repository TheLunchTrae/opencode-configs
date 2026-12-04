import { Plugin } from '@opencode/plugin';
import { isBlockedPath } from '../extensions/security/secret-paths.ts';

const PATH_TOOL_ARG_KEYS = ['filePath', 'file_path', 'path'] as const;

// Shell control operators end a word, so `cat .env|head` and `$(cat .env)` expose the path as its own token.
const COMMAND_SEPARATORS = /[\s;|&<>`]+/;
// Quotes are removed rather than trimmed because the shell joins quoted parts, as in HEAD:".env".
const QUOTES = /["']/g;
const SUBSTITUTION_EDGES = /^[$({]+|[)}]+$/g;

// A path can follow `:` or `=` inside a word, as in `git show HEAD:.env`, `git cat-file -p :0:.env`, or
// `--file=.env`. Ref names cannot contain `:`, so the text after a separator is checked as a path. Only the first few
// separators and the last one are used: secret patterns match the end of a path, and checking every suffix of a long
// word, such as minified JSON, would take quadratic time.
const MAX_LEADING_SUFFIXES = 4;
const pathCandidates = (token: string): string[] => {
  const candidates = [token];
  let last = -1;
  for (let index = 0; index < token.length; index++) {
    if (token[index] === ':' || token[index] === '=') {
      if (candidates.length <= MAX_LEADING_SUFFIXES) {
        candidates.push(token.slice(index + 1));
      }
      last = index;
    }
  }
  if (last >= 0 && candidates.length > MAX_LEADING_SUFFIXES) {
    candidates.push(token.slice(last + 1));
  }
  return candidates;
};

const firstBlockedPathInCommand = (command: string): { path: string; pattern: string } | undefined => {
  for (const raw of command.split(COMMAND_SEPARATORS)) {
    const cleaned = raw.replace(QUOTES, '').replace(SUBSTITUTION_EDGES, '');
    for (const candidate of pathCandidates(cleaned)) {
      const hit = isBlockedPath(candidate);
      if (hit !== undefined) {
        return { path: cleaned, pattern: hit };
      }
    }
  }
  return undefined;
};

// The thrown error stops the tool call and gives the model the reason. V2 server plugins have no toast surface.
const reject = (reason: string): never => {
  throw new Error(`blocked by block-secrets plugin: ${reason}. Sensitive-file access is denied by policy.`);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const checkToolCall = (tool: string, input: unknown): void => {
  const toolName = tool.toLowerCase();
  const args = isRecord(input) ? input : {};

  if (toolName === 'shell') {
    const command = typeof args.command === 'string' ? args.command : '';
    const hit = firstBlockedPathInCommand(command);
    if (hit !== undefined) {
      reject(`shell command references ${hit.path} (pattern ${hit.pattern})`);
    }
    return;
  }

  if (toolName === 'glob' && typeof args.pattern === 'string') {
    const hit = isBlockedPath(args.pattern);
    if (hit !== undefined) {
      reject(`glob attempted to access ${args.pattern} (pattern ${hit})`);
    }
  }

  for (const key of PATH_TOOL_ARG_KEYS) {
    const value = args[key];
    if (typeof value !== 'string') {
      continue;
    }
    const hit = isBlockedPath(value);
    if (hit !== undefined) {
      reject(`${toolName.length === 0 ? 'tool' : toolName} attempted to access ${value} (pattern ${hit})`);
    }
  }
};

// Full Code Mode scripts read and write files with `Bun.file` and `Bun.write`. These calls do not run tool hooks, but
// OpenCode checks them with the `read` and `edit` permissions. The plugin denies secret paths at that check as well.
const GUARDED_PERMISSIONS = new Set(['read', 'edit']);

export default Plugin.define({
  id: 'block-secrets',
  async setup(context) {
    await context.tool.hook('execute.before', (event) => {
      checkToolCall(event.tool, event.input);
    });
    await context.permission.hook('evaluate', (event) => {
      if (!GUARDED_PERMISSIONS.has(event.action)) {
        return;
      }
      for (const resource of event.resources) {
        const hit = isBlockedPath(resource);
        if (hit !== undefined) {
          event.effect = 'deny';
          event.message = `blocked by block-secrets plugin: ${event.action} attempted to access ${resource} (pattern ${hit}). Sensitive-file access is denied by policy.`;
          return;
        }
      }
    });
  },
});
