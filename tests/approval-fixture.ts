import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { nativeBinary } from './native-host.ts';
import { type ToolCall, nativeFixture, repositoryPolicy, startMockProvider } from './native-session.ts';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });

/** Polls until `read` gives a value. Fails after half a minute. */
export const until = async <Value>(read: () => Promise<Value | undefined> | Value | undefined): Promise<Value> => {
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await sleep(250);
  }
  throw new Error('Timed out');
};

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as { text?: string }[]).map(({ text = '' }) => text).join('')
      : '';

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
  await mkdir(join(fixture.root, 'sibling', 'deep'), { recursive: true });
  await writeFile(join(fixture.root, 'sibling', 'one.txt'), 'First');
  await writeFile(join(fixture.root, 'sibling', 'deep', 'two.txt'), 'Second');
  return {
    provider,
    /** True while the project file that the scripted calls remove is still there. */
    kept: () => existsSync(old),
    exists: (name: string) => existsSync(join(fixture.project, name)),
    /** The prompts that asked the model to judge an action, oldest first. */
    judged: () =>
      provider.requests
        .map(({ messages }) => textOf(messages.at(-1)?.content))
        .filter((text) => text.startsWith("A coding agent wants to take an action that needs its user's approval.")),
    // Without `--auto`, a run rejects every request that still asks.
    run: (prompt: string) => fixture.run(prompt, { OTHER: other }, [], { auto: false }),
    pushed: () => git(fixture.root, '--git-dir', remote, 'rev-parse', '--verify', 'topic').status === 0,
    /**
     * Starts an OpenCode server in the project. Unlike a run, it waits for the user's reply to a request that asks,
     * and one session can be interrupted and woken. `isSubagent` puts that session below another one.
     */
    serve: async (isSubagent = false) => {
      const port = await freePort();
      const child = spawn(nativeBinary(), ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
        cwd: fixture.project,
        env: fixture.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      t.after(() => child.kill('SIGKILL'));
      let output = '';
      child.stdout.setEncoding('utf8').on('data', (data: string) => (output += data));
      child.stderr.setEncoding('utf8').on('data', (data: string) => (output += data));
      const password = await until(() => /server password (\S+)/.exec(output)?.[1]);
      /** Calls the server through `opencode api`, which knows how to sign in. */
      const api = async (...args: string[]): Promise<unknown> => {
        const { stdout } = await promisify(execFile)(
          nativeBinary(),
          ['api', '--server', `http://127.0.0.1:${String(port)}`, ...args],
          { cwd: fixture.project, env: { ...fixture.env, OPENCODE_PASSWORD: password }, timeout: 30_000 },
        );
        return stdout.trim() === '' ? undefined : (JSON.parse(stdout) as unknown);
      };
      const create = async (parentID?: string) => {
        const body = JSON.stringify({ parentID, location: { directory: fixture.project } });
        return ((await api('session.create', '-d', body)) as { data: { id: string } }).data.id;
      };
      const sessionID = await create(isSubagent ? await create() : undefined);
      const session = `/api/session/${sessionID}`;
      const pending = async () => {
        const list = (await api('GET', `${session}/permission`)) as {
          data: { id: string; resources: string[] }[];
        };
        return list.data;
      };
      return {
        /** Sends a message, and returns its ID. */
        prompt: async (text: string, delivery: 'steer' | 'queue' = 'steer') => {
          const body = JSON.stringify({ text, delivery });
          const sent = await api('session.prompt', '--param', `sessionID=${sessionID}`, '-d', body);
          return (sent as { data: { id: string } }).data.id;
        },
        /** Queues a goal, as `/goal` does. */
        goal: (text: string) =>
          api('POST', `${session}/command`, '-d', JSON.stringify({ name: 'goal', text, delivery: 'queue' })),
        /** Undoes a message and the later ones. OpenCode refuses this while the session works. */
        undo: (messageID: string) =>
          api('POST', `${session}/revert/stage`, '-d', JSON.stringify({ messageID, files: false })),
        /** Makes the last undo final, as the terminal does before it sends the next message. */
        confirmUndo: () => api('POST', `${session}/revert/commit`, '-d', '{}'),
        /** Takes back the last undo. */
        restore: () => api('DELETE', `${session}/revert`),
        /** Takes a message out of the queue. */
        cancel: (messageID: string) => api('DELETE', `${session}/inbox/${messageID}`),
        /** Replaces the conversation with a summary, which the model writes. */
        compact: () => api('POST', `${session}/compact`, '-d', '{}'),
        /** The number of times that the session finished its work. */
        finished: async () => {
          const list = (await api('GET', `${session}/message`)) as { data: { type: string }[] };
          return list.data.filter(({ type }) => type === 'idle').length;
        },
        /** Waits for a question of the agent, and answers it. */
        answer: async (value: string) => {
          const form = await until(async () => {
            const { data } = (await api('GET', `${session}/form`)) as {
              data: { id: string; fields: { key: string }[] }[];
            };
            return data.at(0);
          });
          const answer = Object.fromEntries(form.fields.map(({ key }) => [key, value]));
          await api('POST', `${session}/form/${form.id}/reply`, '-d', JSON.stringify({ answer }));
        },
        interrupt: () => api('session.interrupt', '--param', `sessionID=${sessionID}`),
        /** Waits for a request that asks the user about `command`, and returns its ID. */
        asked: (command: string) =>
          until(async () => (await pending()).find(({ resources }) => resources.includes(command))?.id),
        reject: (requestID: string, message?: string) =>
          api(
            'POST',
            `${session}/permission/${requestID}/reply`,
            '-d',
            JSON.stringify({ decision: 'reject', message }),
          ),
      };
    },
  };
};
