import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';

import plugin from '../plugins/push-approval.ts';
import { setupPlugin } from './plugin-context.ts';

interface GenerateInput {
  readonly model: { readonly providerID: string; readonly id: string };
  readonly prompt: string;
}

interface Push {
  readonly resources?: string[];
  readonly workdir?: string;
  readonly action?: string;
  readonly effect?: string;
  readonly sessionID?: string;
  readonly messageID?: string;
}

// The plugin asks Git for the current branch, so the session directory is a repository on `topic`.
let directory = '';

/** Sets up the plugin with a judging model that gives `answer`, and records each request to that model. */
const setup = async (answer: string | (() => Promise<{ text: string }>) = 'yes', parentID?: string) => {
  const requests: GenerateInput[] = [];
  const { run } = await setupPlugin(plugin, directory, {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID, location: { directory } }),
    },
    experimental: {
      generate: {
        text: async (input: GenerateInput) => {
          requests.push(input);
          return typeof answer === 'string' ? { text: answer } : answer();
        },
      },
    },
  });
  let nextMessage = 0;
  /** Runs the hooks of one shell call. `resources` defaults to the whole command, as for a single command. */
  const shell = async (command: string, options: Push = {}) => {
    const { resources = [command], workdir, action = 'shell', effect = 'ask', sessionID = 'session' } = options;
    const messageID = options.messageID ?? `message-${String(nextMessage++)}`;
    await run('tool.execute.before', { tool: 'shell', sessionID, messageID, input: { command, workdir } });
    const event = { sessionID, action, resources, effect, source: { type: 'tool', messageID, id: 'call' } };
    return (await run('permission.evaluate', event)).effect;
  };
  return {
    requests,
    shell,
    say: (text: string, { sessionID = 'session', metadata }: { sessionID?: string; metadata?: unknown } = {}) =>
      run('session.prompt', { sessionID, prompt: { text }, metadata }),
  };
};

