import type { Plugin } from '@opencode/plugin';

type Callback = (event: never) => Promise<void> | void;

export interface FakeTool {
  readonly name: string;
  readonly execute: (
    input: unknown,
    context: { readonly sessionID: string },
  ) => Promise<{ readonly content?: unknown }>;
}

/**
 * A minimal stand-in for the V2 server plugin context. It records hook callbacks by domain and hook name, and tools
 * added through `tool.transform`. Unused domains are absent, so a plugin that reaches for one fails loudly.
 */
export const setupPlugin = async (plugin: Plugin.Plugin, directory = '/project') => {
  const hooks = new Map<string, Callback[]>();
  const tools = new Map<string, FakeTool>();
  const registration = { dispose: async () => {} };
  const domain = (name: string) => ({
    hook: async (hook: string, callback: Callback) => {
      const key = `${name}.${hook}`;
      hooks.set(key, [...(hooks.get(key) ?? []), callback]);
      return registration;
    },
    transform: async (callback: (editor: { add: (tool: FakeTool) => void }) => void) => {
      callback({ add: (tool) => tools.set(tool.name, tool) });
      return registration;
    },
  });
  const context = {
    location: { directory, project: { id: 'project', directory, canonical: directory } },
    options: {},
    permission: domain('permission'),
    session: domain('session'),
    shell: domain('shell'),
    tool: domain('tool'),
  } as unknown as Plugin.Context;
  const cleanup = await plugin.setup(context);

  /** Runs every callback registered for `domain.hook` in order with one mutable event, as OpenCode does. */
  const run = async <Event>(key: string, event: Event): Promise<Event> => {
    const callbacks = hooks.get(key);
    if (callbacks === undefined) {
      throw new Error(`No ${key} hook registered`);
    }
    for (const callback of callbacks) {
      await (callback as (event: Event) => Promise<void> | void)(event);
    }
    return event;
  };

  const tool = (name: string): FakeTool => {
    const found = tools.get(name);
    if (found === undefined) {
      throw new Error(`No ${name} tool registered`);
    }
    return found;
  };

  return { run, tool, hooks, cleanup: async () => (typeof cleanup === 'function' ? cleanup() : undefined) };
};
