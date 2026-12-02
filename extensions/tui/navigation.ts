import type { Plugin } from '@opencode/plugin/tui';

type Context = Plugin.Context;
type DialogSelectOptions = Parameters<Context['ui']['dialog']['select']>[0];
type DialogSelectOption = DialogSelectOptions['options'][number];

export interface MenuItem extends Omit<DialogSelectOption, 'value'> {
  readonly value: string;
  readonly run?: () => void | Promise<void>;
}

/**
 * Nested promise-based dialogs. Escape in a child view returns to the parent view.
 * A new root view, or the end of the plugin, closes every older view.
 */
export function dialogNavigation(context: Context) {
  let generation = 0;
  let disposed = false;

  const current = () => {
    const token = generation;
    return () => !disposed && token === generation;
  };
  const reset = () => {
    generation++;
  };
  const dispose = () => {
    disposed = true;
    reset();
  };

  const menu = async (
    title: string,
    items: readonly MenuItem[] | (() => readonly MenuItem[]),
    placeholder = 'Search…',
  ): Promise<void> => {
    const active = current();
    let selected: string | undefined;
    while (active()) {
      const list = typeof items === 'function' ? items() : items;
      const value = await context.ui.dialog.select<string>({
        title,
        placeholder,
        current: selected,
        options: list.map(({ run: _run, ...option }) => option),
      });
      if (value === undefined || !active()) {
        return;
      }
      selected = value;
      await list.find((item) => item.value === value)?.run?.();
    }
  };
  const alert = async (title: string, message: string) => {
    if (current()()) {
      await context.ui.dialog.alert({ title, message });
    }
  };
  const confirm = async (title: string, message: string, label?: { confirm?: string; cancel?: string }) =>
    current()() ? (await context.ui.dialog.confirm({ title, message, label })) === true : false;
  const prompt = async (title: string, value?: string) =>
    current()() ? await context.ui.dialog.prompt({ title, value }) : undefined;

  return { menu, alert, confirm, prompt, current, reset, dispose };
}

export type DialogNavigation = ReturnType<typeof dialogNavigation>;
