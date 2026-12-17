import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeFixture, repository, repositoryPolicy, startMockProvider } from './native-session.ts';

test('native agents enforce configured edit permissions from JSON and frontmatter', { timeout: 300_000 }, async (t) => {
  const provider = await startMockProvider();
  t.after(() => provider.close());
  const fixture = await nativeFixture([], provider.baseURL, await repositoryPolicy());
  t.after(() => fixture.dispose());
  await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: fixture.project }).status, 0);
  const content = 'synthetic-native-fixture\n';
  const write = async (agent: string) => {
    const path = join(fixture.project, `${agent}-source.txt`);
    provider.script({ name: 'write', input: { path, content } });
    const result = await fixture.run(`Write ${path}.`, {}, ['--agent', agent]);
    assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
    const written = await readFile(path, 'utf8').then(
      (text) => text === content,
      () => false,
    );
    const tools = new Set(
      provider.requests.flatMap((request) => request.tools?.map((tool) => tool.function?.name ?? '') ?? []),
    );
    return { written, tools, offered: provider.toolOffered(), results: provider.results() };
  };

  for (const agent of ['plan', 'explore', 'planner', 'code-reviewer', 'security-reviewer']) {
    await t.test(`${agent} cannot edit source`, async () => {
      const outcome = await write(agent);
      assert.equal(outcome.written, false, `${agent} edited a source file`);
      assert.ok(outcome.tools.has('read'), `${agent} was offered no read tool: ${[...outcome.tools].join(', ')}`);
    });
  }
  for (const agent of ['build', 'general']) {
    await t.test(`${agent} edits source`, async () => {
      const outcome = await write(agent);
      assert.ok(outcome.offered, `${agent} was not offered the write tool`);
      assert.ok(outcome.written, `${agent} did not write the file: ${outcome.results.join('\n')}`);
    });
  }
});

test('agents use the folders their rules allow without approval', { timeout: 600_000 }, async (t) => {
  const provider = await startMockProvider();
  t.after(() => provider.close());
  const fixture = await nativeFixture([], provider.baseURL, await repositoryPolicy());
  t.after(() => fixture.dispose());
  await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
  // The fixture home is the root, so the OS temporary folder sits where the repository rule expects it on Windows.
  const temp = join(fixture.root, 'AppData', 'Local', 'Temp');
  const outside = join(fixture.root, 'outside');
  await mkdir(temp, { recursive: true });
  await mkdir(outside);
  // Another spelling of the user folder, like the 8.3 short name that TEMP can hold on Windows.
  await mkdir(join(fixture.root, 'Users'));
  await symlink(fixture.root, join(fixture.root, 'Users', 'FIXTUR~1'), 'junction');
  const shortTemp = join(fixture.root, 'Users', 'FIXTUR~1', 'AppData', 'Local', 'Temp');
  const log = join(temp, 'fixture.log');
  await writeFile(log, 'synthetic-native-fixture\n');
  const env = { TMPDIR: temp, TMP: temp, TEMP: temp };
  const content = 'synthetic-native-fixture\n';
  const write = async (agent: string, path: string) => {
    provider.script({ name: 'write', input: { path, content } });
    const result = await fixture.run(`Write ${path}.`, env, ['--agent', agent], { auto: false });
    assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
    assert.ok(provider.toolOffered(), `${agent} was not offered the write tool`);
    const written = await readFile(path, 'utf8').then(
      (text) => text === content,
      () => false,
    );
    return { written, results: provider.results().join('\n') };
  };

  // Global rules come after the native plan guard, so the plan agent's own rules must allow its plan folder again.
  await t.test('plan saves a plan file without approval', async () => {
    const outcome = await write('plan', join(fixture.root, '.opencode', 'plan', 'fixture.md'));
    assert.ok(outcome.written, `plan did not write the plan file: ${outcome.results}`);
  });
  for (const agent of ['build', 'general', 'plan', 'explore', 'planner', 'code-reviewer', 'security-reviewer']) {
    await t.test(`${agent} writes anywhere in the temporary folder`, async () => {
      for (const path of [join(temp, 'opencode', agent, 'script.js'), join(temp, `${agent}.js`)]) {
        const outcome = await write(agent, path);
        assert.ok(outcome.written, `${agent} did not write ${path}: ${outcome.results}`);
      }
    });
    await t.test(`${agent} writes in the temporary folder through another user folder spelling`, async () => {
      const outcome = await write(agent, join(shortTemp, `${agent}-short.js`));
      assert.ok(outcome.written, `${agent} did not write the file: ${outcome.results}`);
    });
    await t.test(`${agent} reads in the temporary folder`, async () => {
      provider.script({ name: 'read', input: { path: log } });
      const result = await fixture.run(`Read ${log}.`, env, ['--agent', agent], { auto: false });
      assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
      assert.ok(provider.toolOffered(), `${agent} was not offered the read tool`);
      assert.match(provider.results().join('\n'), /synthetic-native-fixture/);
    });
    await t.test(`${agent} still needs approval outside the temporary folder`, async () => {
      const outcome = await write(agent, join(outside, `${agent}.js`));
      assert.equal(outcome.written, false, `${agent} wrote outside the project without approval`);
      assert.match(outcome.results, /permission\.rejected/);
    });
  }
});

test('only build reaches the MCP tools', { timeout: 300_000 }, async (t) => {
  const provider = await startMockProvider();
  t.after(() => provider.close());
  // Local stand-ins replace the configured servers, so the test starts no browser and reaches no remote service.
  const server = (tool: string) => ({
    type: 'local',
    command: [process.execPath, join(repository, 'tests', 'mcp-server.native.mjs'), tool],
  });
  const fixture = await nativeFixture([], provider.baseURL, {
    ...(await repositoryPolicy()),
    mcp: { servers: { playwright: server('browser_navigate'), github: server('get_me') } },
  });
  t.after(() => fixture.dispose());
  await cp(join(repository, 'agents'), join(fixture.root, 'config', 'opencode', 'agents'), { recursive: true });
  const playwright = 'playwright_browser_navigate';
  const github = 'github_get_me';
  const call = async (agent: string, name: string) => {
    provider.script({ name, input: {} });
    const result = await fixture.run(`Call ${name}.`, {}, ['--agent', agent], { auto: false });
    assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
    const tools = new Set(
      provider.requests.flatMap((request) => request.tools?.map((tool) => tool.function?.name ?? '') ?? []),
    );
    return { tools, offered: provider.toolOffered(), results: provider.results().join('\n') };
  };

  await t.test('build runs Playwright tools without approval', async () => {
    const outcome = await call('build', playwright);
    assert.ok(outcome.offered, `build was not offered ${playwright}: ${[...outcome.tools].join(', ')}`);
    assert.match(outcome.results, /synthetic-mcp-result browser_navigate/);
  });
  await t.test('build needs approval for GitHub tools', async () => {
    const outcome = await call('build', github);
    assert.ok(outcome.offered, `build was not offered ${github}: ${[...outcome.tools].join(', ')}`);
    assert.doesNotMatch(outcome.results, /synthetic-mcp-result/);
    assert.match(outcome.results, /permission\.rejected/);
  });
  for (const agent of ['general', 'plan', 'explore', 'planner', 'code-reviewer', 'security-reviewer']) {
    await t.test(`${agent} is not offered MCP tools`, async () => {
      const outcome = await call(agent, playwright);
      assert.ok(outcome.tools.has('read'), `${agent} was offered no read tool: ${[...outcome.tools].join(', ')}`);
      for (const name of [playwright, github]) {
        assert.equal(outcome.tools.has(name), false, `${agent} was offered ${name}`);
      }
    });
  }
});
