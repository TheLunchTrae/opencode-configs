import { Plugin } from '@opencode/plugin';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILENAME_ERROR = 'Use a filename without folders or reserved path characters.';

const isSafeFilename = (name: string): boolean =>
  name.length > 0 &&
  !/[<>:"/\\|?*]/.test(name) &&
  !name.includes('\0') &&
  !/[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);

const stringField = (input: unknown, key: string): string => {
  const value: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, key) : undefined;
  if (typeof value !== 'string') {
    throw new Error(`Expected a string ${key}.`);
  }
  return value;
};

const filenameInput = { type: 'string', minLength: 1, description: 'Filename without folders.' } as const;

export default Plugin.define({
  id: 'temp-files',
  async setup(context) {
    const root = await mkdtemp(join(tmpdir(), 'opencode-temp-files-'));

    const filePath = async (filename: string, sessionID: string) => {
      if (!isSafeFilename(filename)) {
        throw new Error(FILENAME_ERROR);
      }
      const directory = join(root, createHash('sha256').update(sessionID).digest('hex'));
      await mkdir(directory, { recursive: true, mode: 0o700 });
      return join(directory, filename);
    };

    await context.tool.transform((editor) => {
      editor.add({
        name: 'temp_read',
        description: 'Read a UTF-8 temporary file from the current session. Pass a filename without folders.',
        input: {
          type: 'object',
          properties: { filename: filenameInput },
          required: ['filename'],
          additionalProperties: false,
        },
        async execute(input, { sessionID }) {
          const filename = stringField(input, 'filename');
          const target = await filePath(filename, sessionID);
          try {
            return { content: await readFile(target, 'utf8') };
          } catch {
            throw new Error('Could not read the temporary file.');
          }
        },
      });
      editor.add({
        name: 'temp_write',
        description:
          'Write a UTF-8 temporary file for the current session. Overwrites an existing file with that name.',
        input: {
          type: 'object',
          properties: { filename: filenameInput, content: { type: 'string' } },
          required: ['filename', 'content'],
          additionalProperties: false,
        },
        async execute(input, { sessionID }) {
          const filename = stringField(input, 'filename');
          const content = stringField(input, 'content');
          const target = await filePath(filename, sessionID);
          try {
            const staging = await mkdtemp(join(root, 'write-'));
            try {
              const source = join(staging, 'content');
              await writeFile(source, content, { encoding: 'utf8', mode: 0o600 });
              await rename(source, target);
            } finally {
              await rm(staging, { recursive: true, force: true });
            }
            return { content: `Wrote ${filename}.` };
          } catch {
            throw new Error('Could not write the temporary file.');
          }
        },
      });
    });

    return () => rm(root, { recursive: true, force: true });
  },
});
