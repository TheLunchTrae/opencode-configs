import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
import { nativeBinary } from './native-host.ts';

export const repository = fileURLToPath(new URL('../', import.meta.url));

export interface ToolCall {
  readonly name: string;
  readonly input: Record<string, unknown>;
  /** What the agent writes before the call, in the same message. */
  readonly text?: string;
}

interface ChatMessage {
  readonly role: string;
  readonly content?: unknown;
  readonly tool_calls?: unknown;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly { readonly function?: { readonly name?: string } }[];
  readonly stream?: boolean;
}

/** Text of each tool result message in a request, in order. */
export const toolResults = (request: ChatRequest): string[] =>
  request.messages
    .filter((message) => message.role === 'tool')
    .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)));

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string =>
  `data: ${JSON.stringify({
    id: 'fixture',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fixture',
    choices: [{ index: 0, delta, finish_reason: finish }],
    usage,
  })}\n\n`;

interface Answer {
  readonly call: ToolCall | undefined;
  readonly text: string;
  /** The size of the conversation that the provider reports. */
  readonly promptTokens: number;
}

const reply = (response: ServerResponse, stream: boolean, { call, text, promptTokens }: Answer): void => {
  const usage = { prompt_tokens: promptTokens, completion_tokens: 1, total_tokens: promptTokens + 1 };
  const toolCalls =
    call === undefined
      ? undefined
      : [
          {
            index: 0,
            id: 'call_fixture',
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.input) },
          },
        ];
  const finish = call === undefined ? 'stop' : 'tool_calls';
  if (!stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion',
        created: 0,
        model: 'fixture',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: call === undefined ? text : (call.text ?? null),
              tool_calls: toolCalls,
            },
            finish_reason: finish,
          },
        ],
        usage,
      }),
    );
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(
    chunk(
      call === undefined
        ? { role: 'assistant', content: text }
        : { role: 'assistant', content: call.text, tool_calls: toolCalls },
      null,
    ),
  );
  response.write(chunk({}, finish, usage));
  response.end('data: [DONE]\n\n');
};

/**
 * A local OpenAI-compatible endpoint. Each request that offers the next scripted tool receives that tool call, in
 * order; every other request receives a plain text answer. No external provider is contacted.
 */
