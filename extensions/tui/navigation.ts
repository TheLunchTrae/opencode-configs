import type { Plugin } from '@opencode/plugin/tui';

type Context = Plugin.Context;
type DialogSelectOptions = Parameters<Context['ui']['dialog']['select']>[0];
type DialogSelectOption = DialogSelectOptions['options'][number];
type SelectOption = Omit<DialogSelectOption, 'value'> & { readonly value: string };

export interface SelectOptions {
  readonly title: string;
  readonly placeholder?: string;
  readonly current?: string;
  readonly options: readonly SelectOption[];
}

export interface MenuItem extends SelectOption {
  readonly run?: () => void | Promise<void>;
}

/**
 * Nested promise-based dialogs. Escape in a child view returns to the parent view.
 * A new root view, or the end of the plugin, closes every older view.
 * When `onError` is set, a failed menu action is reported through it and the menu opens again. Otherwise the error
 * closes every view up to the caller.
 */
export function dialogNavigation(context: Context, onError?: (error: unknown) => void) {
  let generation = 0;
  let disposed = false;
  // Dialogs of this navigation that have not settled. The host settles an open dialog when it shows another one, so a
  // value above zero means that a dialog of this navigation is on screen.
  let pending = 0;

  const current = () => {
    const token = generation;
    return () => !disposed && token === generation;
  };
  const reset = () => {
    generation++;
  };
  const tracked = async <T>(show: () => Promise<T>): Promise<T> => {
    pending++;
    try {
      return await show();
    } finally {
      pending--;
    }
  };
  /** Closes every view. When the plugin ends, a dialog of this navigation must not stay on screen. */
  const dispose = () => {
    disposed = true;
    reset();
    if (pending > 0) {
      context.ui.dialog.clear();
    }
  };
  const select = (options: SelectOptions) => tracked(() => context.ui.dialog.select<string>(options));

  /**
   * Shows a menu until Escape. Pass `active` from `current()` when the caller awaited other work before the menu, so
   * that a newer root view started during that work closes this menu.
   */
  const menu = async (
    title: string,
    items: readonly MenuItem[] | (() => readonly MenuItem[]),
    placeholder = 'Search…',
    active = current(),
  ): Promise<void> => {
    let selected: string | undefined;
    while (active()) {
      const list = typeof items === 'function' ? items() : items;
      const value = await select({
        title,
        placeholder,
        current: selected,
        options: list.map(({ run: _run, ...option }) => option),
      });
      if (value === undefined || !active()) {
        return;
      }
      selected = value;
      try {
        await list.find((item) => item.value === value)?.run?.();
      } catch (error) {
        if (onError === undefined) {
          throw error;
        }
        // Report the error even when a newer view replaced this one. The action can fail after it started that view.
        onError(error);
      }
    }
  };
  const alert = async (title: string, message: string) => {
    if (current()()) {
      await tracked(() => context.ui.dialog.alert({ title, message }));
    }
  };
  const confirm = async (title: string, message: string, label?: { confirm?: string; cancel?: string }) =>
    current()() ? (await tracked(() => context.ui.dialog.confirm({ title, message, label }))) === true : false;
  const prompt = async (title: string, value?: string) =>
    current()() ? await tracked(() => context.ui.dialog.prompt({ title, value })) : undefined;

  return { menu, select, alert, confirm, prompt, current, reset, dispose, tracked };
}

export type DialogNavigation = ReturnType<typeof dialogNavigation>;
