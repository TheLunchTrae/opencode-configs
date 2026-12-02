import { Plugin } from '@opencode/plugin/tui';
import { type ContextRecord, clean, contextRecords, lastAssistant } from '../../extensions/session-tools/model.ts';
import { currentSession, historyNote, snapshot, ui } from '../../extensions/session-tools/client.ts';

export default Plugin.define({
  id: 'context-inspector',
  setup(context) {
    const view = ui(context);
    const open = async (): Promise<void> => {
      const active = view.navigation.current();
      const sessionID = currentSession(context);
      const data = await snapshot(context, sessionID);
      if (!active() || currentSession(context) !== sessionID) {
        return;
      }
      const last = lastAssistant(
        data.entries.filter(
          (entry) => entry.type === 'assistant' && entry.time.completed !== undefined && entry.error === undefined,
        ),
      );
      const records = contextRecords(data.entries, data.current);
      const show = (kind: ContextRecord['kind']) => {
        const items = records.filter((item) => item.kind === kind);
        return view.menu(
          `${kind}: ${items.length} records`,
          items.length > 0
            ? items.map((item, index) => ({
                title: item.label,
                value: String(index),
                description: item.evidence,
                run: () =>
                  view.alert(
                    item.label,
                    `${item.evidence}\nMessage: ${item.messageID}\n` +
                      'The current context list comes from the server. It does not show how the provider counts tokens.',
                  ),
              }))
            : [{ title: 'No records in loaded history', value: 'empty' }],
        );
      };
      const token = (value: number | undefined) => (value === undefined ? 'Not reported' : value.toLocaleString());
      const tokens = last?.tokens;
      await view.menu(
        'Context inspector',
        [
          {
            title: 'Latest completed request',
            value: 'usage',
            description:
              last === undefined
                ? 'No completed assistant request recorded'
                : `${token(tokens?.input)} input · ${token(tokens?.output)} output`,
            run: () =>
              view.alert(
                'Reported usage',
                last === undefined
                  ? 'No completed assistant request is recorded in the loaded history.'
                  : `${clean(last.model.providerID)}/${clean(last.model.id)}\nInput: ${token(tokens?.input)}\n` +
                      `Output: ${token(tokens?.output)}\nReasoning: ${token(tokens?.reasoning)}\n` +
                      `Cache reads: ${token(tokens?.cache.read)}\nCache writes: ${token(tokens?.cache.write)}\n\n` +
                      'Fields follow provider accounting. They are not added together here.',
              ),
          },
          { title: 'Files and attachments', value: 'files', run: () => show('file') },
          { title: 'Recorded skill loads', value: 'skills', run: () => show('skill') },
          { title: 'Compaction records', value: 'compaction', run: () => show('compaction') },
          {
            title: 'Limits of this view',
            value: 'limits',
            description: historyNote(data),
            run: () =>
              view.alert(
                'Context evidence',
                `${historyNote(data)}\n\n` +
                  'Records are marked when their message is in the current session context that the server reports. ' +
                  'The exact assembled prompt and the tokens per file are not exposed. ' +
                  'Available skills are not assumed loaded. Tool outputs are not copied here.',
              ),
          },
          { title: 'Refresh', value: 'refresh', run: () => view.restart(open) },
        ],
        undefined,
        active,
      );
    };
    view.command('context-inspector.open', 'Inspect session context', 'inspect-context', 'Session', open);
    return () => view.navigation.dispose();
  },
});
