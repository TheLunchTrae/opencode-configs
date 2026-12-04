import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activity, localDirectory, localServer } from '../extensions/branches/state.ts';
import { fakeTui } from './tui-context.ts';

function fixture() {
  const directory = process.cwd();
  const running: Record<string, { type: 'running' }> = {};
  const permissions: { sessionID: string }[] = [];
  const forms: { sessionID: string }[] = [];
  const directories: Record<string, string> = {};
  const connection = { offline: false };
  const server: { hostname?: string; urls: string[] } = { hostname: hostname(), urls: ['http://127.0.0.1:4096'] };
  const client = {
    server: { info: async () => server },
    location: { get: async () => ({ directory }) },
    session: {
      active: async () => {
        if (connection.offline) {
          throw new Error('offline');
        }
        return running;
      },
      get: async ({ sessionID }: { sessionID: string }) => ({
        location: { directory: directories[sessionID] ?? directory },
      }),
    },
    permission: { request: { list: async () => ({ data: permissions }) } },
    form: { list: async () => ({ data: forms }) },
  };
  const { context } = fakeTui({ client, directory });
  const location = context.location as { directory: string; workspaceID?: string };
  return { context, location, running, permissions, forms, directories, connection, server };
}

test('a server is local only on this host and loopback addresses', () => {
  assert.equal(localServer({ hostname: 'host-a', urls: ['http://127.0.0.1:4096'] }, 'host-a'), true);
  assert.equal(
    localServer({ hostname: 'host-a', urls: ['http://localhost:4096', 'http://[::1]:4096'] }, 'host-a'),
    true,
  );
  assert.equal(localServer({ urls: ['http://127.0.0.1:4096'] }, 'host-a'), false);
  assert.equal(localServer({ hostname: 'host-b', urls: ['http://127.0.0.1:4096'] }, 'host-a'), false);
  assert.equal(localServer({ hostname: 'host-a', urls: ['https://remote.example'] }, 'host-a'), false);
  assert.equal(localServer({ hostname: 'host-a', urls: ['http://127.0.0.1:1', 'http://10.0.0.2:1'] }, 'host-a'), false);
  assert.equal(localServer({ hostname: 'host-a', urls: [] }, 'host-a'), false);
  assert.equal(localServer({ hostname: 'host-a', urls: ['not a url'] }, 'host-a'), false);
});

test('local guard rejects remote servers even when their directory matches', async () => {
  const { context, server } = fixture();
  assert.equal(await localDirectory(context), await realpath(process.cwd()));
  server.urls = ['https://remote.example'];
  await assert.rejects(localDirectory(context), /requires a local OpenCode server/);
});

test('local guard requires the server project to be the launch directory and not a workspace', async () => {
  const { context, location } = fixture();
  await assert.rejects(localDirectory(context, undefined, join(process.cwd(), 'tests')), /Project location changed/);
  await assert.rejects(localDirectory(context, undefined, '/missing-launch-directory'), /Project location changed/);
  location.workspaceID = 'workspace-a';
  await assert.rejects(localDirectory(context), /does not support workspaces/);
});

test('activity includes child folders and pending requests, excluding other directories', async () => {
  const { context, running, permissions, forms, directories } = fixture();
  running.child = { type: 'running' };
  directories.child = join(process.cwd(), 'extensions');
  running.other = { type: 'running' };
  directories.other = '/tmp';
  permissions.push({ sessionID: 'permission' });
  forms.push({ sessionID: 'question' });
  assert.match(await activity(context, await realpath(process.cwd())), /^3 active/);
});

test('activity failures explicitly report uncertainty instead of idle', async () => {
  const { context, connection } = fixture();
  connection.offline = true;
  assert.match(await activity(context, process.cwd()), /unavailable/);
});
