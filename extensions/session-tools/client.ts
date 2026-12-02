import type { SessionInfo } from '@opencode/client';
import type { Plugin } from '@opencode/plugin/tui';
import { type Entry, PanelError, clean, historyLimit } from './model.ts';
import { type MenuItem, dialogNavigation } from '../tui/navigation.ts';

type Context = Plugin.Context;
const requestTimeout = 15_000;

export interface Snapshot {
  session: SessionInfo;
  entries: Entry[];
  current: Set<string>;
  limited: boolean;
}

export function currentSession(context: Context): string {
  const route = context.ui.router.current();
  if (route.type !== 'session') {
    throw new PanelError('Open a session before using this panel.');
  }
  return route.sessionID;
}

export async function snapshot(context: Context, sessionID: string): Promise<Snapshot> {
  const options = { signal: AbortSignal.timeout(requestTimeout) };
  try {
    const [session, history, current] = await Promise.all([
      context.client.session.get({ sessionID }, options),
      context.client.message.list({ sessionID, limit: historyLimit, order: 'desc' }, options),
      context.client.session.context({ sessionID }, options),
    ]);
    return {
      session,
      entries: history.data,
      current: new Set(current.map((entry) => entry.id)),
      limited: history.data.length >= historyLimit,
    };
  } catch {
    throw new PanelError('Could not read this session. It may have been deleted or the server is unavailable.');
  }
}

export function ui(context: Context) {
  const navigation = dialogNavigation(context);
  const run = (action: () => void | Promise<void>) =>
    Promise.resolve()
      .then(action)
      .catch((error: unknown) => {
        try {
          context.ui.toast.show({
            title: 'Session tools',
            variant: 'error',
            message:
              error instanceof PanelError
                ? error.message
                : 'Could not complete the action. Check the session and server connection, then retry.',
            duration: 6000,
          });
        } catch {
          // Notifications are best effort. A UI failure must not reject a host callback.
        }
      });
  const alert = (title: string, message: string) => navigation.alert(title, clean(message, 30_000));
  const value = async (title: string, message: string) => {
    const active = navigation.current();
    const { valueViewer } = await import('../tui/value-view.ts');
    const show = await valueViewer(context);
    if (active()) {
      await show(title, message);
    }
  };
  /** Closes the open views and starts the action as a new root view. */
  const restart = (action: () => Promise<void>) => {
    navigation.reset();
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- run reports action failures through the UI.
    void run(action);
  };
  const command = (id: string, title: string, slashName: string, group: string, action: () => Promise<void>) => {
    context.keymap.layer(() => ({
      commands: [{ id, title, group, palette: true, slash: { name: slashName }, run: () => restart(action) }],
    }));
  };
  return { run, restart, menu: navigation.menu, alert, value, command, navigation };
}

export type { MenuItem };

export function historyNote(value: Snapshot): string {
  return value.limited ? `Recent ${historyLimit} messages; older evidence is not loaded.` : 'Loaded session history.';
}
