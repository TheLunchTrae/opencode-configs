import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentInfo, ConfigEntry } from '@opencode/client';
import { type Entry, clean, configFacts, contextRecords, lastAssistant } from '../extensions/session-tools/model.ts';
import configPlugin from '../plugins/effective-config/tui.ts';
import contextPlugin from '../plugins/context-inspector/tui.ts';
import { fakeTui, setupTui } from './tui-context.ts';

const tokens = { input: 10, output: 2, reasoning: 0, cache: { read: 5, write: 0 } };

const assistant = (created: number, content: unknown[] = [], fields: Record<string, unknown> = {}): Entry =>
  ({
    id: `message-${created}`,
    type: 'assistant',
    agent: 'lead',
    model: { providerID: 'fixture', id: 'alpha' },
    time: { created, completed: created + 1 },
    tokens,
    content,
    ...fields,
  }) as Entry;

const tool = (name: string, status: string, input: Record<string, unknown>) => ({
  type: 'tool',
  id: `call-${name}-${status}`,
  name,
  state: { status, input, content: [{ type: 'text', text: 'output' }] },
  time: { created: 1 },
});

test('context records require actual attachments and completed tool evidence', () => {
  const entries = [
    {
      id: 'message-0',
      type: 'user',
      time: { created: 0 },
      text: 'Review this',
      files: [{ name: 'input.ts', mime: 'text/plain', data: '', source: {} }],
      skills: [{ id: 'skill-a', name: 'checkpoint' }],
    } as unknown as Entry,
    assistant(1, [
      tool('read', 'completed', { path: 'read.ts' }),
      tool('read', 'error', { path: 'failed.ts' }),
      tool('skill', 'completed', { name: 'refine' }),
      tool('skill', 'running', { name: 'not-loaded' }),
    ]),
    { id: 'message-2', type: 'skill', time: { created: 2 }, skill: 'skill-b', name: 'commit', text: '' } as Entry,
    {
      id: 'message-3',
      type: 'compaction',
      time: { created: 3 },
      status: 'completed',
      reason: 'auto',
      summary: 'Summary',
    } as Entry,
  ];
  const records = contextRecords(entries, new Set(['message-1', 'message-3']));
  assert.deepEqual(
    records.filter((item) => item.kind === 'file').map((item) => item.label),
    ['input.ts', 'read.ts'],
  );
  assert.deepEqual(
    records.filter((item) => item.kind === 'skill').map((item) => item.label),
    ['checkpoint', 'refine', 'commit'],
  );
  const compaction = records.find((item) => item.kind === 'compaction');
  assert.equal(compaction?.label, 'Automatic compaction completed');
  assert.match(compaction.evidence, /; in current context$/);
  assert.match(records.find((item) => item.label === 'input.ts')!.evidence, /; not in current context$/);
  assert.match(records.find((item) => item.label === 'read.ts')!.evidence, /; in current context$/);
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
    assistant(1, [], { agent: 'reviewer', model: { providerID: 'fixture', id: 'older' } }),
    assistant(3, [], { agent: 'other', model: { providerID: 'fixture', id: 'unrelated' } }),
    assistant(2, [], { agent: 'reviewer', model: { providerID: 'fixture', id: 'observed', variant: 'low' } }),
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

test('config and context register commands and open menus with completed-request usage', async (t) => {
  const client = {
    agent: { list: async () => ({ data: [{ id: 'lead', name: 'Lead', mode: 'primary', permissions: [] }] }) },
    config: {
      get: async () => [{ type: 'document', path: '/project/opencode.json', info: { model: 'fixture/default' } }],
    },
    mcp: { list: async () => ({ data: [] }) },
    session: {
      get: async () => ({ id: 'session-a' }),
      context: async () => [assistant(1)],
    },
    message: {
      list: async () => ({
        data: [assistant(1), assistant(2, [], { time: { created: 2 }, tokens: { ...tokens, input: 0 } })],
        cursor: {},
      }),
    },
  };
  const tui = fakeTui({ client, route: { type: 'session', sessionID: 'session-a' } });
  const cleanups = [await setupTui(configPlugin, tui), await setupTui(contextPlugin, tui)];
  t.after(() => Promise.all(cleanups.map((cleanup) => cleanup())));
  assert.deepEqual([...tui.commands.keys()], ['effective-config.open', 'context-inspector.open']);
  assert.deepEqual(
    [...tui.commands.values()].map((command) => command.slash?.name),
    ['inspect-config', 'inspect-context'],
  );

  void tui.run('effective-config.open');
  const config = await tui.waitFor((dialog) => dialog.options.title === 'Effective config: agent');
  assert.equal(config.options.options?.[0]?.title, 'Lead');

  void tui.run('context-inspector.open');
  const inspector = await tui.waitFor((dialog) => dialog.options.title === 'Context inspector');
  assert.match(JSON.stringify(inspector.options.options?.[0]), /10 input/);
  assert.deepEqual(tui.toasts, []);
});

test('the context inspector reports a missing session route without opening a menu', async (t) => {
  const tui = fakeTui();
  t.after(await setupTui(contextPlugin, tui));
  await tui.run('context-inspector.open');
  for (let attempt = 0; attempt < 50 && tui.toasts.length === 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(tui.toasts[0]?.message, 'Open a session before using this panel.');
  assert.equal(tui.open, undefined);
});
