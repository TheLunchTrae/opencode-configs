import type { Plugin } from '@opencode/plugin';
import { setTimeout as sleep } from 'node:timers/promises';
import plugin from '../plugins/auto-approval/index.ts';
import { setupPlugin } from './plugin-context.ts';

type Message = Awaited<ReturnType<Plugin.Context['session']['context']>>[number];

interface GenerateInput {
  readonly model: { readonly providerID: string; readonly id: string; readonly variant?: string };
  readonly prompt: string;
}

export interface Request {
  readonly tool?: string;
  readonly input?: unknown;
  /** The kind of permission. Defaults to the tool. */
  readonly permission?: string;
  /** Defaults to the command of a shell call. */
  readonly resources?: string[];
  readonly effect?: string;
  readonly sessionID?: string;
}

interface Options {
  /** What the judging model answers. */
  readonly answer?: string | (() => Promise<{ text: string }>);
  /** What OpenCode says about a session. */
  readonly describeSession?: (sessionID: string) => Record<string, unknown>;
  /** Runs while the plugin waits for the stored conversation, which then misses what this adds. */
  readonly onRead?: () => Promise<unknown>;
  readonly options?: Record<string, unknown>;
  readonly directory?: string;
}

/** How a tool call ended. */
interface State {
  readonly status?: 'completed' | 'error';
  readonly metadata?: Record<string, unknown>;
  readonly error?: { readonly type: string; readonly message: string };
  readonly cause?: string;
}

