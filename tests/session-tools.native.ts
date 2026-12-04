import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeBinary } from './native-host.ts';
import { nativeFixture } from './native-session.ts';

const panels = ['effective-config', 'context-inspector', 'branches'];
const commands = ['effective-config.open', 'context-inspector.open', 'branches.open'];

// Waits for the panel commands, opens /branches, and records the reachable command IDs.
const auditPlugin = `import { writeFileSync } from 'node:fs';
export default {
  id: 'panel-audit',
  setup(context) {
    void (async () => {
      let ids = [];
      for (let attempt = 0; attempt < 200; attempt++) {
        ids = context.keymap.commands().map((command) => command.id).filter(Boolean);
        if (ids.includes('branches.open')) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      context.keymap.dispatch('branches.open');
      writeFileSync(process.env.PANEL_MARKER, JSON.stringify({ ids }));
    })();
  },
};
`;

test(
  'native TUI loads the session inspection and branch panels from plugin folders',
  { timeout: 120_000 },
  async (t) => {
    if (process.platform !== 'linux' || spawnSync('script', ['--version']).status !== 0) {
      t.skip('Native TUI smoke test requires Linux util-linux script');
      return;
    }
    const fixture = await nativeFixture(panels, 'http://127.0.0.1:9/v1');
    t.after(() => fixture.dispose());
    const audit = join(fixture.root, 'config', 'opencode', 'plugins', 'panel-audit');
    await mkdir(audit);
    await writeFile(join(audit, 'tui.js'), auditPlugin);
    assert.equal(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: fixture.project }).status, 0);
    const marker = join(fixture.root, 'panels.json');
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const child = spawn('script', ['-q', '-c', `${quote(nativeBinary())} --standalone`, '/dev/null'], {
      cwd: fixture.project,
      env: { ...fixture.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'C.UTF-8', PANEL_MARKER: marker },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const running = () => child.exitCode === null && child.signalCode === null;
    let screen = '';
    child.stdout.on('data', (data: Buffer) => (screen += data.toString()));
    child.stderr.on('data', (data: Buffer) => (screen += data.toString()));
    try {
      let ids: string[] | undefined;
      for (let attempt = 0; attempt < 600 && running() && ids === undefined; attempt++) {
        ids = await readFile(marker, 'utf8').then(
          (text) => (JSON.parse(text) as { ids: string[] }).ids,
          () => undefined,
        );
        await delay(100);
      }
      assert.ok(ids !== undefined, `The native TUI did not load the audit plugin:\n${screen}`);
      assert.deepEqual(
        commands.filter((id) => ids.includes(id)),
        commands,
      );
      const title = 'Branches: main · clean';
      for (let attempt = 0; attempt < 100 && !screen.includes(title); attempt++) {
        await delay(100);
      }
      assert.ok(screen.includes(title), `/branches did not open:\n${screen.slice(-4000)}`);
    } finally {
      if (running() && child.pid !== undefined) {
        process.kill(-child.pid, 'SIGTERM');
        await Promise.race([once(child, 'exit'), delay(2000)]);
        if (running()) {
          process.kill(-child.pid, 'SIGKILL');
        }
      }
    }
  },
);
