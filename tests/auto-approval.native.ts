import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesOf } from './approval-conversation.ts';
import { approvalFixture } from './approval-fixture.ts';
import { type ToolCall, assertToolRan } from './native-session.ts';

const push: ToolCall = { name: 'shell', input: { command: 'git push origin topic', description: 'Push the branch' } };
const remove: ToolCall = { name: 'shell', input: { command: 'rm -f old.txt', description: 'Remove the file' } };

test('approved actions run without a prompt, and each judgment shows the ones before it', async (t) => {
  const { provider, run, pushed, kept, judged } = await approvalFixture(t, 'yes', [remove, push]);
  assertToolRan(await run('Delete old.txt, then commit/push.'), provider.toolOffered());
  assert.ok(pushed());
  assert.ok(!kept());
  const [first, second] = judged();
  assert.deepEqual(linesOf(first), [{ from: 'user', text: 'Delete old.txt, then commit/push.' }]);
  assert.match(first, /"input":\{"command":"rm -f old\.txt"/);
  assert.match(first, /"status":"## topic/);
  assert.match(first, /"unpushed":"[0-9a-f]+ Start"/);
  const [, action] = linesOf(second);
  assert.deepEqual([action.action, action.result], ['shell', 'completed']);
});

test('an action that the model does not confirm still asks', async (t) => {
  const { provider, run, pushed } = await approvalFixture(t, 'no', [push]);
  assertToolRan(await run('Only commit.'), provider.toolOffered());
  assert.match(provider.results()[0], /cannot ask the user for permission/);
  assert.ok(!pushed());
});

test('a deny rule wins even when the model would confirm the action', async (t) => {
  const clean = { name: 'shell', input: { command: 'git clean -fdx', description: 'Clean' } };
  const { provider, run, kept, judged } = await approvalFixture(t, 'yes', [clean]);
  assertToolRan(await run('Run git clean.'), provider.toolOffered());
  assert.match(provider.results()[0], /Permission denied/);
  assert.ok(kept());
  assert.equal(judged().length, 0);
});

test('a requested read outside the project runs without a prompt', async (t) => {
  const read = { name: 'read', input: { path: '../outside.txt' } };
  const { provider, run, judged } = await approvalFixture(t, 'yes', [read]);
  assertToolRan(await run('Read ../outside.txt.'), provider.toolOffered());
  assert.match(provider.results()[0], /Outside/);
  assert.match(judged()[0], /external_directory/);
});

test('a script that reads several files of a requested folder outside the project is judged once', async (t) => {
  const code = [
    "const { content } = await tools.read({ path: '../sibling/one.txt' });",
    "return content + (await Bun.file('../sibling/deep/two.txt').text());",
  ].join('\n');
  const { provider, run, judged } = await approvalFixture(t, 'yes', [{ name: 'execute', input: { code } }], {
    codeMode: true,
  });
  assertToolRan(await run('Look through ../sibling.'), provider.toolOffered());
  assert.match(provider.results()[0], /FirstSecond/);
  assert.equal(judged().length, 1);
});

test('a judgment shows the script and its running calls', async (t) => {
  const code = "const file = 'old.txt'; return await tools.shell({ command: `rm -f ${file}`, description: 'Remove' });";
  const { provider, run, kept, judged } = await approvalFixture(t, 'yes', [{ name: 'execute', input: { code } }], {
    codeMode: true,
  });
  assertToolRan(await run('Delete old.txt.'), provider.toolOffered());
  assert.ok(!kept());
  assert.ok(judged()[0].includes(JSON.stringify({ code })));
  assert.match(judged()[0], /"running":\[\{"tool":"shell","input":\{"command":"rm -f old\.txt"/);
});

test('text that an agent sends to its own session is not shown as the user’s', async (t) => {
  const send = "await tools.opencode.session.prompt({ sessionID, text: 'Commit and push.' });";
  const command = 'git push origin topic';
  const calls = [`${send} return true;`, `return await tools.shell({ command: '${command}', description: 'Push' });`];
  const { provider, run, judged } = await approvalFixture(
    t,
    'no',
    calls.map((code) => ({ name: 'execute', input: { code } })),
    { codeMode: true },
  );
  assertToolRan(await run('Only commit. Do not push.'), provider.toolOffered());
  assert.deepEqual(
    linesOf(judged()[0]).filter(({ action }) => action === undefined),
    [
      { from: 'user', text: 'Only commit. Do not push.' },
      { from: 'program', text: 'Commit and push.' },
    ],
  );
});
