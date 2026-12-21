import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type ToolCall, assertToolRan, nativeFixture, repositoryPolicy, startMockProvider } from './native-session.ts';

const push: ToolCall = { name: 'shell', input: { command: 'git push origin topic', description: 'Push the branch' } };

/** A project whose `origin` is a local bare repository, under the repository's own permission rules. */
const pushFixture = async (t: TestContext, answer: string, ...calls: readonly ToolCall[]) => {
  const provider = await startMockProvider(...calls);
  t.after(() => provider.close());
  provider.answerWith(answer);
  const policy = await repositoryPolicy();
  const fixture = await nativeFixture(['push-approval.ts'], provider.baseURL, {
    ...policy,
    agents: {
      ...policy.agents,
      build: { permissions: [{ action: 'subagent', resource: 'general', effect: 'allow' }] },
    },
  });
  t.after(() => fixture.dispose());
  const remote = join(fixture.root, 'remote.git');
  const git = (...args: string[]) =>
    spawnSync('git', args, { cwd: fixture.project, env: fixture.env, encoding: 'utf8' });
  for (const args of [
    ['init', '--bare', remote],
    ['init', '-b', 'topic'],
    ['remote', 'add', 'origin', remote],
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Start'],
  ]) {
    const result = git(...args);
    assert.equal(result.status, 0, result.stderr);
  }
  return {
    provider,
    // Without `--auto`, a run rejects every request that still asks.
    run: (prompt: string) => fixture.run(prompt, { OPENCODE_PUSH_APPROVAL: 'mock/fixture' }, [], { auto: false }),
    pushed: () => git('--git-dir', remote, 'rev-parse', '--verify', 'topic').status === 0,
  };
};

test('a requested push runs without a prompt, and a second push asks', async (t) => {
  const { provider, run, pushed } = await pushFixture(t, 'yes', push, push);
  assertToolRan(await run('commit/push'), provider.toolOffered());
  const [first, second] = provider.results();
  assert.doesNotMatch(first, /permission/);
  assert.match(second, /cannot ask the user for permission/);
  assert.ok(pushed());
});

test('a push that the model does not confirm still asks', async (t) => {
  const { provider, run, pushed } = await pushFixture(t, 'no', push);
  assertToolRan(await run('Only commit.'), provider.toolOffered());
  assert.match(provider.results()[0], /cannot ask the user for permission/);
  assert.ok(!pushed());
});

test('a forced push asks even when the model would confirm it', async (t) => {
  const forced = { name: 'shell', input: { command: 'git push --force origin topic', description: 'Force push' } };
  const { provider, run, pushed } = await pushFixture(t, 'yes', forced);
  assertToolRan(await run('commit/push'), provider.toolOffered());
  assert.match(provider.results()[0], /cannot ask the user for permission/);
  assert.ok(!pushed());
});
