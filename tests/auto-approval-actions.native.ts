import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalFixture } from './approval-fixture.ts';
import { type ToolCall, assertToolRan } from './native-session.ts';

const remove: ToolCall = { name: 'shell', input: { command: 'rm -f old.txt', description: 'Remove the file' } };

test('a requested action that would ask runs without a prompt', async (t) => {
  const { provider, run, kept, judged } = await approvalFixture(t, 'yes', [remove]);
  assertToolRan(await run('Delete old.txt.'), provider.toolOffered());
  assert.ok(!kept());
  assert.equal(judged().length, 1);
  assert.match(judged()[0], /Delete old\.txt\./);
  assert.match(judged()[0], /rm -f old\.txt/);
});

test('an action that the model does not confirm still asks', async (t) => {
  const { provider, run, kept } = await approvalFixture(t, 'no', [remove]);
  assertToolRan(await run('Tidy the project.'), provider.toolOffered());
  assert.match(provider.results()[0], /cannot ask the user for permission/);
  assert.ok(kept());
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

test('a requested action from a Code Mode script runs without a prompt', async (t) => {
  const code = "return await tools.shell({ command: 'rm -f old.txt', description: 'Remove the file' });";
  const { provider, run, kept, judged } = await approvalFixture(t, 'yes', [{ name: 'execute', input: { code } }], {
    codeMode: true,
  });
  assertToolRan(await run('Delete old.txt.'), provider.toolOffered());
  assert.ok(!kept());
  assert.match(judged()[0], /rm -f old\.txt/);
});

test('a file request that a Code Mode script raises itself shows the model the script', async (t) => {
  const code = [
    "const wait = tools.shell({ command: 'sleep 2', description: 'Wait' });",
    "await Bun.write('../written.txt', 'Text');",
    'return await wait;',
  ].join('\n');
  const { provider, run, judged } = await approvalFixture(t, 'yes', [{ name: 'execute', input: { code } }], {
    codeMode: true,
  });
  assertToolRan(await run('Write ../written.txt.'), provider.toolOffered());
  assert.equal(judged().length, 1);
  assert.match(judged()[0], /Bun\.write/);
  assert.match(judged()[0], /external_directory/);
});
