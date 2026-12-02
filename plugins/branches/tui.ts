import { Plugin } from '@opencode/plugin/tui';
import { type MenuItem, dialogNavigation } from '../../extensions/tui/navigation.ts';
import {
  type BranchAction,
  BranchError,
  BranchRepository,
  type BranchSnapshot,
} from '../../extensions/branches/git.ts';
import { activity, localDirectory } from '../../extensions/branches/state.ts';

function actionLabel(action: BranchAction): string {
  const branch = 'branch' in action ? ` ${action.branch}` : '';
  const name = 'name' in action ? ` → ${action.name}` : '';
  const remote = 'remote' in action ? ` ${action.remote}` : '';
  return `${action.kind}${branch}${name}${remote}`;
}

export default Plugin.define({
  id: 'branches',
  setup(context) {
    const controller = new AbortController();
    const report = (error: unknown) => {
      if (controller.signal.aborted) {
        return;
      }
      context.ui.toast.show({
        title: 'Branches',
        variant: 'error',
        message:
          error instanceof BranchError
            ? error.message
            : 'Could not read repository or server state. Refresh and retry.',
      });
    };
    // A failed action reports the error and returns to the menu that started it.
    const view = dialogNavigation(context, report);
    let running = false;
    let repository: BranchRepository | undefined;

    const run = (action: () => Promise<void>) => action().catch(report);
    const restart = (action: () => Promise<void>) => {
      view.reset();
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- run reports action failures in a toast.
      void run(action);
    };

    const confirm = async (action: BranchAction, state: BranchSnapshot) => {
      const active = view.current();
      const directory = await localDirectory(context, controller.signal);
      const warning = await activity(context, directory, controller.signal);
      if (!active() || repository === undefined) {
        return;
      }
      const label = actionLabel(action);
      const choice = await view.select({
        title: `Confirm: ${label}`,
        current: 'cancel',
        options: [
          { title: 'Cancel', value: 'cancel', description: 'Leave the repository unchanged' },
          { title: warning, value: 'activity', disabled: true },
          {
            title: 'Other OpenCode servers and processes cannot be detected. Sessions are never stopped.',
            value: 'limits',
            disabled: true,
          },
          {
            title: state.dirty ? 'Uncommitted changes exist. Git must preserve them.' : 'Working tree is clean.',
            value: 'dirty',
            disabled: true,
          },
          {
            title: 'Switching branches does not reset agent context. Reorient or start a new session.',
            value: 'context',
            disabled: true,
          },
          {
            title: `Continue: ${label}`,
            value: 'continue',
            description: 'No automatic stash, discard, force, or conflict resolution',
          },
        ],
      });
      if (choice !== 'continue' || running || !active()) {
        return;
      }
      running = true;
      try {
        if ((await localDirectory(context, controller.signal)) !== directory) {
          throw new BranchError('Project changed. Open /branches again.');
        }
        if ((await activity(context, directory, controller.signal)) !== warning) {
          throw new BranchError('Agent activity changed. Confirm again.');
        }
        if (!active()) {
          return;
        }
        context.ui.toast.show({ title: 'Branches', message: `Running ${action.kind}…`, variant: 'info' });
        try {
          await repository.execute(action, state, active);
        } finally {
          running = false;
          if (!controller.signal.aborted) {
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- Confirmation runs after the panel is registered.
            restart(open);
          }
        }
        context.ui.toast.show({
          title: 'Branches',
          message: 'Git operation completed. Repository state refreshed.',
          variant: 'success',
        });
      } finally {
        running = false;
      }
    };

    const confirmName = async (title: string, action: (name: string) => BranchAction, state: BranchSnapshot) => {
      const name = await view.prompt(title);
      if (name !== undefined) {
        await confirm(action(name), state);
      }
    };

    const branchMenu = (state: BranchSnapshot, branch: BranchSnapshot['branches'][number]) => {
      const merge: MenuItem = {
        title: `Merge into ${state.current}`,
        value: 'merge',
        run: () => confirm({ kind: 'merge', branch: branch.remote ? branch.ref : branch.name }, state),
      };
      if (branch.remote) {
        return view.menu(branch.name, [
          {
            title: 'Create local tracking branch',
            value: 'track',
            run: () =>
              confirmName(
                `Track ${branch.name}: local branch name`,
                (name) => ({ kind: 'create', name, start: branch.ref }),
                state,
              ),
          },
          merge,
        ]);
      }
      return view.menu(branch.name, [
        { title: 'Switch', value: 'switch', run: () => confirm({ kind: 'switch', branch: branch.name }, state) },
        {
          title: 'Rename',
          value: 'rename',
          run: () => confirmName('New branch name', (name) => ({ kind: 'rename', branch: branch.name, name }), state),
        },
        {
          title: 'Delete (merged branches only)',
          value: 'delete',
          run: () => confirm({ kind: 'delete', branch: branch.name }, state),
        },
        merge,
      ]);
    };

    const open = async (): Promise<void> => {
      if (running) {
        throw new BranchError('A branch operation is still running. Retry when it finishes.');
      }
      const active = view.current();
      const directory = await localDirectory(context, controller.signal);
      repository = new BranchRepository(directory, controller.signal);
      const state = await repository.snapshot();
      if (!active()) {
        return;
      }
      const status = [
        state.current,
        state.dirty ? 'dirty' : 'clean',
        ...(state.conflicts > 0 ? [`${state.conflicts} conflict(s)`] : []),
        ...(state.operation ? ['Git operation in progress'] : []),
      ];
      await view.menu(
        `Branches: ${status.join(' · ')}`,
        [
          ...state.branches.map((branch) => ({
            title: `${!branch.remote && branch.name === state.current ? '* ' : ''}${branch.name}`,
            value: branch.ref,
            category: branch.remote ? 'Remote' : 'Local',
            description: [
              branch.upstream,
              branch.tracking,
              branch.worktree !== '' ? `checked out: ${branch.worktree}` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            run: () => branchMenu(state, branch),
          })),
          {
            title: 'Create branch from current HEAD',
            value: 'create',
            category: 'Actions',
            run: () => confirmName('New branch name', (name) => ({ kind: 'create', name }), state),
          },
          {
            title: 'Fetch a remote',
            value: 'fetch',
            category: 'Actions',
            run: () =>
              view.menu(
                'Fetch remote',
                state.remotes.map((remote) => ({
                  title: remote,
                  value: remote,
                  run: () => confirm({ kind: 'fetch', remote }, state),
                })),
              ),
          },
          {
            title: 'Pull current upstream (fast-forward only)',
            value: 'pull',
            category: 'Actions',
            run: () => confirm({ kind: 'pull' }, state),
          },
          { title: 'Refresh', value: 'refresh', category: 'Actions', run: () => restart(open) },
        ],
        'Search branches or actions…',
        active,
      );
    };

    context.keymap.layer(() => ({
      commands: [
        {
          id: 'branches.open',
          title: 'Manage Git branches',
          group: 'Git',
          palette: true,
          slash: { name: 'branches' },
          run: () => restart(open),
        },
      ],
    }));
    return () => {
      controller.abort();
      view.dispose();
    };
  },
});
