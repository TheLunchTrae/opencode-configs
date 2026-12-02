import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import plugin from '../plugins/compaction-task-state.ts';
import { setupPlugin } from './plugin-context.ts';

describe('compaction-task-state plugin', () => {
  it('appends task-state guidance to compaction instructions without replacing them', async () => {
    const { run, hooks } = await setupPlugin(plugin);
    assert.deepEqual([...hooks.keys()], ['session.compaction']);
    const original = [{ type: 'text', text: 'native compaction instructions' }];
    const event = await run('session.compaction', { system: [...original], messages: [] });
    assert.deepEqual(event.system.slice(0, original.length), original);
    const added = event.system.slice(original.length);
    assert.equal(added.length, 1);
    assert.equal(added[0].type, 'text');
    assert.match(added[0].text, /Preserve task control state/);
  });
});
