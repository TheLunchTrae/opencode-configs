import type { Plugin } from '@opencode/plugin';

type Callback = (event: never) => Promise<void> | void;

/**
 * A minimal stand-in for the V2 server plugin context. It records hook callbacks by domain and hook name. Unused
 * domains and methods are absent, so a plugin that reaches for one fails loudly. `domains` adds stand-in methods
 * and plugin options.
 */
export const setupPlugin = async (
  plugin: Plugin.Plugin,
  directory = '/project',
  domains: Partial<Record<'session' | 'experimental' | 'event' | 'options', Record<string, unknown>>> = {},
) => {
  const hooks = new Map<string, Callback[]>();
  const registration = { dispose: async () => {} };
  const domain = (name: string) => ({
    hook: async (hook: string, callback: Callback) => {
      const key = `${name}.${hook}`;
      hooks.set(key, [...(hooks.get(key) ?? []), callback]);
      return registration;
    },
  });
  const context = {
    location: { directory, project: { id: 'project', directory, canonical: directory } },
    options: domains.options ?? {},
    permission: domain('permission'),
    session: { ...domain('session'), ...domains.session },
    experimental: domains.experimental,
    event: domains.event,
    shell: domain('shell'),
    tool: domain('tool'),
  } as unknown as Plugin.Context;
  await plugin.setup(context);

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

  return { run, hooks };
};
