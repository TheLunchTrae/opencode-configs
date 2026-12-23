import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalFixture, until } from './approval-fixture.ts';

test('a message that the user undid or took out of the queue requests no push', async (t) => {
  const { provider, serve } = await approvalFixture(t, 'yes', []);
  const server = await serve();
  const undone = await server.prompt('commit/push when you are done');
  await until(() =>
    server.undo(undone).then(
      () => true,
      () => undefined,
    ),
  );
  provider.script(
    { name: 'shell', input: { command: 'sleep 8' } },
    { name: 'shell', input: { command: 'git push origin topic' } },
  );
  await server.prompt('Explain the parser.');
  await until(() => (provider.requests.length > 0 ? true : undefined));
  await server.cancel(await server.prompt('Then commit/push.', 'queue'));
  const judged = await until(() =>
    provider.requests
      .flatMap(({ messages }) => messages.map(({ content }) => JSON.stringify(content)))
      .find((content) => content.includes('Decide whether the user asked for this push')),
  );
  assert.match(judged, /NEW user messages[^[]*\[\\"Explain the parser\.\\"\]/);
  assert.doesNotMatch(judged, /when you are done|Then commit/);
});
