import type { Plugin } from '@opencode/plugin/tui';
import type * as OpenTui from '@opentui/core';

type Context = Plugin.Context;
type DialogElement = ReturnType<Parameters<Context['ui']['dialog']['show']>[0]>;
type ValueViewer = (title: string, message: string) => Promise<void>;

/** Shows a long value in a scrollable dialog. The promise settles when the dialog closes. */
function createValueViewer(context: Context, runtime: typeof OpenTui): ValueViewer {
  const { BoxRenderable, TextRenderable, ScrollBoxRenderable } = runtime;
  return (title, message) =>
    new Promise<void>((resolve) => {
      const { renderer, theme } = context;
      const height = () => Math.max(1, renderer.height - Math.floor(renderer.height / 4) - 9);
      let scroll: OpenTui.ScrollBoxRenderable | undefined;
      const fit = () => {
        if (scroll !== undefined && !scroll.isDestroyed) {
          scroll.height = height();
        }
      };
      const render = () => {
        const view = new BoxRenderable(renderer, { flexDirection: 'column', paddingX: 2, paddingBottom: 1, gap: 1 });
        view.add(new TextRenderable(renderer, { content: title, fg: theme.text.base, selectable: false }));
        const box = new ScrollBoxRenderable(renderer, { height: height(), flexShrink: 0 });
        box.add(new TextRenderable(renderer, { content: message, fg: theme.text.base, wrapMode: 'word' }));
        view.add(box);
        view.add(
          new TextRenderable(renderer, {
            content: '↑/↓ scroll · pgup/pgdn page · home/end · esc back',
            fg: theme.text.muted,
            selectable: false,
          }),
        );
        scroll = box;
        // The target limits these bindings to the focused scroll box. The global mode keeps them active in every input
        // mode that the host uses while a dialog is open.
        context.keymap.layer(() => ({
          mode: 'global',
          target: () => scroll,
          commands: [
            { bind: 'pageup', run: () => scroll?.scrollBy(-1 / 2, 'viewport') },
            { bind: 'pagedown', run: () => scroll?.scrollBy(1 / 2, 'viewport') },
            { bind: 'home', run: () => scroll?.scrollBy(-1, 'content') },
            { bind: 'end', run: () => scroll?.scrollBy(1, 'content') },
          ],
        }));
        setTimeout(() => {
          if (scroll !== undefined && !scroll.isDestroyed) {
            scroll.focus();
          }
        }, 1);
        // OpenTUI's reconciler accepts Renderable instances as JSX children.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The JSX type does not name Renderable instances.
        return view as unknown as DialogElement;
      };
      renderer.on('resize', fit);
      context.ui.dialog.show(render, () => {
        renderer.off('resize', fit);
        resolve();
      });
      context.ui.dialog.set({ size: 'large' });
    });
}

export async function valueViewer(context: Context) {
  return createValueViewer(context, await import('@opentui/core'));
}
