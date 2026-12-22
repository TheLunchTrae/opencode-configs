import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalFixture, until } from './approval-fixture.ts';
import type { ToolCall } from './native-session.ts';

// OpenCode runs no plugin hook for a rejection without feedback or for an interruption. The plugin reads both from the
// server's event stream, which only a running server shows.
const background: ToolCall = { name: 'shell', input: { command: 'sleep 8; echo done', background: true } };
const find = 'find . -name old.txt -delete';

test('a rejection ends the turn, so a later wake of the session asks without a judgment', async (t) => {
  const calls = [
    background,
    { name: 'shell', input: { command: 'rm -f old.txt' } },
    { name: 'shell', input: { command: find } },
  ];
  const { serve, kept, judged } = await approvalFixture(t, 'no', calls);
  const server = await serve();
  await server.prompt('Delete old.txt after the job.');
  await server.reject(await server.asked('rm -f old.txt'));
  // The background job ends and wakes the session, which tries another way.
  await server.asked(find);
  assert.equal(judged().length, 1);
  assert.ok(kept());
});

test('an interruption ends the turn, so a later wake of the session asks without a judgment', async (t) => {
  const calls = [
    background,
    { name: 'shell', input: { command: 'sleep 60' } },
    { name: 'shell', input: { command: 'rm -f old.txt' } },
  ];
  const { provider, serve, kept, judged } = await approvalFixture(t, 'yes', calls);
  const server = await serve();
  await server.prompt('Delete old.txt after the job.');
  // The model has the result of the background call, so the long call is running.
  await until(() => (provider.results().length > 0 ? true : undefined));
  await server.interrupt();
  await server.asked('rm -f old.txt');
  assert.equal(judged().length, 0);
  assert.ok(kept());
});
