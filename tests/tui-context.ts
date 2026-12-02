import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Plugin } from '@opencode/plugin/tui';

type Context = Plugin.Context;

export interface OpenDialog {
  readonly kind: 'select' | 'alert' | 'confirm' | 'prompt' | 'show';
  readonly options: {
    readonly title?: string;
    readonly current?: string;
    readonly options?: readonly { readonly title: string; readonly value: string; readonly disabled?: boolean }[];
  };
  readonly resolve: (value: unknown) => void;
}

interface Command {
  readonly id?: string;
  readonly slash?: { readonly name: string };
  readonly run: (input?: string) => unknown;
}

export interface FakeTuiOptions {
  readonly client?: unknown;
  readonly route?: ReturnType<Context['ui']['router']['current']>;
  readonly directory?: string;
}

/**
 * A minimal V2 TUI context. Dialogs stay open until a test answers them. Like the host, showing a dialog settles the
 * open dialog with `undefined`.
 */
export function fakeTui(options: FakeTuiOptions = {}) {
  let open: OpenDialog | undefined;
  const shown: OpenDialog[] = [];
  const commands = new Map<string, Command>();
  const toasts: { title?: string; message: string; variant?: string }[] = [];
  const route = { current: options.route ?? { type: 'home' as const } };
  const settle = (value: unknown) => {
    const dialog = open;
    open = undefined;
    dialog?.resolve(value);
  };
  const display = (kind: OpenDialog['kind'], dialogOptions: OpenDialog['options']) =>
    new Promise<unknown>((resolve) => {
      settle(undefined);
      open = { kind, options: dialogOptions, resolve };
      shown.push(open);
    });
  const location = { directory: options.directory ?? '/project' };
  const context = {
    options: {},
    location,
    client: options.client ?? {},
    data: { location: { default: () => location } },
    keymap: {
      layer: (factory: () => { commands?: readonly Command[] }) => {
        for (const command of factory().commands ?? []) {
          assert.ok(command.id !== undefined);
          commands.set(command.id, command);
        }
      },
    },
    ui: {
      router: { current: () => route.current },
      toast: { show: (toast: { title?: string; message: string; variant?: string }) => toasts.push(toast) },
      dialog: {
        select: (dialogOptions: OpenDialog['options']) => display('select', dialogOptions),
        alert: async (dialogOptions: OpenDialog['options']) => {
          await display('alert', dialogOptions);
        },
        confirm: (dialogOptions: OpenDialog['options']) => display('confirm', dialogOptions),
        prompt: (dialogOptions: OpenDialog['options']) => display('prompt', dialogOptions),
        show: (_render: unknown, onClose?: () => void) => {
          display('show', {})
            .then(() => onClose?.())
            .catch((error: unknown) => assert.ifError(error));
        },
        set: () => {},
        clear: () => settle(undefined),
      },
    },
  } as unknown as Context;

  return {
    context,
    commands,
    toasts,
    shown,
    route,
    get open() {
      return open;
    },
    /** Answers the open dialog. `undefined` is Escape. */
    answer: (value?: unknown) => {
      assert.ok(open !== undefined, 'No dialog is open');
      settle(value);
    },
    run: (id: string) => {
      const command = commands.get(id);
      assert.ok(command !== undefined, `Command ${id} is not registered`);
      return command.run();
    },
    /** Waits until the open dialog matches the predicate. */
    waitFor: async (predicate: (dialog: OpenDialog) => boolean, message = 'The expected dialog did not open') => {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (open !== undefined && predicate(open)) {
          return open;
        }
        await delay(10);
      }
      assert.fail(`${message}. Open: ${JSON.stringify(open?.options.title)}`);
    },
  };
}

export type FakeTui = ReturnType<typeof fakeTui>;

/** Runs a plugin setup with the fake context and returns its cleanup function. */
export async function setupTui(plugin: Plugin.Definition, tui: FakeTui) {
  const cleanup = await plugin.setup(tui.context);
  return async () => {
    await cleanup?.();
  };
}
