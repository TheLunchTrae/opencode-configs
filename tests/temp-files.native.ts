import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertToolRan, nativeFixture, startMockProvider } from './native-session.ts';

test('native OpenCode discovers the temp-file plugin and round-trips a file through its tools', async (t) => {
  const provider = await startMockProvider(
    { name: 'temp_write', input: { filename: 'native.txt', content: 'temporary fixture' } },
    { name: 'temp_read', input: { filename: 'native.txt' } },
    { name: 'temp_read', input: { filename: '../escape.txt' } },
  );
  t.after(() => provider.close());
  const fixture = await nativeFixture(['temp-files.ts'], provider.baseURL);
  t.after(() => fixture.dispose());

  const result = await fixture.run('Write the fixture file, then read it back.');
  assertToolRan(result, provider.toolOffered());
  const [written, read, rejected] = provider.results();
  assert.match(written, /Wrote native\.txt\./);
  assert.match(read, /temporary fixture/);
  assert.match(rejected, /filename without folders/);
});
