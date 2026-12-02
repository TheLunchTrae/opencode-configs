import { Plugin } from '@opencode/plugin/tui';
import { clean, configFacts } from '../../extensions/session-tools/model.ts';
import { currentSession, snapshot, ui } from '../../extensions/session-tools/client.ts';

const requestTimeout = 15_000;

export default Plugin.define({
  id: 'effective-config',
  setup(context) {
    const view = ui(context);
    const open = async (): Promise<void> => {
      const active = view.navigation.current();
      const location = context.location ?? context.data.location.default();
      const sessionID = context.ui.router.current().type === 'session' ? currentSession(context) : undefined;
      const options = { signal: AbortSignal.timeout(requestTimeout) };
      const input = { location: { directory: location.directory } };
      const [agents, config, mcp] = await Promise.all([
        context.client.agent.list(input, options),
        context.client.config.get(input, options),
        context.client.mcp.list(input, options),
      ]);
      const entries = sessionID === undefined ? [] : (await snapshot(context, sessionID)).entries;
      await view.menu(
        'Effective config: agent',
        agents.data.map((agent) => ({
          title: clean(agent.name),
          value: agent.id,
          description: clean(agent.description),
          category: agent.mode,
          run: () => {
            const facts = configFacts(agent, config, entries);
            return view.menu(`Config: ${clean(agent.name)}`, [
              ...facts.map((fact, index) => ({
                title: fact.label,
                value: `fact:${index}`,
                description: fact.value.replace(/\n[\t ]*/g, ' '),
                run: () => view.value(fact.label, fact.value),
              })),
              {
                title: 'Effective permission rules',
                value: 'permissions',
                description: 'Ordered runtime rules; saved session approvals can also apply',
                run: () =>
                  view.menu(
                    'Agent permission rules',
                    agent.permissions.map((rule, index) => ({
                      title: `${clean(rule.action)}: ${clean(rule.effect)}`,
                      value: String(index),
                      description: clean(rule.resource, 800),
                      run: () =>
                        view.alert(
                          'Permission rule',
                          `${clean(rule.action)}\n${clean(rule.resource, 2000)}\n${clean(rule.effect)}`,
                        ),
                    })),
                  ),
              },
              {
                title: 'MCP connections',
                value: 'mcp',
                description: 'Names and status only',
                run: () =>
                  view.menu(
                    'MCP connections',
                    mcp.data.length > 0
                      ? mcp.data.map((server) => ({
                          title: clean(server.title ?? server.name),
                          value: server.name,
                          description: clean(server.status.status),
                        }))
                      : [{ title: 'No MCP connections reported', value: 'empty' }],
                  ),
              },
              { title: 'Refresh configuration', value: 'refresh', run: () => view.restart(open) },
            ]);
          },
        })),
        undefined,
        active,
      );
    };
    view.command('effective-config.open', 'Inspect effective config', 'inspect-config', 'Config', open);
    return () => view.navigation.dispose();
  },
});
