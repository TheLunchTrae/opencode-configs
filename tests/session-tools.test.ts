import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentInfo, ConfigEntry } from '@opencode/client';
import { type Entry, clean, configFacts, lastAssistant } from '../extensions/session-tools/model.ts';
import configPlugin from '../plugins/effective-config/tui.ts';
import { fakeTui, setupTui } from './tui-context.ts';

const assistant = (created: number, fields: Record<string, unknown> = {}): Entry => ({
  id: `message-${created}`,
  type: 'assistant',
  agent: 'lead',
  model: { providerID: 'fixture', id: 'alpha' },
  time: { created, completed: created + 1 },
  tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 5, write: 0 } },
  content: [],
  ...fields,
});

test('config inspection separates documents, agent, and observed settings without exposing secrets', () => {
  const agent = {
    id: 'reviewer',
    name: 'Reviewer',
    model: { providerID: 'fixture', id: 'pinned', variant: 'high' },
    steps: 12,
    mode: 'subagent',
    hidden: false,
    permissions: [],
    request: {
      settings: { timeout: 30_000, apiKey: 'DO_NOT_DISPLAY' },
      headers: { 'X-Auth-Token': 'DO_NOT_DISPLAY', 'X-Trace': 'DO_NOT_DISPLAY' },
      body: {
        reasoningEffort: 'high',
        store: false,
        futureParameter: { budget: 0, labels: ['one', 'two'], optional: null, apiKey: 'DO_NOT_DISPLAY' },
        sessionToken: 'DO_NOT_DISPLAY',
      },
    },
  } as unknown as AgentInfo;
  const config = [
    { type: 'document', path: '/home/user/.config/opencode/opencode.jsonc', info: { model: 'fixture/global' } },
    {
      type: 'document',
      path: '/project/opencode.json',
      info: { model: { providerID: 'fixture', model: 'project' }, agents: { reviewer: { steps: 12 } } },
    },
    { type: 'directory', path: '/project/.opencode' },
  ] as ConfigEntry[];
  const facts = configFacts(agent, config, [
    assistant(1, { agent: 'reviewer', model: { providerID: 'fixture', id: 'older' } }),
    assistant(3, { agent: 'other', model: { providerID: 'fixture', id: 'unrelated' } }),
    assistant(2, { agent: 'reviewer', model: { providerID: 'fixture', id: 'observed', variant: 'low' } }),
  ]);
  const value = (label: string) => facts.find((item) => item.label === label)?.value;
  assert.equal(value('Agent model (server-resolved)'), 'fixture/pinned');
  assert.equal(value('Provider'), 'fixture');
  assert.equal(value('Model'), 'pinned');
  assert.equal(value('Configured variant'), 'high');
  assert.equal(value('Step limit'), '12');
  assert.equal(value('request.settings.timeout'), '30000');
  assert.equal(value('request.settings.apiKey'), '"[redacted]"');
  assert.equal(value('request.headers.X-Auth-Token'), '"[redacted]"');
  assert.equal(value('request.headers.X-Trace'), '"[redacted]"');
  assert.equal(value('request.body.reasoningEffort'), '"high"');
  assert.equal(value('request.body.store'), 'false');
  assert.deepEqual(JSON.parse(value('request.body.futureParameter')!), {
    budget: 0,
    labels: ['one', 'two'],
    optional: null,
    apiKey: '[redacted]',
  });
  assert.equal(value('request.body.sessionToken'), '"[redacted]"');
  assert.equal(value('Config document 1'), '/home/user/.config/opencode/opencode.jsonc\nmodel: fixture/global');
  assert.equal(value('Config document 2'), '/project/opencode.json\nmodel: fixture/project');
  assert.equal(value('Config document 3'), undefined);
  assert.equal(value('Agent defined in'), '/project/opencode.json');
  assert.equal(value('Last recorded model for this agent'), 'fixture/observed#low');
  assert.ok(!JSON.stringify(facts).includes('DO_NOT_DISPLAY'));
  assert.equal(lastAssistant([assistant(2), assistant(1)])?.id, 'message-2');
});

test('metadata sanitizer strips terminal controls and enforces the length limit', () => {
  assert.equal(clean('before\x1b]52;c;SECRET\x07\x1b[31mafter\x00'), 'beforeafter');
  assert.equal(clean('hello\nworld', 7), 'hello\nw');
});

const panelClient = (getSession: () => Promise<unknown>) => ({
  agent: { list: async () => ({ data: [{ id: 'lead', name: 'Lead', mode: 'primary', permissions: [] }] }) },
  config: {
    get: async () => [{ type: 'document', path: '/project/opencode.json', info: { model: 'fixture/default' } }],
  },
  mcp: { list: async () => ({ data: [] }) },
  session: { get: getSession },
  message: { list: async () => ({ data: [assistant(1)], cursor: {} }) },
});

test('the config panel registers its command and opens the agent menu', async (t) => {
  const client = panelClient(async () => ({ id: 'session-a' }));
  const tui = fakeTui({ client, route: { type: 'session', sessionID: 'session-a' } });
  t.after(await setupTui(configPlugin, tui));
  assert.deepEqual([...tui.commands.keys()], ['effective-config.open']);
  assert.deepEqual(
    [...tui.commands.values()].map((command) => command.slash?.name),
    ['inspect-config'],
  );

  void tui.run('effective-config.open');
  const config = await tui.waitFor((dialog) => dialog.options.title === 'Effective config: agent');
  assert.equal(config.options.options?.[0]?.title, 'Lead');
  assert.deepEqual(tui.toasts, []);
});

test('the config panel reports a session that it cannot read without opening a menu', async (t) => {
  const client = panelClient(() => Promise.reject(new Error('Not found')));
  const tui = fakeTui({ client, route: { type: 'session', sessionID: 'session-a' } });
  t.after(await setupTui(configPlugin, tui));
  await tui.run('effective-config.open');
  for (let attempt = 0; attempt < 50 && tui.toasts.length === 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    tui.toasts[0]?.message,
    'Could not read this session. It may have been deleted or the server is unavailable.',
  );
  assert.equal(tui.open, undefined);
});
