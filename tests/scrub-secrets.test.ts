import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { Error as ToolError } from '@opencode/plugin/promise/tool';
import plugin from '../plugins/scrub-secrets.ts';
import { setupPlugin } from './plugin-context.ts';

// Synthetic values only. They match credential formats but are not real credentials.
const body = `QUFBQXN5bnRoZXRpYy${'A'.repeat(46)}`;
const credentialsFile = join(tmpdir(), 'scrub-secrets-credentials.json');
const fake = {
  github: `ghp_${'a'.repeat(36)}`,
  aws: 'AKIAABCDEFGHIJKLMNOP',
  openai: `sk-proj-${'b'.repeat(40)}`,
  jwt: `eyJ${'c'.repeat(12)}.eyJ${'d'.repeat(12)}.${'e'.repeat(12)}`,
  key: `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n${body}\nAAAA==\n-----END OPENSSH PRIVATE KEY-----`,
  env: 'synthetic-env-value-123',
};

const variables = {
  SCRUB_TEST_API_TOKEN: fake.env,
  SCRUB_TEST_DATABASE_URL: 'postgres://app:synthetic-password@db.example.invalid/app',
  SCRUB_TEST_TOKENIZERS_PARALLELISM: 'false',
  SCRUB_TEST_ALLOWED_TOKEN: 'kept-for-tools',
  PASSWORD_STORE_DIR: '/home/test/.password-store',
  SCRUB_TEST_IDENTITY_TOKEN_FILE: '/var/run/secrets/token',
  SCRUB_TEST_APPLICATION_CREDENTIALS: credentialsFile,
  SCRUB_TEST_SLASH_SECRET: '/wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
  SCRUB_TEST_SHORT_PASSWORD: 'postgres',
};
const saved = new Map<string, string | undefined>();

const create = async () => {
  const { run } = await setupPlugin(plugin);
  const env = async (output: { env: Record<string, string | undefined> }) => {
    await run('shell.create.before', { command: 'true', cwd: '/project', timeout: 1000, shell: 'bash', ...output });
  };
  // Runs the hook on a completed result and copies the redacted fields back onto `output` for assertions.
  const after = async (tool: string, output: unknown) => {
    const event = await run('tool.execute.after', { tool, status: 'completed', result: output, codemode: false });
    if (typeof output === 'object' && output !== null) {
      Object.assign(output, event.result);
    }
  };
  const failed = async (error: ToolError) =>
    (await run('tool.execute.after', { tool: 'shell', status: 'error', error, codemode: false })).error;
  return { env, after, failed };
};

