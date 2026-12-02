import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import plugin from '../plugins/temp-files.ts';
import { setupPlugin } from './plugin-context.ts';

const context = (sessionID: string) => ({ sessionID });

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'temp-files-test-'));
  const previous = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.TMPDIR = root;
  process.env.TMP = root;
  process.env.TEMP = root;
  const { tool, cleanup } = await setupPlugin(plugin);
  const readTool = tool('temp_read');
  const writeTool = tool('temp_write');
  return {
    root,
    cleanup,
    read: async (input: unknown, session: { sessionID: string }) => (await readTool.execute(input, session)).content,
    write: async (input: unknown, session: { sessionID: string }) => (await writeTool.execute(input, session)).content,
  };
}

test('temporary files use the configured temp directory and support UTF-8, overwrite, and empty content', async (t) => {
  const { root, read, write } = await fixture(t);
  const filename = 'my notes — café.txt';
  const session = context('session-a');
  assert.equal(await write({ filename, content: 'Hello, 世界!\nAnother line.' }, session), `Wrote ${filename}.`);
  assert.equal(await read({ filename }, session), 'Hello, 世界!\nAnother line.');
  const files = (await readdir(root, { recursive: true })).filter((path) => path.endsWith(filename));
  assert.equal(files.length, 1);
  assert.equal(await readFile(join(root, files[0]), 'utf8'), 'Hello, 世界!\nAnother line.');
  for (const content of ['short', '']) {
    await write({ filename, content }, session);
    assert.equal(await read({ filename }, session), content);
  }
});

test('sessions keep separate files during concurrent first writes', async (t) => {
  const { read, write } = await fixture(t);
  const filename = 'notes.txt';
  await Promise.all([
    write({ filename, content: 'first' }, context('session-a')),
    write({ filename, content: 'second' }, context('session-b')),
    write({ filename: 'other.txt', content: 'parallel' }, context('session-a')),
  ]);
  assert.equal(await read({ filename }, context('session-a')), 'first');
  assert.equal(await read({ filename }, context('session-b')), 'second');
  assert.equal(await read({ filename: 'other.txt' }, context('session-a')), 'parallel');
  await assert.rejects(read({ filename: 'other.txt' }, context('session-b')));
});

test('concurrent overwrites leave one complete value', async (t) => {
  const { read, write } = await fixture(t);
  const session = context('session-a');
  const filename = 'shared.txt';
  const contents = ['A'.repeat(1024 * 1024), 'B'.repeat(1024), 'C'.repeat(512 * 1024), 'D'.repeat(2048)];
  await Promise.all(contents.map((content) => write({ filename, content }, session)));
  const result = await read({ filename }, session);
  assert.ok(
    typeof result === 'string' && contents.includes(result),
    'Expected one complete write without mixed content',
  );
});

test('both tools reject paths, traversal, empty names, reserved Windows names, and non-string input', async (t) => {
  const { read, write } = await fixture(t);
  for (const filename of [
    '',
    '.',
    '..',
    '../outside.txt',
    '..\\outside.txt',
    'folder/file.txt',
    'folder\\file.txt',
    '/absolute.txt',
    'C:\\absolute.txt',
    'C:relative.txt',
    '\\\\server\\file.txt',
    'file\0.txt',
    '.. ',
    'notes.',
    'file:stream',
    'NUL',
    'CON.txt',
    'COM1',
    'LPT¹.log',
  ]) {
    await assert.rejects(read({ filename }, context('session-a')), /filename without folders/, filename);
    await assert.rejects(
      write({ filename, content: 'blocked' }, context('session-a')),
      /filename without folders/,
      filename,
    );
  }
  await assert.rejects(read({ filename: 42 }, context('session-a')), /Expected a string filename/);
  await assert.rejects(write({ filename: 'notes.txt', content: null }, context('session-a')), /Expected a string/);
});

test('missing files return a safe error and session identifiers cannot become paths', async (t) => {
  const { root, read, write } = await fixture(t);
  const session = context('../../other-session');
  await assert.rejects(read({ filename: 'missing.txt' }, session), {
    message: 'Could not read the temporary file.',
  });
  await write({ filename: '.notes.txt', content: 'private' }, session);
  assert.ok((await readdir(root, { recursive: true })).some((path) => path.endsWith('.notes.txt')));
  assert.equal(await read({ filename: '.notes.txt' }, session), 'private');
  await assert.rejects(read({ filename: '.notes.txt' }, context('other-session')));
});

test('unloading the plugin removes its temporary files', async (t) => {
  const { root, cleanup, write } = await fixture(t);
  await write({ filename: 'notes.txt', content: 'value' }, context('session-a'));
  assert.ok((await readdir(root)).length > 0);
  await cleanup();
  assert.deepEqual(await readdir(root), []);
});