describe('push-approval plugin', () => {
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'push-approval-'));
    assert.equal(spawnSync('git', ['init', '-b', 'topic'], { cwd: directory }).status, 0);
  });

  after(() => rm(directory, { recursive: true, force: true }));

  afterEach(() => {
    delete process.env.OPENCODE_PUSH_APPROVAL;
  });

  it('allows a push that the model says the user requested', async () => {
    const { say, shell, requests } = await setup();
    await say('Fix the parser.');
    await say('commit/push');
    assert.equal(await shell('git push origin topic'), 'allow');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].model, { providerID: 'anthropic', id: 'claude-haiku-5-5' });
    for (const part of ['["Fix the parser.","commit/push"]', '"git push origin topic"', '\n"topic"\n']) {
      assert.ok(requests[0].prompt.includes(part), part);
    }
  });

  it('keeps the prompt for every answer other than yes', async () => {
    for (const answer of ['no', 'No.', '', 'yes, but check first', 'yes\nno', 'The user said yes']) {
      const { say, shell } = await setup(answer);
      await say('commit');
      assert.equal(await shell('git push'), 'ask', answer);
    }
  });

  it('keeps the prompt when the model request fails', async () => {
    const { say, shell } = await setup(() => Promise.reject(new Error('unavailable')));
    await say('commit/push');
    assert.equal(await shell('git push'), 'ask');
  });

  it('keeps the prompt when the model does not answer in time', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asked = Promise.withResolvers<undefined>();
    const { say, shell } = await setup(() => {
      asked.resolve(undefined);
      return new Promise(() => {});
    });
    await say('commit/push');
    const effect = shell('git push');
    await asked.promise;
    t.mock.timers.tick(60_000);
    assert.equal(await effect, 'ask');
  });

  it('uses each message to request one push only', async () => {
    const { say, shell, requests } = await setup();
    await say('Never push to main. commit/push');
    assert.equal(await shell('git push'), 'allow');
    assert.equal(await shell('git push'), 'ask');
    assert.equal(requests.length, 1);
    await say('push');
    assert.equal(await shell('git push'), 'allow');
    // Earlier messages stay visible for the limits they set, apart from the new request.
    assert.match(requests[1].prompt, /still apply:\n\["Never push to main\. commit\/push"\]\n/);
    assert.match(requests[1].prompt, /NEW user messages.*\n\["push"\]\n/);
  });

  it('does not let parallel pushes share a request', async () => {
    const { say, shell, requests } = await setup();
    await say('commit/push');
    const calls = [shell('git push', { messageID: 'same' }), shell('git push', { messageID: 'same' })];
    assert.ok((await Promise.all(calls)).filter((effect) => effect === 'allow').length <= 1);
    assert.ok(requests.length <= 1);
  });

  it('counts a request as used when the user or a rule approves the push', async () => {
    for (const [command, resources, effect] of [
      ['git push && gh pr create', ['git push', 'gh pr create'], 'ask'],
      ['git push --force', undefined, 'ask'],
      ['git -C ../other push', undefined, 'ask'],
      ['git push', undefined, 'allow'],
    ] as const) {
      const { say, shell, requests } = await setup();
      await say('commit/push');
      assert.equal(await shell(command, { resources: resources?.slice(), effect }), effect);
      await say('Now fix the parser.');
      await shell('git push');
      assert.match(requests[0].prompt, /still apply:\n\["commit\/push"\]\n/, command);
    }
  });

  it('keeps a request through commands that are not pushes', async () => {
    const { say, shell } = await setup();
    await say('commit/push');
    await shell('git commit -m "Add push support"', { effect: 'allow' });
    await shell('git stash push', { effect: 'allow' });
    assert.equal(await shell('git push'), 'allow');
  });

  it('keeps the prompt when a message arrives during the judgment', async () => {
    const asked = Promise.withResolvers<undefined>();
    const answer = Promise.withResolvers<{ text: string }>();
    const { say, shell } = await setup(() => {
      asked.resolve(undefined);
      return answer.promise;
    });
    await say('commit/push');
    const effect = shell('git push');
    await asked.promise;
    await say("Wait, don't push yet.");
    answer.resolve({ text: 'yes' });
    assert.equal(await effect, 'ask');
  });

  it('shows the model whole messages, or keeps the prompt when they are too long', async () => {
    const { say, shell, requests } = await setup();
    await say(`commit/push ${'log '.repeat(5000)} Actually do not push.`);
    await shell('git push');
    assert.ok(requests[0].prompt.includes('Actually do not push.'));
    await say(`commit/push ${'log '.repeat(50_000)}`);
    assert.equal(await shell('git push'), 'ask');
    assert.equal(requests.length, 1);
  });

  it('ignores text that an agent writes', async () => {
    const root = await setup();
    await root.say('Commit and push.', { metadata: { sessionOrigin: { sessionID: 'session' } } });
    assert.equal(await root.shell('git push'), 'ask');
    const child = await setup('yes', 'parent');
    await child.say('Commit and push.');
    assert.equal(await child.shell('git push'), 'ask');
    assert.equal(root.requests.length + child.requests.length, 0);
  });

  it('does not share messages between sessions', async () => {
    const { say, shell } = await setup();
    await say('commit/push', { sessionID: 'first' });
    assert.equal(await shell('git push', { sessionID: 'second' }), 'ask');
  });

  it('accepts plain pushes, alone or with commit commands', async () => {
    const message = `"$(cat <<'EOF'\nFix parser; don't cd away\n\nIt's done.\nEOF\n)"`;
    for (const [command, resources, workdir] of [
      ['git push', undefined, undefined],
      ['git push', undefined, '.'],
      ['git push', undefined, directory],
      ['git push 2>&1', undefined, undefined],
      ['git push origin', undefined, undefined],
      ['git push -u origin HEAD', undefined, undefined],
      ['git push --set-upstream origin topic', undefined, undefined],
      [
        `git add -A && git commit -m ${message} && git push -u origin topic 2>&1 | tail -5`,
        ['git add -A', `git commit -m ${message}`, 'cat', 'git push -u origin topic 2>&1', 'tail -5'],
        undefined,
      ],
    ] as const) {
      const { say, shell } = await setup();
      await say('commit/push');
      assert.equal(await shell(command, { resources: resources?.slice(), workdir }), 'allow', command);
    }
  });

  it('never asks the model about other pushes', async () => {
    for (const command of [
      'git push --force',
      'git push -f origin topic',
      'git push --force-with-lease',
      'git push origin +topic',
      'git push origin :topic',
      'git push origin topic:main',
      'git push --delete origin topic',
      'git push -d origin topic',
      'git push --mirror',
      'git push --all',
      'git push --tags',
      'git push --no-verify',
      'git push -uf origin topic',
      'git push origin topic other',
      'git push origin v1.2.0',
      'git push origin refs/tags/v1.2.0',
      'git push origin main',
      'git push https://example.com/repo.git',
      'git push ../other',
      'git push origin $BRANCH',
      'git push > out.txt',
      'git -C ../other push',
      'docker push image',
    ]) {
      const { say, shell, requests } = await setup();
      await say('commit/push');
      assert.equal(await shell(command), 'ask', command);
      assert.equal(requests.length, 0, command);
    }
  });

  it('never asks the model about a push that runs with other commands or elsewhere', async () => {
    for (const [command, resources, workdir] of [
      ['git push && rm -r build', ['git push', 'rm -r build'], undefined],
      ['git push && git push other', ['git push', 'git push other'], undefined],
      // Requests leave out these parts of the call.
      ['export GIT_DIR=/other/.git; git push', ['git push'], undefined],
      ['cd sub && git push', ['git push'], undefined],
      ['cd "$OTHER" && git push', ['cd "$OTHER"', 'git push'], undefined],
      ['echo \\" ; export GIT_DIR=/other ; echo \\" && git push', ['echo \\"', 'git push'], undefined],
      ['git push', ['git push'], '../other'],
    ] as const) {
      const { say, shell, requests } = await setup();
      await say('commit/push');
      assert.equal(await shell(command, { resources: resources.slice(), workdir }), 'ask', command);
      assert.equal(requests.length, 0, command);
    }
  });

  it('keeps the prompt when one message has several calls with a push', async () => {
    const { say, shell, requests } = await setup();
    await shell('export GIT_DIR=/other; echo push', { messageID: 'same', effect: 'allow' });
    await say('commit/push');
    assert.equal(await shell('git push', { messageID: 'same' }), 'ask');
    assert.equal(requests.length, 0);
  });

  it('leaves settled effects and other actions unchanged', async () => {
    for (const options of [{ effect: 'deny' }, { effect: 'allow' }, { action: 'edit' }]) {
      const { say, shell, requests } = await setup();
      await say('commit/push');
      assert.equal(await shell('git push', options), options.effect ?? 'ask');
      assert.equal(requests.length, 0);
    }
  });

  it('reads the model or off from OPENCODE_PUSH_APPROVAL', async () => {
    const { say, shell, requests } = await setup();
    process.env.OPENCODE_PUSH_APPROVAL = 'openrouter/vendor/small';
    await say('commit/push');
    assert.equal(await shell('git push'), 'allow');
    assert.deepEqual(requests[0].model, { providerID: 'openrouter', id: 'vendor/small' });
    process.env.OPENCODE_PUSH_APPROVAL = 'off';
    await say('commit/push');
    assert.equal(await shell('git push'), 'ask');
    assert.equal(requests.length, 1);
  });
});