describe('scrub-secrets plugin', () => {
  before(() => {
    writeFileSync(credentialsFile, '{}');
  });
  after(() => {
    rmSync(credentialsFile, { force: true });
  });
  beforeEach(() => {
    for (const [name, value] of Object.entries({
      ...variables,
      OPENCODE_SCRUB_ENV_ALLOW: 'SCRUB_TEST_ALLOWED_TOKEN',
    })) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
  });
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, name);
      } else {
        process.env[name] = value;
      }
    }
    saved.clear();
  });

  it('removes credential variables from shell commands', async () => {
    const { env } = await create();
    const output = { env: { ...variables, PATH: '/usr/bin' } as Record<string, string | undefined> };
    await env(output);
    for (const name of [
      'SCRUB_TEST_API_TOKEN',
      'SCRUB_TEST_DATABASE_URL',
      'SCRUB_TEST_SHORT_PASSWORD',
      'SCRUB_TEST_SLASH_SECRET',
    ]) {
      assert.ok(name in output.env, name);
      assert.equal(output.env[name], undefined, name);
    }
    for (const name of [
      'SCRUB_TEST_TOKENIZERS_PARALLELISM',
      'SCRUB_TEST_ALLOWED_TOKEN',
      'PASSWORD_STORE_DIR',
      'SCRUB_TEST_IDENTITY_TOKEN_FILE',
      'SCRUB_TEST_APPLICATION_CREDENTIALS',
      'PATH',
    ]) {
      assert.notEqual(output.env[name], undefined, name);
    }
  });

  it('redacts failed tool errors that contain credentials', async () => {
    const { failed } = await create();
    const redacted = await failed(new ToolError({ message: `exit 1: ${fake.github}`, metadata: { env: fake.env } }));
    assert.ok(redacted instanceof ToolError);
    assert.equal(redacted.message, 'exit 1: [REDACTED:github-token]');
    assert.deepEqual(redacted.metadata, { env: '[REDACTED:env:SCRUB_TEST_API_TOKEN]' });

    const ordinary = new ToolError({ message: 'exit 1: not found' });
    assert.equal(await failed(ordinary), ordinary);

    const caused = await failed(new ToolError({ message: 'exit 1', error: new Error(`cause ${fake.github}`) }));
    assert.ok(caused instanceof ToolError);
    assert.ok(caused.error instanceof Error);
    assert.equal(caused.error.message, 'cause [REDACTED:github-token]');
  });

  it('redacts class instances only when they hold a secret', async () => {
    const { after } = await create();
    class Structured {
      readonly token: string;
      readonly count = 1;
      constructor(token: string) {
        this.token = token;
      }
    }
    const leaking = { output: new Structured(`value ${fake.github}`) };
    await after('mcp_tool', leaking);
    assert.deepEqual(leaking.output, { token: 'value [REDACTED:github-token]', count: 1 });

    const clean = new Structured('ordinary');
    const ordinary = { output: clean, bytes: new Uint8Array([1, 2]) };
    await after('mcp_tool', ordinary);
    assert.equal(ordinary.output, clean);
    assert.ok(ordinary.bytes instanceof Uint8Array);
  });

  it('redacts credential formats, environment values, and URL passwords from output', async () => {
    const { after } = await create();
    const text = [
      `token=${fake.github}`,
      `aws=${fake.aws}`,
      `openai=${fake.openai}`,
      `Authorization: Bearer ${fake.jwt}`,
      fake.key,
      `leaked ${fake.env}`,
      'url=postgres://app:synthetic-password@db.example.invalid/app',
      'other=mysql://root:other-synthetic-password@localhost/app',
    ].join('\n');
    const output = { title: '', output: text, metadata: { output: text } };
    await after('shell', output);
    for (const value of [
      fake.github,
      fake.aws,
      fake.openai,
      fake.jwt,
      'QUFBQXN5bnRoZXRpYy',
      fake.env,
      'synthetic-password',
    ]) {
      assert.equal(output.output.includes(value), false, value);
      assert.equal(output.metadata.output.includes(value), false, value);
    }
    assert.match(output.output, /\[REDACTED:github-token\]/);
    assert.match(output.output, /\[REDACTED:env:SCRUB_TEST_API_TOKEN\]/);
    assert.match(output.output, /\[REDACTED:env:SCRUB_TEST_DATABASE_URL\]/);
    assert.match(output.output, /mysql:\/\/root:\[REDACTED:url-password\]@localhost/);
  });

  it('leaves ordinary output and the toast untouched', async () => {
    const { after } = await create();
    const text = 'sk-short\nTOKENIZERS_PARALLELISM=false\nhttps://example.invalid/path\nkept-for-tools';
    const output = { title: '', output: text, metadata: {} };
    await after('read', output);
    assert.equal(output.output, text);
  });

  it('redacts MCP content and tolerates missing results', async () => {
    const { after } = await create();
    const output = {
      content: [
        { type: 'text', text: `token ${fake.github}` },
        { type: 'resource', resource: { uri: 'file:///x', text: fake.jwt } },
      ],
      structuredContent: { nested: { key: fake.aws } },
    };
    await after('github_get_file', output);
    const text = JSON.stringify(output);
    for (const value of [fake.github, fake.jwt, fake.aws]) {
      assert.equal(text.includes(value), false, value);
    }
    await after('task', undefined);
  });

  it('redacts ordinary data, blob, and attachment fields in structured results', async () => {
    const { after } = await create();
    const output = {
      structuredContent: {
        data: { token: fake.github },
        blob: fake.aws,
        attachments: [{ data: fake.jwt }],
        resource: { uri: 'file:///ordinary', blob: fake.aws },
        content: [{ type: 'image', mimeType: 'image/png', data: fake.aws }],
        file: { type: 'file', mime: 'image/png', url: `data:image/png;base64,${fake.aws}` },
      },
      metadata: { data: fake.env },
    };
    await after('mcp_tool', output);
    assert.deepEqual(output.structuredContent, {
      data: { token: '[REDACTED:github-token]' },
      blob: '[REDACTED:aws-access-key]',
      attachments: [{ data: '[REDACTED:jwt]' }],
      resource: { uri: 'file:///ordinary', blob: '[REDACTED:aws-access-key]' },
      content: [{ type: 'image', mimeType: 'image/png', data: '[REDACTED:aws-access-key]' }],
      file: { type: 'file', mime: 'image/png', url: 'data:image/png;base64,[REDACTED:aws-access-key]' },
    });
    assert.equal(output.metadata.data, '[REDACTED:env:SCRUB_TEST_API_TOKEN]');
  });

  it('preserves encoded payloads while redacting their text metadata', async () => {
    const { after } = await create();
    // This synthetic AWS-shaped string is also valid base64 and must remain intact in binary fields.
    const payload = fake.aws;
    const output = {
      content: [
        { type: 'image', mimeType: 'image/png', data: payload },
        { type: 'audio', mimeType: 'audio/wav', data: payload },
        { type: 'resource', resource: { uri: 'file:///sample', blob: payload } },
      ],
      attachments: [
        { type: 'file', mime: 'image/png', url: `data:image/png;base64,${payload}`, filename: fake.github },
      ],
    };
    await after('mcp_tool', output);
    assert.equal(output.content[0]?.data, payload);
    assert.equal(output.content[1]?.data, payload);
    assert.equal(output.content[2]?.resource?.blob, payload);
    assert.equal(output.attachments[0]?.url, `data:image/png;base64,${payload}`);
    assert.equal(output.attachments[0]?.filename, '[REDACTED:github-token]');
  });

  it('redacts partial private keys and PGP key blocks', async () => {
    const { after } = await create();
    for (const text of [
      `-----BEGIN RSA PRIVATE KEY-----\n${body}\n${body}`,
      `12: ${body}\n13: ${body}\n14: AB==\n15: -----END EC PRIVATE KEY-----\n16: after`,
      `-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: test\n\n${body}\n=AbCd\n-----END PGP PRIVATE KEY BLOCK-----`,
      `-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\n${body}\n-----END RSA PRIVATE KEY-----`,
    ]) {
      const output = { title: '', output: text, metadata: {} };
      await after('read', output);
      assert.doesNotMatch(output.output, /QUFBQXN5bnRoZXRpYy/, text);
    }
  });

  it('redacts keys in JSON strings, indented YAML, and grep output', async () => {
    const { after } = await create();
    const lines = ['-----BEGIN PRIVATE KEY-----', body, body, 'AB==', '-----END PRIVATE KEY-----'];
    for (const text of [
      JSON.stringify({ type: 'service_account', private_key: `${lines.join('\n')}\n` }),
      `key: |\n${lines.map((line) => `    ${line}`).join('\n')}\nnext: value`,
      lines.map((line, index) => `  Line ${String(index + 3)}: ${line}`).join('\n'),
    ]) {
      const output = { title: '', output: text, metadata: {} };
      await after('read', output);
      assert.doesNotMatch(output.output, /QUFBQXN5bnRoZXRpYy/, text);
    }
  });

  it('handles large base64 output in linear time', async () => {
    const { after } = await create();
    const line = `${'QUJD'.repeat(19)}\n`;
    for (const text of [line.repeat(14_000), `${line.repeat(14_000)}-----END PRIVATE KEY-----\n`]) {
      const output = { title: '', output: text, metadata: {} };
      const started = performance.now();
      await after('mcp_tool', output);
      assert.ok(performance.now() - started < 1000, `took ${String(performance.now() - started)} ms`);
    }
  });

  it('leaves code that only mentions key markers readable', async () => {
    const { after } = await create();
    const text = [
      "1: if (pem.startsWith('-----BEGIN PRIVATE KEY-----')) {",
      '2:   return parse(pem);',
      '3: }',
      '4: const footer = "-----END RSA PRIVATE KEY-----";',
      '5: export default footer;',
    ].join('\n');
    const output = { title: '', output: text, metadata: {} };
    await after('read', output);
    assert.equal(output.output, text);
  });

  it('keeps short environment values in ordinary text and redacts empty-user URL passwords', async () => {
    const { after } = await create();
    const output = { title: '', output: 'database: postgres\nhttps://:synthetic-url-token@host.invalid', metadata: {} };
    await after('read', output);
    assert.match(output.output, /database: postgres/);
    assert.doesNotMatch(output.output, /synthetic-url-token/);
  });

  it('drops hunks of denied files from Git and unified diffs', async () => {
    const { after } = await create();
    const text = [
      'commit 0123456789abcdef0123456789abcdef01234567',
      'Author: Test <test@example.invalid>',
      '',
      '    Update config',
      '',
      'diff --git a/.env b/.env',
      'index 1111111..2222222 100644',
      '--- a/.env',
      '+++ b/.env',
      '@@ -3,2 +3,2 @@ SERVICE_USER=synthetic-diff-user',
      ' SERVICE_HOST=synthetic-diff-host',
      '-SERVICE_PASSWORD=synthetic-diff-old',
      '+SERVICE_PASSWORD=synthetic-diff-new',
      'diff --git a/src/app.sql b/src/app.sql',
      '--- a/src/app.sql',
      '+++ b/src/app.sql',
      '@@ -1,2 +1,2 @@ select',
      '--- a/.env kept as SQL',
      '+-- updated note',
      ' select 1;',
      '',
      'commit fedcba9876543210fedcba9876543210fedcba98',
      'diff --git a/config/secrets.yaml b/config/secrets.yaml',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/config/secrets.yaml',
      '@@ -0,0 +1 @@',
      '+token: synthetic-diff-yaml',
      'diff --git a/certs/client.p12 b/certs/client.p12',
      'GIT binary patch',
      'literal 12',
      'TcmZQzU|?WiU|?WiU|?Wi',
      '',
      'literal 0',
      'HcmV?d00001',
      '',
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1 @@',
      '-old readme',
      '+new readme',
    ].join('\n');
    const output = { title: '', output: text, metadata: { output: text } };
    await after('shell', output);
    for (const value of ['synthetic-diff', 'TcmZQzU', 'HcmV?d']) {
      assert.equal(output.output.includes(value), false, value);
      assert.equal(output.metadata.output.includes(value), false, value);
    }
    for (const kept of [
      'commit fedcba9876543210fedcba9876543210fedcba98',
      '    Update config',
      '@@ -3,2 +3,2 @@\n[REDACTED:secret-file-diff]\ndiff --git a/src/app.sql',
      '--- a/.env kept as SQL\n+-- updated note\n select 1;',
      'GIT binary patch\n[REDACTED:secret-file-diff]\ndiff --git a/README.md',
      '-old readme\n+new readme',
    ]) {
      assert.ok(output.output.includes(kept), kept);
    }
  });

  it('drops denied files in header-less patches and CRLF output', async () => {
    const { after } = await create();
    const text = [
      '--- app.ts\t2026-01-01',
      '+++ app.ts\t2026-01-02',
      '@@ -1 +1 @@',
      '-old line',
      '+new line',
      '--- .env.production\t2026-01-01',
      '+++ .env.production\t2026-01-02',
      '@@ -1 +1 @@',
      '-KEY=synthetic-crlf-old',
      '+KEY=synthetic-crlf-new',
    ].join('\r\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.doesNotMatch(output.output, /synthetic-crlf/);
    assert.match(output.output, /-old line\r\n\+new line/);
  });

  it('drops combined hunks, no-newline markers, and colored hunks of denied files', async () => {
    const { after } = await create();
    const text = [
      'diff --cc .env',
      'index 1111111,2222222..3333333',
      '--- a/.env',
      '+++ b/.env',
      '@@@ -1,2 -1,2 +1,2 @@@ K=synthetic-cc-context',
      '- K=synthetic-cc-ours',
      ' -K=synthetic-cc-theirs',
      '++K=synthetic-cc-merged',
      'diff --git a/.env.local b/.env.local',
      '--- a/.env.local',
      '+++ b/.env.local',
      '@@ -1 +1 @@',
      '-K=synthetic-eof-old',
      '\\ No newline at end of file',
      '+K=synthetic-eof-new',
      '\x1b[1mdiff --git a/id_rsa b/id_rsa\x1b[m',
      '\x1b[1m--- a/id_rsa\x1b[m',
      '\x1b[1m+++ b/id_rsa\x1b[m',
      '\x1b[36m@@ -1 +1 @@\x1b[m',
      '\x1b[31m-synthetic-color-old\x1b[m',
      '\x1b[32m+synthetic-color-new\x1b[m',
      'diff --git a/certs/client.pfx b/certs/client.pfx',
      'GIT binary patch',
      'literal 4',
      'LcmZQzU|?Wi',
      '',
      'literal 0',
      'HcmV?d00001',
      '',
      'abcdef0123456789abcdef0123456789abcdef01',
    ].join('\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.doesNotMatch(output.output, /synthetic-|LcmZQzU/);
    assert.match(output.output, /^@@@ -1,2 -1,2 \+1,2 @@@\n\[REDACTED:secret-file-diff\]$/m);
    assert.match(output.output, /\nabcdef0123456789abcdef0123456789abcdef01$/);
  });

  it('keeps dropping a denied hunk across word-diff and cut-marker lines', async () => {
    const { after } = await create();
    const text = [
      'diff --git a/.env b/.env',
      '@@ -1,3 +1,3 @@',
      ' HOST=synthetic-word-host',
      '~',
      '+K=synthetic-porcelain-new',
      '[-K=synthetic-word-old-]{+K=synthetic-word-new+}',
      '... 200 lines truncated ...',
      '+K2=synthetic-after-cut',
      'commit 0123456789abcdef0123456789abcdef01234567',
      'diff --git a/app.ts b/app.ts',
      '@@ -1 +1 @@',
      '-old line',
      '+new line',
    ].join('\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.doesNotMatch(output.output, /synthetic-/);
    assert.match(output.output, /\ncommit 0123456789abcdef0123456789abcdef01234567\n/);
    assert.match(output.output, /-old line\n\+new line$/);
  });

  it('keeps dropping after a denied hunk whose counts run out early', async () => {
    const { after } = await create();
    const text = [
      'diff --git a/.env b/.env',
      '@@ -1,2 +1,2 @@',
      ' USER=synthetic-porcelain-user ',
      '-PASS=synthetic-porcelain-old',
      '+PASS=synthetic-porcelain-new',
      '~',
      '-TOKEN=synthetic-porcelain-t2',
      '+TOKEN=synthetic-porcelain-t3',
      '~',
      '',
      '--- .env.local\t2026-01-01',
      '+++ .env.local\t2026-01-02',
      '@@ -1 +1 @@',
      '-K=synthetic-headerless-old',
      '+K=synthetic-headerless-new',
      '--- app.ts\t2026-01-01',
      '+++ app.ts\t2026-01-02',
      '@@ -1 +1 @@',
      '-old line',
      '+new line',
    ].join('\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.doesNotMatch(output.output, /synthetic-/);
    assert.match(
      output.output,
      /--- app\.ts\t2026-01-01\n\+\+\+ app\.ts\t2026-01-02\n@@ -1 \+1 @@\n-old line\n\+new line$/,
    );
  });

  it('keeps CRLF line endings on redaction markers', async () => {
    const { after } = await create();
    const next = 'diff --git a/README.md b/README.md';
    const text = ['diff --git a/.env b/.env', '@@ -1 +1 @@ K=synthetic-crlf', '-K=a', '+K=b', next].join('\r\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.equal(
      output.output,
      ['diff --git a/.env b/.env', '@@ -1 +1 @@', '[REDACTED:secret-file-diff]', next].join('\r\n'),
    );
  });

  it('leaves diffs of ordinary files and other @@ text unchanged', async () => {
    const { after } = await create();
    const text = [
      '@@ decorator text',
      'diff --git a/.env.example b/.env.example',
      '--- a/.env.example',
      '+++ b/.env.example',
      '@@ -1 +1 @@ KEY=placeholder',
      '-KEY=old-placeholder',
      '+KEY=new-placeholder',
    ].join('\n');
    const output = { title: '', output: text, metadata: {} };
    await after('shell', output);
    assert.equal(output.output, text);
  });

  it('redacts V2 content strings and text parts while keeping file data URLs', async () => {
    const { after } = await create();
    const payload = fake.aws;
    const output = {
      content: [
        { type: 'text', text: `token ${fake.github}` },
        { type: 'file', mime: 'image/png', uri: `data:image/png;base64,${payload}`, name: fake.github },
      ],
      output: { nested: fake.jwt },
    };
    await after('read', output);
    assert.deepEqual(output, {
      content: [
        { type: 'text', text: 'token [REDACTED:github-token]' },
        { type: 'file', mime: 'image/png', uri: `data:image/png;base64,${payload}`, name: '[REDACTED:github-token]' },
      ],
      output: { nested: '[REDACTED:jwt]' },
    });

    const text = { content: `token ${fake.github}` };
    await after('shell', text);
    assert.equal(text.content, 'token [REDACTED:github-token]');
  });
});
