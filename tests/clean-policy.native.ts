import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeFixture, repository, repositoryPolicy, startMockProvider } from './native-session.ts';

const cases: [string, boolean][] = [
  ['wc -l README.md', true],
  ['git log --oneline | sort | uniq -c', true],
  ['git commit -m "Clean up imports and restore parser behavior"', true],
  ['git commit -m "Add vsce publish step to release workflow"', true],
  ['git checkout -b topic', true],
  ['git switch main', true],
  ['git worktree add -b topic ../topic', true],
  ['git restore --staged README.md', true],
  ['rm -r dist', true],
  ['gh pr create --title "Add soft delete" --body "Adds soft delete support"', true],
  ['git fetch -p', true],
  ['rm -rf ~/AppData/Local/Temp/opencode/work', true],
  ['rm -rf /tmp/opencode-work', true],
  ['rm -rf "$TEMP/opencode/work"', true],
  ['rm -rf build', false],
  ['rm -fr build', false],
  ['echo done && rm -rf build', false],
  ['git reset --hard', false],
  ['git clean -fd', false],
  ['git filter-branch --all', false],
  ['git filter-repo --path secrets', false],
  ['git stash clear', false],
  ['git tag -d v1.0.0', false],
  ['gh pr merge 12 --squash', false],
  ['npm publish', false],
  ['pnpm publish', false],
  ['yarn npm publish', false],
  ['dotnet nuget push fixture.nupkg', false],
  ['npm unpublish fixture@1.0.0', false],
  ['bun publish', false],
  ['cargo publish', false],
  ['cargo yank --version 1.0.0', false],
  ['python3 -m twine upload dist/fixture.tar.gz', false],
  ['twine upload dist/fixture.tar.gz', false],
  ['npx @vscode/vsce publish', false],
  ['git reset origin/main --hard', false],
  ['kubectl delete pod fixture', false],
  ['rm -rf ~/AppData/Local/Temp/opencode/work src', false],
  ['rm -rf src ~/AppData/Local/Temp/opencode/work', false],
  ['rm -rf /tmp/../home', false],
  ['rm -rf /tmp/', false],
  ['rm -rf "$TEMP"', false],
];

test(
  'native shell policy permits everyday commands and rejects destructive commands',
  { timeout: 180_000 },
  async (t) => {
    if (process.platform !== 'linux') {
      t.skip('The inert /bin/false shell fixture requires Linux.');
      return;
    }
    const provider = await startMockProvider(
      ...cases.map(([command]) => ({ name: 'shell', input: { command, description: command } })),
    );
    t.after(() => provider.close());
    // The native scanner and permission evaluator run, but no command can execute.
    const fixture = await nativeFixture([], provider.baseURL, { ...(await repositoryPolicy()), shell: '/bin/false' });
    t.after(() => fixture.dispose());
    await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
    // `--auto` approves rules that ask, as a user would; it never overrides a deny.
    const result = await fixture.run('Run the fixture commands.', {}, ['--agent', 'build']);
    assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
    assert.ok(provider.toolOffered(), 'Not every scripted shell call reached OpenCode');
    const results = provider.results();
    assert.equal(results.length, cases.length, results.join('\n---\n'));
    for (const [index, [command, eligible]] of cases.entries()) {
      const denied = (results[index] ?? '').includes('permission.rejected');
      assert.equal(denied, !eligible, `${command}: ${results[index]}`);
    }
  },
);

