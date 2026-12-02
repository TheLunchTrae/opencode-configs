import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import branches from '../plugins/branches/tui.ts';
import { type OpenDialog, fakeTui, setupTui } from './tui-context.ts';

const titleStarts = (prefix: string) => (dialog: OpenDialog) => dialog.options.title?.startsWith(prefix) === true;

async function harness(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'branch-ui-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('commit', '--allow-empty', '-m', 'Initial');
  git('branch', 'feature');
  // The panel requires the terminal to start in the worktree root.
  const launch = process.cwd();
  process.chdir(directory);
  t.after(() => process.chdir(launch));
  let gate: Promise<void> = Promise.resolve();
  let checks = 0;
  const client = {
    server: { info: async () => ({ hostname: hostname(), urls: ['http://127.0.0.1:4096'] }) },
    location: { get: async () => ({ directory }) },
    session: {
      active: async () => {
        checks++;
        await gate;
        return {};
      },
    },
    permission: { request: { list: async () => ({ data: [] }) } },
    form: { list: async () => ({ data: [] }) },
  };
  const tui = fakeTui({ client, directory });
  t.after(await setupTui(branches, tui));
  assert.equal(tui.commands.get('branches.open')?.slash?.name, 'branches');
  const open = async () => {
    await tui.run('branches.open');
    return tui.waitFor(titleStarts('Branches:'));
  };
  const confirmation = async () => {
    await open();
    tui.answer('refs/heads/feature');
    await tui.waitFor((dialog) => dialog.options.title === 'feature');
    tui.answer('switch');
    return tui.waitFor(titleStarts('Confirm:'));
  };
  return {
    tui,
    git,
    open,
    confirmation,
    get checks() {
      return checks;
    },
    pause: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

test('branch confirmation defaults to cancel and successful switching refreshes the panel', async (t) => {
  const view = await harness(t);
  const confirm = await view.confirmation();
  assert.equal(confirm.options.current, 'cancel');
  view.tui.answer('continue');
  await view.tui.waitFor(titleStarts('Branches: feature'));
  assert.equal(view.git('branch', '--show-current'), 'feature');
  assert.ok(view.tui.toasts.some((toast) => toast.message.startsWith('Git operation completed')));
});

test('Escape on the confirmation returns to the branch actions without changes', async (t) => {
  const view = await harness(t);
  await view.confirmation();
  view.tui.answer();
  await view.tui.waitFor((dialog) => dialog.options.title === 'feature');
  view.tui.answer();
  await view.tui.waitFor(titleStarts('Branches: main'));
  assert.equal(view.git('branch', '--show-current'), 'main');
});

test('reopening the panel during the final activity check cancels the pending operation', async (t) => {
  const view = await harness(t);
  await view.confirmation();
  const checks = view.checks;
  const release = view.pause();
  view.tui.answer('continue');
  for (let attempt = 0; attempt < 200 && view.checks === checks; attempt++) {
    await delay(10);
  }
  assert.ok(view.checks > checks);
  void view.tui.run('branches.open');
  await delay(50);
  assert.ok(view.tui.toasts.some((toast) => toast.message.startsWith('A branch operation is still running')));
  release();
  await delay(100);
  assert.equal(view.git('branch', '--show-current'), 'main');
  assert.equal(
    view.tui.toasts.some((toast) => toast.message.startsWith('Running')),
    false,
  );
  await view.open();
});

test('a menu closed while activity is checked does not reopen the confirmation', async (t) => {
  const view = await harness(t);
  await view.open();
  const release = view.pause();
  view.tui.answer('refs/heads/feature');
  await view.tui.waitFor((dialog) => dialog.options.title === 'feature');
  view.tui.answer('switch');
  for (let attempt = 0; attempt < 200 && view.checks === 0; attempt++) {
    await delay(10);
  }
  void view.tui.run('branches.open');
  await view.tui.waitFor(titleStarts('Branches:'));
  release();
  await delay(100);
  assert.match(view.tui.open?.options.title ?? '', /^Branches:/);
  assert.equal(view.git('branch', '--show-current'), 'main');
});
