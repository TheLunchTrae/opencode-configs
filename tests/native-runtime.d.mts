export function selectVersion(versions: readonly string[], range: string): string;
export function parseVersionOutput(output: string): string;
export function verifyVersion(output: string, expected: string, range: string): void;
export function withNativeRuntime(action: (env: NodeJS.ProcessEnv) => void | Promise<void>): Promise<void>;
