import type { Plugin } from '@opencode/plugin/tui';
import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { BranchError, BranchRepository } from './git.ts';

type Context = Plugin.Context;
const requestTimeout = 10_000;
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const activityUnavailable = 'Activity unavailable. An agent could still be working.';

/** Ends a server request after the timeout, or earlier when the plugin ends. */
const requestSignal = (signal?: AbortSignal) =>
  signal === undefined
    ? AbortSignal.timeout(requestTimeout)
    : AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]);

/**
 * Returns true when the server reports this host name and listens only on loopback addresses. A server that does not
 * report a host name is not local, because a forwarded port can make a remote server look like a loopback server.
 */
export function localServer(info: { hostname?: string; urls: readonly string[] }, localHostname = hostname()) {
  return (
    info.hostname === localHostname &&
    info.urls.length > 0 &&
    info.urls.every((url) => URL.canParse(url) && loopbackHosts.has(new URL(url).hostname))
  );
}

/**
 * Returns the worktree directory when the server is local and its project location is the directory where this
 * terminal started. The working directory of this process is the only value that does not come from the server.
 */
export async function localDirectory(
  context: Context,
  signal?: AbortSignal,
  workingDirectory = process.cwd(),
): Promise<string> {
  const options = { signal: requestSignal(signal) };
  const location = context.location ?? context.data.location.default();
  if (location.workspaceID !== undefined) {
    throw new BranchError('/branches does not support workspaces. Open OpenCode in the worktree root.');
  }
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
  const launched = await realpath(workingDirectory).catch(() => undefined);
  if (directory !== launched || directory !== (await realpath(location.directory).catch(() => undefined))) {
    throw new BranchError('Project location changed. Open OpenCode in the worktree root.');
  }
  return directory;
}

export async function activity(context: Context, directory: string, signal?: AbortSignal): Promise<string> {
  try {
    const options = { signal: requestSignal(signal) };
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
