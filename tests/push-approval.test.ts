import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import plugin from '../plugins/push-approval.ts';
import { setupPlugin } from './plugin-context.ts';

interface GenerateInput {
  readonly model: { readonly providerID: string; readonly id: string };
  readonly prompt: string;
}

/** Sets up the plugin with a judging model that gives `answer`, and records each request to that model. */
const setup = async (answer: string | (() => Promise<{ text: string }>) = 'yes', parentID?: string) => {
  const requests: GenerateInput[] = [];
  const { run } = await setupPlugin(plugin, '/project', {
    session: { get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID }) },
    experimental: {
      generate: {
        text: async (input: GenerateInput) => {
          requests.push(input);
          return typeof answer === 'string' ? { text: answer } : answer();
        },
      },
    },
  });
  return {
    requests,
    say: (text: string, sessionID = 'session') => run('session.prompt', { sessionID, prompt: { text } }),
    evaluate: async (resources: string[], { action = 'shell', effect = 'ask', sessionID = 'session' } = {}) =>
      (await run('permission.evaluate', { sessionID, action, resources, effect })).effect,
  };
};

describe('push-approval plugin', () => {
  afterEach(() => {
    delete process.env.OPENCODE_PUSH_APPROVAL;
  });

  it('allows a push that the model says the user requested', async () => {
    const { say, evaluate, requests } = await setup();
    await say('Fix the parser.');
    await say('commit/push');
    assert.equal(await evaluate(['git push origin topic']), 'allow');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].model, { providerID: 'anthropic', id: 'claude-haiku-5-5' });
    assert.ok(requests[0].prompt.includes('["Fix the parser.","commit/push"]'));
    assert.ok(requests[0].prompt.includes('"git push origin topic"'));
  });

  it('keeps the prompt for every answer other than yes', async () => {
    for (const answer of ['no', 'No.', '', 'yes, but check first', 'yes\nno', 'The user said yes']) {
      const { say, evaluate } = await setup(answer);
      await say('commit');
      assert.equal(await evaluate(['git push']), 'ask', answer);
    }
  });

  it('keeps the prompt when the model request fails', async () => {
    const { say, evaluate } = await setup(() => Promise.reject(new Error('unavailable')));
    await say('commit/push');
    assert.equal(await evaluate(['git push']), 'ask');
  });

  it('keeps the prompt when the model does not answer in time', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { say, evaluate } = await setup(() => new Promise(() => {}));
    await say('commit/push');
    const effect = evaluate(['git push']);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    assert.equal(await effect, 'ask');
  });

  it('uses each message for one push only', async () => {
    const { say, evaluate, requests } = await setup();
    await say('commit/push');
    assert.deepEqual(await Promise.all([evaluate(['git push']), evaluate(['git push'])]), ['allow', 'ask']);
    assert.equal(await evaluate(['git push']), 'ask');
    assert.equal(requests.length, 1);
    await say('push again');
    assert.equal(await evaluate(['git push']), 'allow');
    assert.ok(!requests[1].prompt.includes('["commit/push"'));
  });

  it('does not share messages between sessions', async () => {
    const { say, evaluate } = await setup();
    await say('commit/push', 'first');
    assert.equal(await evaluate(['git push'], { sessionID: 'second' }), 'ask');
  });

  it('ignores prompts of child sessions, which an agent writes', async () => {
    const { say, evaluate, requests } = await setup('yes', 'parent');
    await say('Commit and push.');
    assert.equal(await evaluate(['git push']), 'ask');
    assert.equal(requests.length, 0);
  });

  it('accepts plain pushes, alone or with commit commands', async () => {
    for (const resources of [
      ['git push'],
      ['git push 2>&1'],
      ['git push origin'],
      ['git push -u origin HEAD'],
      ['git push --set-upstream origin feature/a-b.c'],
      ['git add -A', 'git commit -m "Fix parser"', 'git push -u origin topic 2>&1', 'tail -5'],
    ]) {
      const { say, evaluate } = await setup();
      await say('commit/push');
      assert.equal(await evaluate(resources), 'allow', resources.join(' && '));
    }
  });

  it('never asks the model about other pushes or commands', async () => {
    for (const resources of [
      ['git push --force'],
      ['git push -f origin topic'],
      ['git push --force-with-lease'],
      ['git push origin +topic'],
      ['git push origin :topic'],
      ['git push origin topic:main'],
      ['git push --delete origin topic'],
      ['git push -d origin topic'],
      ['git push --mirror'],
      ['git push --all'],
      ['git push --tags'],
      ['git push --no-verify'],
      ['git push -uf origin topic'],
      ['git push origin topic other'],
      ['git push https://example.com/repo.git'],
      ['git push ../other'],
      ['git push origin $BRANCH'],
      ['git push origin $(cat name)', 'cat name'],
      ['git push > out.txt'],
      ['git -C ../other push'],
      ['git push', 'git push other'],
      ['git push', 'rm -r build'],
      ['git push', 'git reset HEAD~1'],
      ['gh pr create'],
      ['docker push image'],
      [],
    ]) {
      const { say, evaluate, requests } = await setup();
      await say('commit/push');
      assert.equal(await evaluate(resources), 'ask', resources.join(' && '));
      assert.equal(requests.length, 0, resources.join(' && '));
    }
  });

  it('leaves settled effects and other actions unchanged', async () => {
    const { say, evaluate, requests } = await setup();
    await say('commit/push');
    assert.equal(await evaluate(['git push'], { effect: 'deny' }), 'deny');
    assert.equal(await evaluate(['git push'], { effect: 'allow' }), 'allow');
    assert.equal(await evaluate(['git push'], { action: 'edit' }), 'ask');
    assert.equal(requests.length, 0);
  });

  it('reads the model or off from OPENCODE_PUSH_APPROVAL', async () => {
    const { say, evaluate, requests } = await setup();
    process.env.OPENCODE_PUSH_APPROVAL = 'openrouter/vendor/small';
    await say('commit/push');
    assert.equal(await evaluate(['git push']), 'allow');
    assert.deepEqual(requests[0].model, { providerID: 'openrouter', id: 'vendor/small' });
    process.env.OPENCODE_PUSH_APPROVAL = 'off';
    await say('commit/push');
    assert.equal(await evaluate(['git push']), 'ask');
    assert.equal(requests.length, 1);
  });
});
