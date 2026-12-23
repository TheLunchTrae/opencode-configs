import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesOf } from './approval-conversation.ts';
import { approvalFixture, until } from './approval-fixture.ts';
import type { ToolCall } from './native-session.ts';

// These tests need a running server, because a run cannot ask the user, interrupt, undo, or compact.
const background: ToolCall = { name: 'shell', input: { command: 'sleep 6; echo done', background: true } };
const remove: ToolCall = { name: 'shell', input: { command: 'rm -f old.txt' } };
const find = 'find . -name old.txt -delete';

test('a judgment shows what the user declined, also when a background job wakes the session', async (t) => {
  const calls = [background, remove, { name: 'shell', input: { command: find } }];
  const { serve, kept, judged } = await approvalFixture(t, 'no', calls);
  const server = await serve();
  await server.prompt('Delete old.txt after the job.');
  await server.reject(await server.asked('rm -f old.txt'));
  await server.asked(find);
  assert.ok(kept());
  const lines = linesOf(judged()[1]);
  assert.ok(lines.some(({ declined }) => JSON.stringify(declined ?? '').includes('rm -f old.txt')));
  assert.ok(lines.some(({ event }) => event === 'the work was interrupted'));
  assert.ok(lines.some(({ from, text }) => from === 'program' && String(text).includes('done')));
});

test('a judgment shows that the user declined a request of a script, while the script goes on', async (t) => {
  const code = [
    "await tools.shell({ command: 'rm -f old.txt', description: 'Remove' }).catch(() => undefined);",
    "await tools.shell({ command: 'sleep 1', description: 'Wait' });",
    `return await tools.shell({ command: '${find}', description: 'Remove' });`,
  ].join('\n');
  const { serve, judged } = await approvalFixture(t, 'no', [{ name: 'execute', input: { code } }], { codeMode: true });
  const server = await serve();
  await server.prompt('Tidy the project.');
  await server.reject(await server.asked('rm -f old.txt'), 'Keep it.');
  await server.asked(find);
  assert.ok(linesOf(judged()[1]).some(({ declined }) => JSON.stringify(declined ?? '').includes('rm -f old.txt')));
});

test('a judgment shows waiting messages, and none that the user undid or took back', async (t) => {
  const { provider, serve, judged } = await approvalFixture(t, 'yes', []);
  const server = await serve();
  // OpenCode refuses to undo while the session works.
  const undo = (messageID: string) =>
    until(() =>
      server.undo(messageID).then(
        () => true,
        () => undefined,
      ),
    );
  await undo(await server.prompt('Keep the old file.'));
  await server.restore();
  await undo(await server.prompt('commit/push when you are done'));
  provider.script({ name: 'shell', input: { command: 'sleep 8' } }, remove);
  await server.prompt('Explain the parser.');
  await until(() => (JSON.stringify(provider.requests).includes('Explain the parser.') ? true : undefined));
  await server.cancel(await server.prompt('Then commit/push.', 'queue'));
  await server.prompt('Then delete old.txt.', 'queue');
  const prompt = await until(() => judged()[0]);
  const note = 'the agent has not received this message yet';
  assert.deepEqual(
    linesOf(prompt).filter(({ from }) => from === 'user'),
    [
      { from: 'user', text: 'Keep the old file.' },
      { from: 'user', text: 'Explain the parser.' },
      { from: 'user', text: 'Then delete old.txt.', note },
    ],
  );
});

test('a judgment still shows the user’s messages after a compaction', async (t) => {
  const { provider, serve, judged } = await approvalFixture(t, '## Objective\n- Tidy the project', []);
  const server = await serve();
  await server.prompt('Never touch the lexer.');
  await until(() => (JSON.stringify(provider.requests).includes('Never touch the lexer.') ? true : undefined));
  await server.compact();
  await until(() => (JSON.stringify(provider.requests).includes('You MUST use this format') ? true : undefined));
  provider.script(remove);
  await server.prompt('Delete old.txt.');
  const texts = linesOf(await until(() => judged()[0])).filter(({ from }) => from === 'user');
  assert.deepEqual(
    texts.map(({ text }) => text),
    ['Never touch the lexer.', 'Delete old.txt.'],
  );
  const last = JSON.stringify(provider.requests.find(({ tools = [] }) => tools.length > 0)?.messages);
  assert.ok(!last.includes('"Never touch the lexer."'), 'OpenCode did not compact the conversation');
});

test('nothing is judged in a subagent session', async (t) => {
  const { serve, judged, kept } = await approvalFixture(t, 'yes', [remove]);
  const server = await serve(true);
  await server.prompt('Delete old.txt.');
  await server.asked('rm -f old.txt');
  assert.ok(kept());
  assert.equal(judged().length, 0);
});
