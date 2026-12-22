import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { type ToolCall, nativeFixture, repositoryPolicy, startMockProvider } from './native-session.ts';

/** A project whose `origin` is a local bare repository, under the repository's own permission rules. */
export const approvalFixture = async (
  t: TestContext,
  answer: string,
  calls: readonly ToolCall[],
  { codeMode = false }: { readonly codeMode?: boolean } = {},
) => {
  const provider = await startMockProvider(...calls);
  t.after(() => provider.close());
  provider.answerWith(answer);
  const policy = await repositoryPolicy();
  const fixture = await nativeFixture(['auto-approval'], provider.baseURL, {
    ...policy,
    plugins: [{ package: './plugins/auto-approval', options: { model: 'mock/fixture' } }],
    // The last rule denies `execute`, which Code Mode needs.
    ...(codeMode ? { permissions: policy.permissions.slice(0, -1), experimental: { full_codemode: true } } : {}),
  });
  t.after(() => fixture.dispose());
  const remote = join(fixture.root, 'remote.git');
  const other = join(fixture.root, 'other');
  const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, env: fixture.env, encoding: 'utf8' });
  for (const [cwd, ...args] of [
    [fixture.root, 'init', '--bare', remote],
    [fixture.root, 'config', '--global', 'user.name', 'Fixture'],
    [fixture.root, 'config', '--global', 'user.email', 'fixture@example.com'],
    ...[fixture.project, other].flatMap((directory) => [
      [fixture.root, 'init', '-b', 'topic', directory],
      [directory, 'remote', 'add', 'origin', remote],
      [directory, 'commit', '--allow-empty', '-m', 'Start'],
    ]),
  ]) {
    const result = git(cwd, ...args);
    assert.equal(result.status, 0, result.stderr);
  }
  const old = join(fixture.project, 'old.txt');
  await writeFile(old, 'Old');
  await writeFile(join(fixture.root, 'outside.txt'), 'Outside');
  return {
    provider,
    /** True while the project file that the scripted calls remove is still there. */
    kept: () => existsSync(old),
    /** The requests that asked the model to judge an action other than a push. */
    judged: () =>
      provider.requests
        .map((request) => JSON.stringify(request.messages))
        .filter((messages) => messages.includes("needs the user's approval")),
    // Without `--auto`, a run rejects every request that still asks.
    run: (prompt: string) => fixture.run(prompt, { OTHER: other }, [], { auto: false }),
    pushed: () => git(fixture.root, '--git-dir', remote, 'rev-parse', '--verify', 'topic').status === 0,
  };
};
