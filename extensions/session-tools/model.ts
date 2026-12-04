import type { AgentInfo, ConfigEntry, SessionMessageAssistant, SessionMessageInfo } from '@opencode/client';

export type Entry = SessionMessageInfo;
export class PanelError extends Error {}
export const historyLimit = 200;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clean(value: unknown, limit = 400): string {
  if (typeof value !== 'string') {
    return '';
  }
  return (
    value
      // eslint-disable-next-line no-control-regex -- Remove terminal OSC sequences and their control-character terminators.
      .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
      // eslint-disable-next-line no-control-regex, regexp/no-obscure-range -- These ranges define the standard terminal CSI sequence syntax.
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex -- Remove control characters from user-visible terminal text.
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      .slice(0, limit)
  );
}

function cleanOr(value: unknown, fallback: string): string {
  const text = clean(value);
  return text.length > 0 ? text : fallback;
}

export function ordered(entries: readonly Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const difference = a.time.created - b.time.created;
    return difference !== 0 && !Number.isNaN(difference) ? difference : a.id.localeCompare(b.id);
  });
}

export function lastAssistant(entries: readonly Entry[], agent?: string): SessionMessageAssistant | undefined {
  return ordered(entries).findLast(
    (entry): entry is SessionMessageAssistant =>
      entry.type === 'assistant' && (agent === undefined || agent === '' || entry.agent === agent),
  );
}

export interface ContextRecord {
  kind: 'file' | 'skill' | 'compaction';
  label: string;
  evidence: string;
  messageID: string;
}

/**
 * Lists file, skill, and compaction evidence from session messages.
 * `current` holds the IDs of the messages that the server reports as the current session context.
 */
export function contextRecords(entries: readonly Entry[], current: ReadonlySet<string>): ContextRecord[] {
  const result: ContextRecord[] = [];
  for (const entry of ordered(entries)) {
    const scope = current.has(entry.id) ? 'in current context' : 'not in current context';
    const add = (kind: ContextRecord['kind'], label: string, evidence: string) =>
      result.push({ kind, label, evidence: `${evidence}; ${scope}`, messageID: entry.id });
    switch (entry.type) {
      case 'user':
        for (const file of entry.files ?? []) {
          add('file', cleanOr(file.name, 'Unnamed attachment'), 'Attachment recorded');
        }
        for (const skill of entry.skills ?? []) {
          add('skill', cleanOr(skill.name, 'Skill name unavailable'), 'Skill attached to the prompt');
        }
        break;
      case 'skill':
        add('skill', cleanOr(entry.name, 'Skill name unavailable'), 'Skill loaded');
        break;
      case 'compaction': {
        const reason = entry.reason === 'auto' ? 'Automatic' : 'Manual';
        add('compaction', `${reason} compaction ${entry.status}`, 'Compaction recorded');
        break;
      }
      case 'assistant':
        for (const part of entry.content) {
          if (part.type !== 'tool' || part.state.status !== 'completed') {
            continue;
          }
          if (part.name === 'read') {
            add('file', cleanOr(part.state.input.path, 'Read target unavailable'), 'Read tool completed');
          }
          if (part.name === 'skill') {
            add('skill', cleanOr(part.state.input.name, 'Skill name unavailable'), 'Skill tool completed');
          }
        }
        break;
      case 'agent-switched':
      case 'model-switched':
      case 'location-switched':
      case 'synthetic':
      case 'system':
      case 'shell':
      case 'idle':
        break;
    }
  }
  return result;
}

export interface Fact {
  label: string;
  value: string;
}

function parameterText(name: string, value: unknown): string {
  const credential = (key: string) =>
    /api[_-]?key|secret|password|authorization|cookie|private[_-]?key|^token$|(?:access|refresh|auth|session|bearer|security|id)[_-]?token$/i.test(
      key,
    );
  return JSON.stringify(
    credential(name) ? '[redacted]' : value,
    (key, item: unknown) => (credential(key) ? '[redacted]' : typeof item === 'string' ? clean(item, 30_000) : item),
    2,
  );
}

function modelText(model: unknown): string | undefined {
  if (typeof model === 'string') {
    return model;
  }
  if (!record(model) || typeof model.providerID !== 'string' || typeof model.model !== 'string') {
    return undefined;
  }
  return `${model.providerID}/${model.model}${typeof model.variant === 'string' ? `#${model.variant}` : ''}`;
}

/** Lists the resolved agent settings, the configuration documents, and the last recorded model. */
export function configFacts(agent: AgentInfo, config: readonly ConfigEntry[], entries: readonly Entry[]): Fact[] {
  const last = lastAssistant(entries, agent.id);
  const model = agent.model === undefined ? undefined : `${agent.model.providerID}/${agent.model.id}`;
  const documents = config.filter((entry) => entry.type === 'document');
  const definedIn = documents
    .filter((entry) => entry.info.agents?.[agent.id] !== undefined)
    .map((entry) => entry.path ?? 'Inline configuration');
  const settingFacts = (prefix: string, values: Record<string, unknown>) =>
    Object.entries(values).map(([key, value]) => ({
      label: `${prefix}.${clean(key)}`,
      value: parameterText(key, value),
    }));
  const facts: Fact[] = [
    { label: 'Agent model (server-resolved)', value: model ?? 'No agent model; OpenCode selects a fallback' },
    { label: 'Provider', value: agent.model?.providerID ?? 'OpenCode fallback' },
    { label: 'Model', value: agent.model?.id ?? 'OpenCode fallback' },
    { label: 'Configured variant', value: cleanOr(agent.model?.variant, 'Model default') },
    ...(agent.steps === undefined ? [] : [{ label: 'Step limit', value: String(agent.steps) }]),
    ...settingFacts('request.settings', agent.request.settings),
    // Header names do not show reliably which values are credentials, so every header value stays hidden.
    ...Object.keys(agent.request.headers).map((key) => ({
      label: `request.headers.${clean(key)}`,
      value: '"[redacted]"',
    })),
    ...settingFacts('request.body', agent.request.body),
    ...documents.map((entry, index) => ({
      label: `Config document ${index + 1}`,
      value: `${entry.path ?? 'Inline configuration'}\nmodel: ${modelText(entry.info.model) ?? 'not set'}`,
    })),
    {
      label: 'Agent defined in',
      value: definedIn.length > 0 ? definedIn.join('\n') : 'No configuration document; built-in or plugin agent',
    },
    {
      label: 'Last recorded model for this agent',
      value:
        last === undefined
          ? 'No recorded turn in loaded history'
          : `${last.model.providerID}/${last.model.id}${last.model.variant === undefined ? '' : `#${last.model.variant}`}`,
    },
    {
      label: 'Model source',
      value:
        model === undefined
          ? 'No agent pin. Session selection, workspace default, or provider fallback can apply.'
          : 'Resolved agent configuration, including plugin changes',
    },
  ];
  return facts.map((fact) => ({ label: fact.label, value: clean(fact.value, 30_000) }));
}
