import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import plugin from '../plugins/block-secrets.ts';
import { setupPlugin } from './plugin-context.ts';

const runTool = async (tool: string, input: Record<string, unknown> | undefined) => {
  const { run } = await setupPlugin(plugin);
  await run('tool.execute.before', { tool, input, codemode: false });
};

const assertAllowed = async (tool: string, input: Record<string, unknown> | undefined) => {
  await assert.doesNotReject(runTool(tool, input), JSON.stringify(input));
};

const assertBlocked = async (tool: string, input: Record<string, unknown>, rawPath: string) => {
  await assert.rejects(runTool(tool, input), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /blocked by block-secrets plugin/);
    assert.ok(error.message.includes(rawPath));
    return true;
  });
};

describe('block-secrets plugin', () => {
  it('blocks sensitive path patterns and allows template basenames', async () => {
    for (const path of [
      '/project/.env',
      '/project/.ENV',
      '/project/.env.local',
      '/project/private.pem',
      '/project/id_ed25519.pub',
      '/project/service.key',
      '/project/credentials.json',
      '/project/.netrc',
      '/project/secrets.yaml',
      '/project/archive.p12',
      '/project/archive.pfx',
      '/project/.aws/credentials',
      '/project/.ssh/config',
    ]) {
      await assertBlocked('read', { path }, path);
    }

    await assertBlocked('read', { filePath: '/project/.env' }, '/project/.env');
    await assertBlocked('read', { file_path: '/project/.env' }, '/project/.env');

    for (const path of [
      '/project/.env.example',
      '/project/.env.sample',
      '/project/.env.template',
      '/project/.env.defaults',
      '/project/.env.dist',
    ]) {
      await assertAllowed('read', { path });
    }

    await assertAllowed('read', { path: '/project/src/index.ts' });
  });

  it('checks edit and write targets', async () => {
    await assertBlocked('edit', { path: '/project/.env', oldString: 'a', newString: 'b' }, '/project/.env');
    await assertBlocked('write', { path: '/project/id_rsa', content: 'x' }, '/project/id_rsa');
  });

  it('normalizes Windows, UNC, mixed-separator, case, and drive paths', async () => {
    for (const path of [
      'C:\\Work\\PRIVATE.PEM',
      '\\\\Server\\Share\\.ENV',
      'C:\\Work/mixed\\CREDENTIALS.JSON',
      'd:\\repo\\.SSH\\id_rsa',
    ]) {
      await assertBlocked('read', { path }, path);
    }

    await assertAllowed('read', { file_path: 'C:\\Work\\.ENV.EXAMPLE' });
  });

  it('blocks secrets path segments before template allowlisting', async () => {
    for (const path of ['secrets', '/repo/secrets/value.txt', '/repo/SECRETS/.env.example']) {
      await assertBlocked('read', { path }, path);
    }

    await assertAllowed('read', { path: '/repo/secrets-backup/.env.example' });
  });

  it('treats pattern as a path only for glob', async () => {
    await assertAllowed('grep', { pattern: '(^|/)secrets(/|$)', path: '/repo/src' });

    await assertBlocked('grep', { pattern: 'safe', path: '/repo/secrets' }, '/repo/secrets');
    await assertBlocked('glob', { pattern: 'secrets/**/*.txt' }, 'secrets/**/*.txt');
  });

  it('checks simple quoted shell tokens without executing commands', async () => {
    await assertBlocked('shell', { command: "read-file '/repo/.env'" }, '/repo/.env');
    await assertBlocked(
      'shell',
      { command: 'read-file "C:\\Repo\\SECRETS\\value.txt"' },
      'C:\\Repo\\SECRETS\\value.txt',
    );

    await assertAllowed('shell', { command: 'read-file /repo/src/index.ts' });
  });

  it('checks paths after a Git revision, index stage, or option separator', async () => {
    for (const [command, path] of [
      ['git show HEAD:.env', 'HEAD:.env'],
      ['git show 1a2b3c4:.env.local', '1a2b3c4:.env.local'],
      ['git cat-file -p HEAD~2:.netrc', 'HEAD~2:.netrc'],
      ['git cat-file -p :0:.env', ':0:.env'],
      ['git show :.env', ':.env'],
      ['git -C ../app show origin/main:credentials.json', 'origin/main:credentials.json'],
      ['git show HEAD:secrets', 'HEAD:secrets'],
      ["git show 'HEAD:.env'", 'HEAD:.env'],
      ['git show HEAD:".env"', 'HEAD:.env'],
      ['git show HEAD@{1}:id_ed25519', 'HEAD@{1}:id_ed25519'],
      ['git show $(git rev-parse HEAD:.env)', 'HEAD:.env'],
      ['tool --file=.env', '--file=.env'],
    ]) {
      await assertBlocked('shell', { command }, path);
    }

    for (const command of [
      'git show HEAD:.env.example',
      'git show HEAD:src/index.ts',
      'git log --format=%H:%s',
      "git diff -- ':!.env'",
      "git diff -- ':(exclude).env'",
    ]) {
      await assertAllowed('shell', { command });
    }
  });

  it('checks long words with many separators in linear time', async () => {
    const json = `{${Array.from({ length: 20_000 }, (_, index) => `"k${index}":${index}`).join(',')}}`;
    const started = performance.now();
    await assertAllowed('shell', { command: `printf '%s' '${json}' > data.json` });
    assert.ok(performance.now() - started < 1000);

    await assertBlocked('shell', { command: `echo a:b:c:d:e:f:g:.env` }, 'a:b:c:d:e:f:g:.env');
  });

  it('splits shell tokens at control operators', async () => {
    for (const command of ['cat .env|head', 'echo ok;cat .env', 'echo $(cat .env)', 'echo `cat .env`', 'wc<.env']) {
      await assertBlocked('shell', { command }, '.env');
    }
  });

  it('denies read and edit permission checks on secret paths', async () => {
    const { run } = await setupPlugin(plugin);
    const evaluate = (action: string, resources: string[], effect = 'allow') =>
      run('permission.evaluate', { sessionID: 'session', action, resources, effect } as {
        action: string;
        resources: string[];
        effect: string;
        message?: string;
      });

    for (const action of ['read', 'edit']) {
      const denied = await evaluate(action, ['/project/README.md', '/project/.env']);
      assert.equal(denied.effect, 'deny');
      assert.match(denied.message ?? '', new RegExp(`blocked by block-secrets plugin: ${action} .*\\.env`));
    }
    assert.equal((await evaluate('read', ['/project/.env.example'])).effect, 'allow');
    assert.equal((await evaluate('read', ['/project/README.md'], 'ask')).effect, 'ask');
    assert.equal((await evaluate('shell', ['cat .env'])).effect, 'allow');
  });

  it('ignores missing and non-string arguments', async () => {
    for (const input of [undefined, {}, { path: 42 }, { pattern: false }]) {
      await assertAllowed('read', input);
    }

    for (const input of [undefined, {}, { command: null }, { command: 42 }]) {
      await assertAllowed('shell', input);
    }
  });
});
