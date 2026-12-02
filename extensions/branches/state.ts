import type { Plugin } from '@opencode/plugin/tui';
import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { BranchError, BranchRepository } from './git.ts';

type Context = Plugin.Context;
const requestTimeout = 10_000;
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const activityUnavailable = 'Activity unavailable. An agent could still be working.';

/** Returns true when the server runs on this machine and listens only on loopback addresses. */
export function localServer(info: { hostname?: string; urls: readonly string[] }, localHostname = hostname()) {
  return (
    (info.hostname === undefined || info.hostname === localHostname) &&
    info.urls.length > 0 &&
    info.urls.every((url) => URL.canParse(url) && loopbackHosts.has(new URL(url).hostname))
  );
}

export async function localDirectory(context: Context): Promise<string> {
  const options = { signal: AbortSignal.timeout(requestTimeout) };
  const location = context.location ?? context.data.location.default();
  const [server, resolved] = await Promise.all([
    context.client.server.info(options),
    context.client.location.get({ location: { directory: location.directory } }, options),
  ]).catch(() => {
    throw new BranchError('Could not read the OpenCode server location. Refresh and retry.');
  });
  if (!localServer(server)) {
    throw new BranchError('/branches requires a local OpenCode server. Remote servers are not supported.');
  }
  const directory = await realpath(resolved.directory).catch(() => {
    throw new BranchError('Project location is not available on this machine.');
  });
  if (directory !== (await realpath(location.directory))) {
    throw new BranchError('Project location changed. Open OpenCode in the worktree root.');
  }
  return directory;
}

export async function activity(context: Context, directory: string): Promise<string> {
  try {
    const options = { signal: AbortSignal.timeout(requestTimeout) };
    const input = { location: { directory } };
    const [running, permissions, forms] = await Promise.all([
      context.client.session.active(options),
      context.client.permission.request.list(input, options),
      context.client.form.list(input, options),
    ]);
    const ids = new Set([
      ...Object.keys(running),
      ...permissions.data.map((item) => item.sessionID),
      ...forms.data.map((item) => item.sessionID),
    ]);
    let active = 0;
    for (const sessionID of ids) {
      const session = await context.client.session.get({ sessionID }, options);
      const sessionDirectory = await realpath(session.location.directory);
      const within = relative(directory, sessionDirectory);
      if (within === '..' || within.startsWith('../') || within.startsWith('..\\') || isAbsolute(within)) {
        continue;
      }
      if ((await new BranchRepository(sessionDirectory, options.signal).root()) === directory) {
        active++;
      }
    }
    return active > 0
      ? `${active} active or waiting session(s) in this worktree. Wait for them to finish.`
      : 'No active sessions reported for this worktree.';
  } catch {
    return activityUnavailable;
  }
}
