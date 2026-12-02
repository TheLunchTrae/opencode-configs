import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Plugin } from '@opencode/plugin/tui';
import { valueViewer } from '../extensions/tui/value-view.ts';

interface Layer {
  target?: () => unknown;
  commands?: { bind?: string; run: () => void }[];
}

test(
  'parameter values scroll, resize and clean up with the native renderer',
  { skip: process.versions.bun === undefined ? 'Run with Bun to exercise the native renderer.' : false },
  async (t) => {
    const runtime = await import('@opentui/core');
    const { createTestRenderer } = await import('@opentui/core/testing');
    const rendered = await createTestRenderer({ width: 88, height: 30 });
    const { renderer } = rendered;
    t.after(() => renderer.destroy());
    const layers: Layer[] = [];
    let close: (() => void) | undefined;
    let view: InstanceType<typeof runtime.BoxRenderable> | undefined;
    const context = {
      renderer,
      theme: { text: { base: '#e5e7eb', muted: '#94a3b8' } },
      keymap: { layer: (factory: () => Layer) => layers.push(factory()) },
      ui: {
        dialog: {
          show: (render: () => unknown, onClose?: () => void) => {
            view = render() as InstanceType<typeof runtime.BoxRenderable>;
            renderer.root.add(view);
            close = () => {
              view?.destroyRecursively();
              onClose?.();
            };
          },
          set: () => {},
        },
      },
    } as unknown as Plugin.Context;
    const initialResizeListeners = renderer.listenerCount('resize');
    const message = JSON.stringify(
      { enabled: false, records: Array.from({ length: 80 }, (_, index) => `row-${index}`), last: 'END_OF_PARAMETER' },
      null,
      2,
    );
    const closed = (await valueViewer(context))('request.body.arbitrary', message);
    assert.ok(view instanceof runtime.BoxRenderable);
    await rendered.flush();
    assert.match(rendered.captureCharFrame(), /row-0/);
    assert.doesNotMatch(rendered.captureCharFrame(), /END_OF_PARAMETER/);
    assert.ok(layers[0]?.target?.() instanceof runtime.ScrollBoxRenderable);
    const end = layers[0].commands?.find((command) => command.bind === 'end');
    assert.ok(end !== undefined);
    end.run();
    await rendered.flush();
    assert.match(rendered.captureCharFrame(), /END_OF_PARAMETER/);
    rendered.resize(52, 18);
    await rendered.flush();
    end.run();
    await rendered.flush();
    assert.match(rendered.captureCharFrame(), /END_OF_PARAMETER/);
    assert.equal(renderer.listenerCount('resize'), initialResizeListeners + 1);
    close?.();
    await closed;
    assert.equal(renderer.listenerCount('resize'), initialResizeListeners);
  },
);
