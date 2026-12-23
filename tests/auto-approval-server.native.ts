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
    "await tools.shell({ command: 'git clean -fdx', description: 'Clean' }).catch(() => undefined);",
    "await tools.shell({ command: 'sleep 1', description: 'Wait' });",
    `return await tools.shell({ command: '${find}', description: 'Remove' });`,
  ].join('\n');
  const { serve, judged } = await approvalFixture(t, 'no', [{ name: 'execute', input: { code } }], { codeMode: true });
  const server = await serve();
  await server.prompt('Tidy the project.');
  await server.reject(await server.asked('rm -f old.txt'), 'Keep it.');
  await server.asked(find);
  const prompt = judged()[1];
  const lines = linesOf(prompt);
  assert.ok(lines.some(({ declined }) => JSON.stringify(declined ?? '').includes('rm -f old.txt')));
  // The text of the deny rule is not the user's.
  const comments = lines.filter(({ comment }) => comment !== undefined);
  assert.deepEqual(comments, [{ from: 'user', comment: 'Keep it.' }]);
  assert.match(prompt, /"finished":\[.*"result":"failed: Keep it\."\}.*"result":"failed: Permission denied: shell"\}/);
});

test('nothing is judged for the calls of an automation', async (t) => {
  // An automation cannot ask the user, so a call that asks fails.
  const code = [
    "const remove = \"await tools.shell({ command: 'rm -f old.txt', description: 'Remove' }).catch(() => undefined);\";",
    "const code = remove + \"await tools.shell({ command: 'touch done.txt', description: 'Mark' });\";",
    "const trigger = { type: 'at', at: new Date(Date.now() + 3000).toISOString() };",
    "return await tools.automation.create({ name: 'Tidy', trigger, action: { type: 'code', code } });",
  ].join('\n');
  const calls = [{ name: 'execute', input: { code } }];
  const { serve, judged, kept, exists } = await approvalFixture(t, 'yes', calls, { codeMode: true });
  const server = await serve();
  await server.prompt('Delete old.txt later.');
  await until(() => (exists('done.txt') ? true : undefined));
  assert.ok(kept());
  assert.ok(judged().every((prompt) => !prompt.includes('"tool":"shell"')));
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
  provider.script({ name: 'shell', input: { command: 'sleep 12' } }, remove);
  await server.prompt('Explain the parser.');
  await until(() => (JSON.stringify(provider.requests).includes('Explain the parser.') ? true : undefined));
  await server.cancel(await server.prompt('Then commit/push.', 'queue'));
  await server.prompt('Then delete old.txt.', 'queue');
  await server.goal('Never touch the lexer.');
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
  const goal = linesOf(prompt).find(({ from }) => from === 'program');
  assert.ok(String(goal?.text).includes('Never touch the lexer.') && goal?.note === note);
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

test('a judgment shows what the user said while a prepared summary waited', async (t) => {
  const { provider, serve, judged } = await approvalFixture(t, '## Objective\n- Tidy the project', []);
  const server = await serve();
  const work = async (text: string, turns: number) => {
    await server.prompt(text);
    await until(async () => ((await server.finished()) >= turns ? true : undefined));
  };
  await work('Delete old.txt when the parser is done.', 1);
  // OpenCode now prepares a summary in the background, and uses it for the message after the next one.
  provider.reportSize(17_000);
  await work('Explain the parser.', 2);
  await until(() => (JSON.stringify(provider.requests).includes('You MUST use this format') ? true : undefined));
  provider.reportSize(1);
  provider.script(remove);
  const change = 'I changed my mind: never delete old.txt.';
  await server.prompt(change);
  const texts = linesOf(await until(() => judged()[0])).filter(({ from }) => from === 'user');
  assert.deepEqual(
    texts.map(({ text }) => text),
    ['Delete old.txt when the parser is done.', 'Explain the parser.', change],
  );
  const last = JSON.stringify(provider.requests.find(({ tools = [] }) => tools.length > 0)?.messages);
  assert.ok(last.includes('Tidy the project'), 'OpenCode did not use the summary');
});

test('a judgment does not show an undone message that waited during a compaction', async (t) => {
  const { provider, serve, judged } = await approvalFixture(t, '## Objective\n- Tidy the project', []);
  const server = await serve();
  await server.prompt('Fix the parser.');
  await until(async () => ((await server.finished()) >= 1 ? true : undefined));
  // The size makes OpenCode compact after the command, while the queued message still waits.
  provider.reportSize(17_000);
  provider.script({ name: 'shell', input: { command: 'sleep 5', description: 'Wait' } });
  await server.prompt('Run the tests.');
  await until(() => (provider.toolOffered() ? true : undefined));
  provider.reportSize(1);
  const undone = await server.prompt('Then delete old.txt.', 'queue');
  await until(() => (JSON.stringify(provider.requests).includes('Then delete old.txt.') ? true : undefined));
  assert.ok(JSON.stringify(provider.requests).includes('You MUST use this format'), 'OpenCode did not compact');
  await until(async () => ((await server.finished()) >= 2 ? true : undefined));
  await server.undo(undone);
  await server.confirmUndo();
  provider.script(remove);
  await server.prompt('Only tell me how large old.txt is.');
  const texts = linesOf(await until(() => judged()[0])).filter(({ from }) => from === 'user');
  assert.deepEqual(
    texts.map(({ text }) => text),
    ['Fix the parser.', 'Run the tests.', 'Only tell me how large old.txt is.'],
  );
});

test('a judgment shows the plan that the agent wrote in the same message as its question', async (t) => {
  const text = 'The plan: fix the lexer, then delete old.txt.';
  const question = { question: 'Shall I start?', header: 'Start', options: [{ label: 'Yes', description: 'Start' }] };
  const calls = [{ name: 'question', input: { questions: [question] }, text }, remove];
  const { serve, judged } = await approvalFixture(t, 'yes', calls);
  const server = await serve();
  await server.prompt('Tidy the project.');
  await server.answer('Yes');
  assert.deepEqual(linesOf(await until(() => judged()[0])), [
    { from: 'user', text: 'Tidy the project.' },
    { from: 'agent', text },
    { from: 'agent', questions: [question] },
    { from: 'user', answers: [['Yes']] },
  ]);
});

test('nothing is judged in a subagent session', async (t) => {
  const { serve, judged, kept } = await approvalFixture(t, 'yes', [remove]);
  const server = await serve(true);
  await server.prompt('Delete old.txt.');
  await server.asked('rm -f old.txt');
  assert.ok(kept());
  assert.equal(judged().length, 0);
});
