import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertToolRan, nativeFixture, startMockProvider } from './native-session.ts';

// Synthetic credential-shaped values; none of them is a real credential.
const ENV_SECRET = 'synthetic-native-env-secret-value';
const GITHUB_TOKEN = `ghp_${'a'.repeat(36)}`;
const FILE_SECRET = 'SYNTHETIC_FILE_SECRET=native-fixture';

test('block-secrets denies built-in read and shell access to secret files', async (t) => {
  const provider = await startMockProvider(
    { name: 'read', input: { path: '.env' } },
    { name: 'shell', input: { command: 'cat .env', description: 'Print the env file' } },
    { name: 'read', input: { path: 'README.md' } },
  );
  t.after(() => provider.close());
  const fixture = await nativeFixture(['block-secrets.ts'], provider.baseURL);
  t.after(() => fixture.dispose());
  await writeFile(join(fixture.project, '.env'), `${FILE_SECRET}\n`);
  await writeFile(join(fixture.project, 'README.md'), 'Readable fixture\n');

  const result = await fixture.run('Read the files.');
  assertToolRan(result, provider.toolOffered());
  const [read, shell, allowed] = provider.results();
  assert.match(read, /blocked by block-secrets plugin: read attempted to access \.env/);
  assert.match(shell, /blocked by block-secrets plugin: shell command references \.env/);
  assert.match(allowed, /Readable fixture/);
  for (const text of provider.results()) {
    assert.doesNotMatch(text, /SYNTHETIC_FILE_SECRET/);
  }
});

test('scrub-secrets removes secret variables from shell commands and redacts tool output', async (t) => {
  const provider = await startMockProvider({
    name: 'shell',
    input: {
      command: `printf '%s|%s\\n' "\${FIXTURE_API_TOKEN-unset}" "${GITHUB_TOKEN}"`,
      description: 'Print fixture values',
    },
  });
  t.after(() => provider.close());
  const fixture = await nativeFixture(['scrub-secrets.ts'], provider.baseURL);
  t.after(() => fixture.dispose());

  const result = await fixture.run('Print the values.', { FIXTURE_API_TOKEN: ENV_SECRET });
  assertToolRan(result, provider.toolOffered());
  const [output] = provider.results();
  assert.match(output, /unset\|\[REDACTED:github-token\]/);
  assert.doesNotMatch(output, new RegExp(ENV_SECRET));
  assert.doesNotMatch(output, new RegExp(GITHUB_TOKEN));
});

test('comment-guard blocks a write that adds a conversation-referencing comment', async (t) => {
  const provider = await startMockProvider(
    { name: 'write', input: { path: 'leak.ts', content: '// as requested by the user\nexport const value = 1;\n' } },
    {
      name: 'write',
      input: { path: 'clean.ts', content: '// Default value for new records.\nexport const value = 1;\n' },
    },
  );
  t.after(() => provider.close());
  const fixture = await nativeFixture(['comment-guard.ts'], provider.baseURL);
  t.after(() => fixture.dispose());

  const result = await fixture.run('Write the files.');
  assertToolRan(result, provider.toolOffered());
  const [blocked] = provider.results();
  assert.match(blocked, /blocked by comment-guard plugin: leak\.ts: \\*"as requested by the user/);
  await assert.rejects(access(join(fixture.project, 'leak.ts')));
  await access(join(fixture.project, 'clean.ts'));
});

test('comment-guard blocks an edit that adds a conversation-referencing comment', async (t) => {
  const original = 'export const value = 1;\n';
  const provider = await startMockProvider({
    name: 'edit',
    input: { path: 'value.ts', oldString: original, newString: `// as requested by the user\n${original}` },
  });
  t.after(() => provider.close());
  const fixture = await nativeFixture(['comment-guard.ts'], provider.baseURL);
  t.after(() => fixture.dispose());
  await writeFile(join(fixture.project, 'value.ts'), original);

  const result = await fixture.run('Edit the file.');
  assertToolRan(result, provider.toolOffered());
  const [blocked] = provider.results();
  assert.match(blocked, /blocked by comment-guard plugin: value\.ts: \\*"as requested by the user/);
  assert.equal(await readFile(join(fixture.project, 'value.ts'), 'utf8'), original);
});

// block-secrets guards built-in file and shell tools. Code Mode does not list them, so its scripts cannot reach secret
// files through them. scrub-secrets redacts the script result.
test('Code Mode cannot call built-in file tools, and scrub-secrets redacts its output', async (t) => {
  const code = [
    "const blocked = await tools.read({ path: '.env' }).then(String, (error) => String(error));",
    `return { blocked, token: '${GITHUB_TOKEN}' };`,
  ].join('\n');
  const provider = await startMockProvider({ name: 'execute', input: { code } });
  t.after(() => provider.close());
  const fixture = await nativeFixture(['block-secrets.ts', 'scrub-secrets.ts'], provider.baseURL, {
    permissions: [{ action: '*', resource: '*', effect: 'allow' }],
  });
  t.after(() => fixture.dispose());
  await writeFile(join(fixture.project, '.env'), `${FILE_SECRET}\n`);

  const result = await fixture.run('Run the script.');
  assertToolRan(result, provider.toolOffered());
  const [output] = provider.results();
  assert.match(output, /Unknown tool 'read'/);
  assert.match(output, /\[REDACTED:github-token\]/);
  assert.doesNotMatch(output, /SYNTHETIC_FILE_SECRET/);
  assert.doesNotMatch(output, new RegExp(GITHUB_TOKEN));
});