const approvalCases: [string, boolean][] = [
  ['git switch main', true],
  ['git checkout main', true],
  ['git checkout -b topic', true],
  ['git worktree add -b topic ../topic', true],
  ['git commit -m "Clean up imports and restore parser behavior"', true],
  ['git stash', true],
  ['gh pr checkout 12', true],
  ['cd ~/AppData/Local/Temp && ls', true],
  ['find . -name "*.ts" -exec grep -l TODO {} +', true],
  ['rm -rf ~/AppData/Local/Temp/opencode/work', true],
  ['rm -f /tmp/opencode-script.js', true],
  ['rm -r "$TMP/opencode/work"', true],
  ['git push', false],
  ['git checkout -- README.md', false],
  ['git stash drop', false],
  ['git branch -D topic', false],
  ['git branch --delete topic', false],
  ['git push --mirror origin', false],
  ['find . -name "*.log" -exec rm {} +', false],
  ['rm -r dist', false],
  ['powershell -Command "Remove-Item -Recurse dist"', false],
  ['docker volume rm fixture', false],
  ['gh pr create --title "Add soft delete" --body "Adds soft delete support"', false],
  ['gh repo delete example-invalid/does-not-exist --yes', false],
  ['gh release delete v1.0.0 --yes', false],
  ['rm -r /tmp/opencode-a /tmp/opencode-b', false],
  ['rm -f ~/AppData/Local/Temp/opencode/script.js 2>/dev/null', false],
  ['cd .. && ls', false],
];

test('native shell policy runs everyday Git commands without approval', { timeout: 180_000 }, async (t) => {
  if (process.platform !== 'linux') {
    t.skip('The inert /bin/false shell fixture requires Linux.');
    return;
  }
  const provider = await startMockProvider(
    ...approvalCases.map(([command]) => ({ name: 'shell', input: { command, description: command } })),
  );
  t.after(() => provider.close());
  const fixture = await nativeFixture([], provider.baseURL, { ...(await repositoryPolicy()), shell: '/bin/false' });
  t.after(() => fixture.dispose());
  await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
  // The fixture home is the root, so this is where the repository rules expect the Windows temporary folder.
  await mkdir(join(fixture.root, 'AppData', 'Local', 'Temp'), { recursive: true });
  // Without `--auto`, a non-interactive run rejects every rule that asks, so only commands that need no approval pass.
  const result = await fixture.run('Run the fixture commands.', {}, ['--agent', 'build'], { auto: false });
  assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
  assert.ok(provider.toolOffered(), 'Not every scripted shell call reached OpenCode');
  const results = provider.results();
  assert.equal(results.length, approvalCases.length, results.join('\n---\n'));
  for (const [index, [command, runsWithoutApproval]] of approvalCases.entries()) {
    const rejected = (results[index] ?? '').includes('permission.rejected');
    assert.equal(rejected, !runsWithoutApproval, `${command}: ${results[index]}`);
  }
});

test('native shell policy applies to shell calls from full Code Mode scripts', { timeout: 180_000 }, async (t) => {
  if (process.platform !== 'linux') {
    t.skip('The inert /bin/false shell fixture requires Linux.');
    return;
  }
  const code = [
    `const commands = ${JSON.stringify(cases.map(([command]) => command))};`,
    'const results = [];',
    'for (const command of commands) {',
    '  results.push(await tools.shell({ command, description: command }).then(() => "ran", (error) => String(error)));',
    '}',
    'return results;',
  ].join('\n');
  const provider = await startMockProvider({ name: 'execute', input: { code } });
  t.after(() => provider.close());
  const policy = await repositoryPolicy();
  // The repository config enables full Code Mode. The fixture policy denies `execute`, so that rule is removed here.
  const fixture = await nativeFixture([], provider.baseURL, {
    ...policy,
    experimental: { full_codemode: true },
    permissions: policy.permissions.filter((rule) => rule.action !== 'execute'),
    shell: '/bin/false',
  });
  t.after(() => fixture.dispose());
  await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
  const result = await fixture.run('Run the fixture commands.', {}, ['--agent', 'build']);
  assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
  assert.ok(provider.toolOffered(), 'The script did not reach OpenCode');
  const [output = ''] = provider.results();
  const results = JSON.parse(output) as unknown;
  assert.ok(Array.isArray(results) && results.length === cases.length, output);
  for (const [index, [command, eligible]] of cases.entries()) {
    const denied = String(results[index]).includes('Permission denied: shell');
    assert.equal(denied, !eligible, `${command}: ${String(results[index])}`);
  }
});
