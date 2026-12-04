import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dialogNavigation } from '../extensions/tui/navigation.ts';
import { fakeTui } from './tui-context.ts';

const titled = (title: string) => (dialog: { options: { title?: string } }) => dialog.options.title === title;

test('Escape in a child view returns to the parent with the last selection', async () => {
  const tui = fakeTui();
  const view = dialogNavigation(tui.context);
  const done = view.menu('Root', [
    { title: 'First', value: 'first' },
    { title: 'Child', value: 'child', run: () => view.menu('Child', [{ title: 'Leaf', value: 'leaf' }]) },
  ]);
  await tui.waitFor(titled('Root'));
  tui.answer('child');
  await tui.waitFor(titled('Child'));
  tui.answer();
  const root = await tui.waitFor(titled('Root'));
  assert.equal(root.options.current, 'child');
  assert.deepEqual(
    root.options.options?.map((option) => option.value),
    ['first', 'child'],
  );
  tui.answer();
  await done;
  assert.equal(tui.open, undefined);
});

test('items without an action reopen the same view, and item lists can be recomputed', async () => {
  const tui = fakeTui();
  const view = dialogNavigation(tui.context);
  let count = 0;
  const done = view.menu('Counter', () => [
    {
      title: `Count ${count}`,
      value: 'count',
      run: () => {
        count++;
      },
    },
    { title: 'Note', value: 'note' },
  ]);
  await tui.waitFor(titled('Counter'));
  tui.answer('count');
  const next = await tui.waitFor((dialog) => dialog.options.options?.[0]?.title === 'Count 1');
  assert.equal(next.options.current, 'count');
  tui.answer('note');
  await tui.waitFor((dialog) => dialog.options.current === 'note');
  tui.answer();
  await done;
});

test('a reset closes older views so they do not reopen after the new root view closes', async () => {
  const tui = fakeTui();
  const view = dialogNavigation(tui.context);
  const old = view.menu('Old root', [
    { title: 'Child', value: 'child', run: () => view.menu('Old child', [{ title: 'Leaf', value: 'leaf' }]) },
  ]);
  await tui.waitFor(titled('Old root'));
  tui.answer('child');
  await tui.waitFor(titled('Old child'));
  view.reset();
  const fresh = view.menu('New root', [{ title: 'Item', value: 'item' }]);
  await tui.waitFor(titled('New root'));
  await old;
  assert.equal(tui.open?.options.title, 'New root');
  tui.answer();
  await fresh;
  assert.equal(tui.open, undefined);
});

test('a failed action is reported and its menu opens again; without a handler the error closes the menu', async () => {
  const tui = fakeTui();
  const errors: unknown[] = [];
  const view = dialogNavigation(tui.context, (error) => errors.push(error));
  const failure = new Error('action failed');
  const items = [
    {
      title: 'Fail',
      value: 'fail',
      run: () => {
        throw failure;
      },
    },
  ];
  const done = view.menu('Reported', items);
  await tui.waitFor(titled('Reported'));
  tui.answer('fail');
  const again = await tui.waitFor((dialog) => dialog.options.title === 'Reported' && dialog.options.current === 'fail');
  assert.deepEqual(errors, [failure]);
  again.resolve(undefined);
  await done;

  const plain = dialogNavigation(tui.context);
  const rejected = plain.menu('Unhandled', items);
  await tui.waitFor(titled('Unhandled'));
  tui.answer('fail');
  await assert.rejects(rejected, /action failed/);
});

test('a menu started from an older token does not open, and dispose closes an open dialog', async () => {
  const tui = fakeTui();
  const view = dialogNavigation(tui.context);
  const stale = view.current();
  view.reset();
  await view.menu('Stale', [{ title: 'Item', value: 'item' }], undefined, stale);
  assert.equal(tui.shown.length, 0);

  const open = view.menu('Open', [{ title: 'Item', value: 'item' }]);
  await tui.waitFor(titled('Open'));
  view.dispose();
  await open;
  assert.equal(tui.open, undefined);
});

test('alert, confirm, and prompt return their answers, and dispose stops new views', async () => {
  const tui = fakeTui();
  const view = dialogNavigation(tui.context);
  const alert = view.alert('Notice', 'Text');
  (await tui.waitFor(titled('Notice'))).resolve(undefined);
  await alert;
  const confirmed = view.confirm('Continue?', 'Run it?');
  await tui.waitFor(titled('Continue?'));
  tui.answer(true);
  assert.equal(await confirmed, true);
  const prompted = view.prompt('Name', 'draft');
  await tui.waitFor(titled('Name'));
  tui.answer('final');
  assert.equal(await prompted, 'final');

  view.dispose();
  await view.menu('Closed', [{ title: 'Item', value: 'item' }]);
  await view.alert('Closed', 'Text');
  assert.equal(await view.prompt('Closed'), undefined);
  assert.equal(await view.confirm('Closed', 'Text'), false);
  assert.equal(tui.open, undefined);
  assert.equal(tui.shown.filter((dialog) => dialog.options.title === 'Closed').length, 0);
});