export const startMockProvider = async (...initialCalls: readonly ToolCall[]) => {
  const requests: ChatRequest[] = [];
  let calls = initialCalls;
  let next = 0;
  let answer = 'Fixture finished.';
  let promptTokens = 1;
  const server = createServer((request, response) => {
    readBody(request)
      .then((raw) => {
        if (request.url?.endsWith('/chat/completions') !== true) {
          response.writeHead(404).end();
          return;
        }
        const body = JSON.parse(raw) as ChatRequest;
        requests.push(body);
        const call = calls.at(next);
        const offered = call !== undefined && body.tools?.some((tool) => tool.function?.name === call.name) === true;
        if (offered) {
          next++;
        }
        reply(response, body.stream === true, { call: offered ? call : undefined, text: answer, promptTokens });
      })
      .catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${String(port)}/v1`,
    requests,
    /** Replaces the scripted tool calls and clears the recorded requests before the next run. */
    script: (...nextCalls: readonly ToolCall[]) => {
      calls = nextCalls;
      next = 0;
      requests.length = 0;
    },
    /** Sets the text of every answer that is not a scripted tool call. */
    answerWith: (text: string) => {
      answer = text;
    },
    /** Sets the size of the conversation that the next answers report. */
    reportSize: (tokens: number) => {
      promptTokens = tokens;
    },
    /** True when every scripted tool call was sent to OpenCode. */
    toolOffered: () => next === calls.length,
    /** Tool result texts that OpenCode sent back to the model, in order. */
    results: () => {
      const last = requests.at(-1);
      return last === undefined ? [] : toolResults(last);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

export interface NativeRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface NativeFixture {
  readonly root: string;
  readonly project: string;
  readonly scratch: string;
  readonly env: NodeJS.ProcessEnv;
  run(
    prompt: string,
    extraEnv?: NodeJS.ProcessEnv,
    extraArgs?: readonly string[],
    options?: { readonly auto?: boolean },
  ): Promise<NativeRun>;
}

/**
 * Builds an isolated global configuration with the given repository plugins, a mock model, and Code Mode disabled so
 * tools are offered directly. `config` is merged over the fixture configuration.
 */
export const nativeFixture = async (
  plugins: readonly string[],
  baseURL: string,
  config: Record<string, unknown> = {},
): Promise<NativeFixture & { dispose(): Promise<void> }> => {
  const binary = nativeBinary();
  const root = await mkdtemp(join(tmpdir(), 'opencode-native-'));
  const installation = join(root, 'config', 'opencode');
  const project = join(root, 'project');
  const scratch = join(root, 'scratch');
  await mkdir(join(installation, 'plugins'), { recursive: true });
  await mkdir(project);
  await mkdir(scratch);
  for (const plugin of plugins) {
    await cp(join(repository, 'plugins', plugin), join(installation, 'plugins', plugin), { recursive: true });
  }
  await cp(join(repository, 'extensions'), join(installation, 'extensions'), { recursive: true });
  await cp(await realpath(join(repository, 'node_modules')), join(installation, 'node_modules'), { recursive: true });
  for (const file of ['package.json', 'package-lock.json']) {
    await cp(join(repository, file), join(installation, file));
  }
  await writeFile(
    join(installation, 'opencode.json'),
    JSON.stringify({
      model: 'mock/fixture',
      providers: {
        mock: {
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL, apiKey: 'synthetic-test-key' },
          models: { fixture: { name: 'Native fixture', limit: { context: 32_000, output: 1024 } } },
        },
      },
      agents: { title: { model: 'mock/fixture' } },
      permissions: [
        { action: '*', resource: '*', effect: 'allow' },
        { action: 'execute', resource: '*', effect: 'deny' },
      ],
      ...config,
    }),
  );
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    // OpenCode expands `~` in permission rules from the OS home directory, which Windows reads from USERPROFILE.
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
  };
  // `--auto` approves rules that ask. Without it, a non-interactive run rejects them, so only allow rules pass.
  const run = (
    prompt: string,
    extraEnv: NodeJS.ProcessEnv = {},
    extraArgs: readonly string[] = [],
    { auto = true }: { readonly auto?: boolean } = {},
  ) =>
    new Promise<NativeRun>((resolve, reject) => {
      const child = spawn(
        binary,
        [
          'run',
          '--standalone',
          '--format',
          'json',
          ...(auto ? ['--auto'] : []),
          '--model',
          'mock/fixture',
          ...extraArgs,
          prompt,
        ],
        { cwd: project, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (data: string) => (stdout += data));
      child.stderr.setEncoding('utf8').on('data', (data: string) => (stderr += data));
      const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
      child.on('error', reject);
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });
  return {
    root,
    project,
    scratch,
    env,
    run,
    dispose: () => rm(root, { recursive: true, force: true }),
  };
};

interface RepositoryConfig {
  readonly permissions: readonly Record<string, string>[];
  readonly agents: Record<string, Record<string, unknown>>;
}

/**
 * The repository's global permissions and agent overrides, adapted to the fixture: every configured agent model is
 * replaced with the mock model. The policy leaves out `experimental.full_codemode` and denies `execute`, so built-in
 * tools stay direct tools. An agent rule that allows `execute`, such as the one for explore, comes after this deny.
 */
export const repositoryPolicy = async () => {
  const config = parse(await readFile(join(repository, 'opencode.jsonc'), 'utf8')) as RepositoryConfig;
  const agents = Object.fromEntries(
    Object.entries(config.agents).map(([name, agent]) => [
      name,
      'model' in agent ? { ...agent, model: 'mock/fixture' } : agent,
    ]),
  );
  return {
    permissions: [...config.permissions, { action: 'execute', resource: '*', effect: 'deny' }],
    agents,
  };
};

/** Asserts that the run exited cleanly and that the mock provider offered the scripted tool call. */
export const assertToolRan = (result: NativeRun, offered: boolean): void => {
  assert.equal(result.status, 0, `opencode run failed:\n${result.stderr}\n${result.stdout}`);
  assert.ok(offered, `the scripted tool call was not offered to the model:\n${result.stdout}`);
};
