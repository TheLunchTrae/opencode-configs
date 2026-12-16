import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile } from 'node:fs/promises';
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

  for (const agent of ['explore', 'planner', 'code-reviewer', 'security-reviewer']) {
    await t.test(`${agent} cannot edit source`, async () => {
      const outcome = await write(agent);
      assert.equal(outcome.written, false, `${agent} edited a source file`);
      // A denied tool is not offered to the model. Other tools prove that the agent ran.
      assert.ok(outcome.tools.has('read'), `${agent} was offered no read tool: ${[...outcome.tools].join(', ')}`);
      assert.equal(outcome.tools.has('write'), false, `${agent} was offered the write tool`);
    });
  }
  for (const agent of ['builder', 'general']) {
    await t.test(`${agent} edits source`, async () => {
      const outcome = await write(agent);
      assert.ok(outcome.offered, `${agent} was not offered the write tool`);
      assert.ok(outcome.written, `${agent} did not write the file: ${outcome.results.join('\n')}`);
    });
  }
});

test('editing agents write in the OpenCode temporary folder without approval', { timeout: 300_000 }, async (t) => {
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
  const content = 'synthetic-native-fixture\n';
  const write = async (agent: string, path: string) => {
    provider.script({ name: 'write', input: { path, content } });
    const result = await fixture.run(`Write ${path}.`, { TMPDIR: temp, TMP: temp, TEMP: temp }, ['--agent', agent], {
      auto: false,
    });
    assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
    assert.ok(provider.toolOffered(), `${agent} was not offered the write tool`);
    const written = await readFile(path, 'utf8').then(
      (text) => text === content,
      () => false,
    );
    return { written, results: provider.results().join('\n') };
  };

  for (const agent of ['builder', 'general']) {
    await t.test(`${agent} writes in the temporary folder`, async () => {
      const outcome = await write(agent, join(temp, 'opencode', agent, 'script.js'));
      assert.ok(outcome.written, `${agent} did not write the file: ${outcome.results}`);
    });
    await t.test(`${agent} still needs approval outside the temporary folder`, async () => {
      const outcome = await write(agent, join(outside, `${agent}.js`));
      assert.equal(outcome.written, false, `${agent} wrote outside the project without approval`);
      assert.match(outcome.results, /permission\.rejected/);
    });
  }
});