/** The lines of the conversation in a request to the judging model. */
export const linesOf = (prompt: string): Record<string, unknown>[] =>
  prompt
    .slice(0, prompt.indexOf('THE ACTION TO JUDGE'))
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Runs the auto-approval plugin on stored conversations that a test writes, one for each session ID. */
export const startConversation = async ({
  answer = 'yes',
  describeSession = () => ({}),
  onRead = () => Promise.resolve(),
  options = {},
  directory = '/project',
}: Options = {}) => {
  const requests: GenerateInput[] = [];
  const stored = new Map<string, Message[]>();
  const messagesOf = (sessionID: string): Message[] => {
    const messages = stored.get(sessionID) ?? [];
    stored.set(sessionID, messages);
    return messages;
  };
  // Server events reach the plugin through a stream, so `emit` gives the plugin time to read each one.
  const stream = {
    types: [] as readonly string[],
    send: (_event: unknown): void => undefined,
    fail: (_error: Error): void => undefined,
  };
  const subscribe = async function* ({ types }: { types: readonly string[] }) {
    for (;;) {
      yield await new Promise((resolve, reject) => {
        stream.types = types;
        stream.send = resolve;
        stream.fail = reject;
      });
    }
  };
  const { run } = await setupPlugin(plugin, directory, {
    event: { subscribe },
    options: { model: 'provider/vendor/small', ...options },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        location: { directory },
        ...describeSession(sessionID),
      }),
      context: async ({ sessionID }: { sessionID: string }) => {
        const messages = structuredClone(messagesOf(sessionID));
        await onRead();
        return messages;
      },
    },
    experimental: {
      generate: {
        text: async (input: GenerateInput) => {
          requests.push(input);
          return typeof answer === 'string' ? { text: answer } : answer();
        },
      },
    },
  });

  let last = 0;
  /** The time, which grows with each call. It waits for that, because the plugin compares it with the real time. */
  const now = (): number => {
    const previous = last;
    while (last <= previous) {
      last = Date.now();
    }
    return last;
  };
  let count = 0;
  const unique = (prefix: string) => `${prefix}_${String(count++).padStart(4, '0')}`;
  const store = (message: Record<string, unknown>, sessionID = 'session') => {
    const id = unique('msg');
    messagesOf(sessionID).push({ id, time: { created: now() }, ...message } as unknown as Message);
    return id;
  };
  const emit = async (type: string, data: Record<string, unknown> = {}, created = now()) => {
    if (stream.types.includes(type)) {
      stream.send({ type, created, data: { sessionID: 'session', ...data } });
      await sleep(3);
    }
  };

  /** Tells the plugin that a tool call ended. `cause` is the kind of an error. */
  const finish = async (call: Record<string, unknown>, { status, metadata, error, cause }: State = {}) => {
    now();
    const outcome =
      status === 'error' ? { error: { message: error?.message, error: { _tag: cause } } } : { result: { metadata } };
    await run('tool.execute.after', { ...call, status: status ?? 'completed', ...outcome });
  };

  /** Starts a tool call, which can raise several requests before it ends. */
  const begin = async (
    tool: string,
    input: unknown,
    { sessionID = 'session', messageID: sameMessage }: { sessionID?: string; messageID?: string } = {},
  ) => {
    const id = unique('call');
    const part: Record<string, unknown> = {
      type: 'tool',
      id,
      name: tool,
      state: { status: 'running', input, metadata: {} },
      time: { created: now() },
    };
    const messageID = sameMessage ?? store({ type: 'assistant', content: [part] }, sessionID);
    const call = { tool, input, sessionID, messageID, id, codemode: false };
    await run('tool.execute.before', call);
    return {
      messageID,
      /** Raises a permission request, and returns its effect. */
      ask: async (action: string, resources: string[], effect = 'ask') => {
        const event = { sessionID, action, resources, effect, source: { type: 'tool', messageID, id } };
        return (await run('permission.evaluate', event)).effect;
      },
      /** Starts a call from a Code Mode script, and returns a function that ends it. */
      script: async (inner: string, innerInput: unknown) => {
        const child = { tool: inner, input: innerInput, sessionID, messageID, id: unique('inner'), codemode: true };
        now();
        await run('tool.execute.before', child);
        return (state?: State) => finish(child, state);
      },
      end: async ({ cause, ...state }: State = {}) => {
        await finish(call, { ...state, cause });
        part.state = { input, content: [], status: 'completed', metadata: {}, ...state };
      },
    };
  };

  return {
    requests,
    run,
    store,
    emit,
    begin,
    messagesOf,
    /** Replaces the stored messages with a summary. The `compaction` hook ran earlier, if at all. */
    compact: (summary: string, metadata?: Record<string, unknown>) => {
      messagesOf('session').length = 0;
      return store({ type: 'compaction', status: 'completed', summary, metadata });
    },
    /** Ends the event stream with an error. */
    breakStream: () => {
      stream.fail(new Error('stream lost'));
    },
    /** Sends a message of the user, which the agent receives at once unless `waits` or `refused` is set. */
    say: async (
      text: string,
      {
        sessionID = 'session',
        metadata,
        waits = false,
        refused = false,
      }: { sessionID?: string; metadata?: Record<string, unknown>; waits?: boolean; refused?: boolean } = {},
    ) => {
      const messageID = unique('msg');
      now();
      await run('session.prompt', { sessionID, messageID, prompt: { text }, metadata });
      if (refused) {
        return messageID;
      }
      const item = { type: 'user', payload: { text, metadata }, delivery: 'steer' };
      await emit('session.inbox.enqueued', { sessionID, inboxID: messageID, item });
      if (!waits) {
        messagesOf(sessionID).push({
          id: messageID,
          type: 'user',
          text,
          time: { created: now() },
          ...(metadata === undefined ? {} : { metadata }),
        } as unknown as Message);
        await emit('session.inbox.delivered', { sessionID, inboxID: messageID });
      }
      return messageID;
    },
    /** Adds text that the agent wrote. */
    write: (text: string, sessionID?: string) =>
      store(
        { type: 'assistant', content: [{ type: 'text', text }], time: { created: now(), completed: now() } },
        sessionID,
      ),
    /** Adds a tool call that has ended and that needed no approval. */
    did: async (tool: string, input: unknown, state?: State) => (await begin(tool, input)).end(state),
    /** Runs a tool call that raises one request, and returns the effect of that request. */
    act: async ({ tool = 'shell', input, permission = tool, sessionID, effect, ...rest }: Request) => {
      const command = (input as { command?: string } | undefined)?.command;
      const call = await begin(tool, input, { sessionID });
      const result = await call.ask(permission, rest.resources ?? (command === undefined ? [] : [command]), effect);
      await call.end();
      return result;
    },
  };
};
