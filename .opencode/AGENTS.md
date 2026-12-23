# OpenCode configuration maintenance

## Scope

This repository supplies reusable global OpenCode configuration. Root `AGENTS.md` ships to every session.
Keep repository-only maintenance rules here. `.opencode/opencode.jsonc` lists this file in `instructions`.
If this file is not in the loaded instructions, read it explicitly. Do not move maintenance rules into global config.
Keep `README.md` to a brief personal-configuration description, except for required license notices.
Do not add a usage guide or store task reports, private conversations, or research dumps here.
Read affected source before editing. Follow root authorization, tool-selection, security, and verification rules.

## Configuration and prompts

- Native agent files own prompts, modes, colors, models, and agent permissions.
  `opencode.jsonc` owns global defaults, built-in agent settings and models,
  npm plugin registrations, and native boundaries.
  Write agent models as `provider/model#variant`; the variant sets the reasoning effort.
- Preserve provider/model choices unless explicitly requested.
  Inspect installed dependencies and current native behavior before changing runtime assumptions.
  Do not infer loading or permissions from JSON parsing alone.
- Preserve the global edit, subagent, and MCP denials, ordered shell rules,
  the `external_directory` approval rule, and secret read guards.
  OpenCode appends agent rules to global rules. The last matching rule wins.
  Set each global rule to what most agents need, and give the other agents their own rule.
- The `external_directory` allows after the approval rule cover the Windows temporary folder,
  which holds OpenCode's own folder, `os.tmpdir()` plus `opencode`.
  `*/AppData/Local/Temp/*` matches the folder however the user folder is spelled,
  such as an 8.3 short name in `TEMP`, and Git Bash `/c/...` paths, which OpenCode converts to `C:/...`.
  A custom `TEMP` folder elsewhere still asks.
  A global `edit` allow for the same pattern follows the global edit deny, so every agent can write there.
  Git Bash maps `/tmp` to the temporary folder, but OpenCode resolves `/tmp` to `C:\tmp`,
  so `?:/tmp/*` lets shell commands `cd /tmp/...`.
  File tools that use `/tmp` reach `C:\tmp` instead; agents without a general `edit` allow cannot write there.
  Root `AGENTS.md` tells agents to write temporary paths as `~/AppData/Local/Temp/...`.
- For shell commands, OpenCode checks `external_directory` only for the `workdir` argument
  and literal `cd`, `chdir`, and `pushd` targets.
  A target with a variable, such as `cd "$TEMP"`, is not checked.
- Write permissions as ordered `permissions` arrays of `action`, `resource`, and `effect` objects.
  Use this form in `opencode.jsonc` and in agent frontmatter. Use the V2 action names `shell`, `subagent`, and `edit`.
  Do not use the V1 names `bash`, `task`, `write`, or `patch`. Convert all of a file's frontmatter at once.
- V2 does not send agent `request.body` values, such as V1 `options.reasoningEffort`, to the model.
  Set reasoning effort with a model variant.
- Global shell policy relies on OpenCode's default `allow`.
  Rules ask or deny for commands that agents are likely to run during normal work and that cannot be undone,
  such as recursive deletes and discarded uncommitted work, or that change remote services or registries,
  or need elevated rights.
  The last match wins.
  The shell rules match the `kilo-configs` `bash` rules after its leading `"*": "allow"` one for one, in order.
  Change both together.
  Add an allow only to narrow an earlier ask.
  Commands that Git or the user can undo run without approval, such as branch and tag deletion,
  which the reflog or a fetch restores.
  Do not add rules for commands that agents run only when the user asks,
  such as history rewrites, reflog expiry, or account logins, or for obfuscated forms that agents do not write.
  Root `AGENTS.md` "Actions that can't be undone" covers the rest,
  and its Authorization section covers commits, pushes, and other externally visible actions.
  Agents run project scripts through the shell, so `shell.env` scrubbing covers them.
- Package publishing is denied for each package manager's publish, unpublish, yank, and push commands,
  also through `npx`, `pnpm`, `yarn`, `bunx`, and `python -m`.
  `opencode.jsonc` holds the list.
- Remote changes ask: `git push`, Git global options before `push` such as `git -C <dir> push`,
  `gh` commands other than the allowed ones, `docker push`, and `terraform apply` and `destroy`.
  The push rule for global options also asks for `git -C <dir> stash push`.
  `gh pr create` and `gh repo sync` can push, so `gh` writes ask like `git push`.
  Read-only `gh` subcommands and `gh api` are allowed, as listed in `opencode.jsonc`.
  `gh auth status` asks again with `-t` or `--show-token`.
  `gh api` asks again for `-X`, `--method`, `-f`, `-F`, and `--input`.
  The `-f` rule also matches `--field`, `--raw-field`, and `-f` inside a path such as `contents/my-feature.md`.
  A `-X GET` read and a GraphQL query with `-f` also ask.
- `plugins/auto-approval/` can approve an action that would ask, when the conversation shows that the user wants it.
  See "Plugin contracts" before you change the rules for pushes.
- Local Git work runs without approval:
  commits, amends, rebases, merges, stashes, branch and tag changes, and worktrees.
  These Git rules ask because they discard uncommitted work:
  `git checkout` with `--`, with an argument that contains `.` or ends in `/`,
  or with `-f` or `--force` and its abbreviations;
  `git switch` with `-f`, `--force`, `--force-create`, or `--discard-changes` and its abbreviations;
  `git restore`, except `git restore --staged` without `-W` or `--worktree`;
  `git rm` with `-f`, one letter before `f`, or `--force`; `git stash drop`;
  and Git global options before `reset --hard` or `clean`.
  `git reset --hard` is denied, also after other arguments, and so are `git clean`, forced worktree removal,
  `gh pr merge`, and `kubectl delete`.
  The `.` rule matches `.`, `./src`, and file names with an extension.
  Branch names cannot start with `.`, but the rule also asks for names such as `release-1.2`.
  Not matched: `git checkout` paths without `.`, `--`, or a trailing `/`,
  such as `git checkout Makefile` and `git checkout HEAD src`; and `-p` and `--patch`.
  `git checkout -B` and `git switch -C` run without approval:
  the old commit of the branch they reset stays in the reflog.
  Root `AGENTS.md` tells agents to use `git switch` to change branches.
  The `external_directory` rule asks for commands after a `cd` into a sibling worktree such as `../topic`,
  and for edits there.
  `git worktree add ../topic`, `git -C ../topic`, and path arguments such as `cat ../topic/README.md` do not ask.
- Deletes: `rm` without options runs without approval.
  Its exceptions ask for unquoted options after a space, in any position, and for `$` or backtick expansions;
  `rm -rf` and `rm -fr` are denied.
  `find` asks for `-delete` and for `-exec` or `-execdir` that runs `rm`, `xargs` asks before it runs `rm`,
  and `sudo` asks.
  The `-exec` rule also asks for other text that contains `rm `, such as `-exec grep "form "`.
  `rm` with a path outside the project, such as `rm ../other/file.txt`, runs without approval.
  Commands that contain `Remove-Item`, and `cmd` with a ` /s` or ` //s` option, such as `rd /s` and `del /s`, ask,
  because they delete recursively without `rm`.
  Other PowerShell and `cmd` commands run without approval. `rimraf` asks, also through `npx`, `pnpm dlx`, and `bunx`.
  On Linux, other capitalizations, such as `remove-item`, are not matched.
- Temporary-folder deletes: `rm` with options runs without approval
  when one option word is followed by one path that starts with `~/AppData/Local/Temp/`, `/tmp/`, `$TEMP/`, or `$TMP/`,
  the variables also after `"`, with at least one character after the slash.
  These allows come after the `rm` asks and denies.
  Later rules restore the earlier result for a second word after the options or a `..`:
  `rm -* * ?*` and `rm -* *..*` ask, and their `rm -rf` and `rm -fr` forms deny.
  So a second path, a redirection such as `2>/dev/null`, `--`, or a second option word keeps the earlier ask or deny.
  The rules do not change non-temporary deletes. `rm` without options and with `$TEMP` still asks.
- Data loss outside Git asks: Docker prunes and volume removal, database drops and resets for the ORMs in use,
  and options such as `--force-reset` and `--accept-data-loss`.
  The Doctrine, Prisma, and option rules match anywhere in a command, such as `php bin/console doctrine:database:drop`,
  and so also ask for quoted text such as commit messages and search patterns.
  Not matched: Laravel `artisan migrate:fresh`, `migrate:reset`, and `db:wipe`,
  and `docker rm -v` and `docker compose rm -v`.
- OpenCode on Linux matches shell rules case-sensitively. The Windows build ignores case in shell rules.
  Rules match the command as written.
  Not matched: options before a Git subcommand other than `push`, `reset --hard`, and `clean`,
  such as `git -C <dir> checkout .`; options before other subcommands, such as `npm --registry <url> publish`;
  wrappers and leading assignments, such as `command`, `env`, `bash -c`, and `GIT_PAGER=cat`;
  `xargs` with commands other than `rm`; other abbreviated long options; option groups such as `-qf`;
  shell writes outside the project through `sed -i`, `tee`, or redirections;
  and `curl` and `wget` requests that change remote services or pipe a download into a shell.
  Interpreters such as `node`, `python`, and `npx` run any code.
  Other cloud, container, and database commands run without approval,
  such as `aws s3 rm`, `kubectl apply`, and SQL that a database client runs.
- Keep permissions minimal. Allow by default.
  Add an ask or deny only for what agents are likely to try during normal work and the user wants to limit.
  Add a rule only when it changes behavior; never restate a default or an inherited rule.
- Read-only agents inherit the global shell policy, so it lets them change local Git state.
  The planner and reviewer prompts forbid commands that change tracked files, Git state, or remote services.
  Reviewers and the planner can run existing tests and checks.
  Native `plan` has no authored prompt: its native text forbids file changes and implementation,
  and root `AGENTS.md` authorization rules cover commits, pushes, and other externally visible actions.
  Nothing stops `plan` from changing local Git state, such as with `git switch -c` or `git add`.
  Like the planner and reviewers, it keeps the global denial of the GitHub and Playwright MCP tools.
  Root `AGENTS.md` prefers the native `read`, `grep`, and `glob` tools for file reads and searches.
- Native `build` is the default primary agent and the primary integrator.
  `agents/build.md` supplies its prompt, model, and permissions and merges into the native agent,
  which already allows `question`.
  `build` is OpenCode's default agent ID, and the app falls back to it by name.
  Do not set `default_agent` or add a replacement primary.
- Native `plan` is the only other selectable primary agent. The user selects it for large tasks.
  It discusses the plan in the conversation and writes plan files only when asked, in `~/.opencode/plan/`.
  It has no handoff tool: the user switches to `build`, which continues in the same session.
  Switching does not authorize implementation. Its native guard denies other edits.
  Global rules come after that guard, so `agents.plan` allows `edit` in the plan folder again.
  The global `external_directory` rule asks, so `agents.plan` also allows the plan folder there.
  It delegates only to `explore`.
- Planner/reviewers are read-only leaves that write only temporary files.
  Built-in general is an editing worker; explore keeps its native tool limits and only adds Code Mode.
  Keep delegation exact and deny by default. No routes from reviewers to writers.
  Keep `experimental.subagent_depth` at one
  so a primary agent can start workers but workers cannot start another subagent layer.
  V2 ignores a top-level `subagent_depth`.
  Verify transitive reachability and the depth ceiling without granting tools to make a check pass.
- Skills are native `skills/<name>/SKILL.md` files with discoverable descriptions.
  Load stack guidance only for relevant work.
  Do not recreate language personas, automatic stage fan-out, or universal response envelopes.
- Conditional references remain under the hidden `agent-references` reference in `references/agent/`.
  Keep a reference only for guidance that is read rarely.
  Guidance that every agent needs lives in root `AGENTS.md`, such as its Code section.
  Guidance with one main consumer lives in that prompt, such as delegation and completion in the primary agent.
  The `delivery` skill carries its own short copy of the completion checks.
  A procedure with a clear trigger and several consumers is a skill, such as `testing-standards`.
  Verify moved-file consumers during migrations; hidden visibility grants no permission.
- The reviewer standards, review target, and severity and verdict sections are copied
  into `agents/code-reviewer.md`, `agents/security-reviewer.md`, and `skills/test-audit/SKILL.md`,
  because a skill can't rely on an agent prompt being loaded.
  When you change one copy, change all three.
  They differ only in heading levels and in the sentences that state their scope.
- Keep required references and guidance with standalone skills. Skills cannot override role or authorization limits.
- OpenCode loads global instructions for task sessions; children do not inherit parent role prompts.
  Built-ins without authored prompts must retain native fallback prompts.
- Keep utility commands in the selected role. `/test-audit` explicitly invokes a fresh reviewer subagent.
  V2 runs it in the background and reports the result to the parent session.
  Preserve `$ARGUMENTS`, the native `/resume` selector, and `/resume-work` handoff behavior.
- Register pinned Tool Inspector once, in `opencode.jsonc` `plugins` only.
  It has a server part, and the CLI loads its TUI part from the server's plugin list.
  `cli.json` loads only TUI parts, so Tool Inspector does not work there.
  OpenCode installs npm plugins from that list; do not add them to `package.json`.
  Tool Inspector 1.2 supports OpenCode 2.6.x only. Update its pin when a new OpenCode minor release comes out.
  Keep runtime metadata out of provider request options.
  Do not add plugin-only agent keys or compatibility layers for removed roles.
- Restart the server after editing prompts or native files. Existing sessions may retain model selections.
- `/tools` is read-only. It lists the built-in, plugin, and MCP tools registered for the project.
- Keep the GitHub MCP typed and disabled without credential interpolation. Do not inspect secrets for verification.
  The Playwright MCP is enabled with its `devtools`, `network`, `pdf`, `storage`, `testing`, and `vision` capabilities.
  `storage` tools read and set cookies and web storage in the Playwright browser profile.
  Global rules deny the GitHub and Playwright MCP tools.
  Only `build` allows them: Playwright tools run without approval, and GitHub tools ask.
  `tests/agent-permissions.native.ts` checks which agents reach them through local stand-in servers,
  so it starts no browser and reaches no remote service.
- Keep Code Mode on for every agent that uses tools.
  `experimental.full_codemode` moves the built-in tools into the Code Mode catalog,
  so the model no longer receives them as direct tools.
  Without the flag, scripts reach only plugin tools, MCP tools, and the tools in the `opencode` namespace,
  such as session rename.
  The flag is experimental, so check it after each OpenCode update.
  The catalog lists only the tools that the agent's rules allow,
  and permission rules apply to each call that a script makes.
  The native `explore` rules deny `execute`, so its agent config allows it. `summary` and `title` deny all tools.
  The other agents, including `compaction`, keep the native `execute` allow.
  Root `AGENTS.md` prefers the dedicated tools and permits Code Mode scripts, pipelines, and other scripts
  when single calls fit the work poorly.
  Keep its `Bun.write` rule when you edit that section.
- `experimental.codemode_agents` lets Code Mode scripts start subagents with `agent()`
  and make single model calls with `llm()`.
  The `subagent` rules and the depth ceiling still limit which agents a script can start.
- `experimental.home_memory` gives sessions a shared workspace in `~/.local/share/opencode/files/`,
  with `memory/`, `docs/`, and `scripts/` folders.
  It also adds a daily maintenance session in the home directory that reads recent conversations.
  It lists the workspace as the `files` reference, whose description gives agents the folder layout,
  so root `AGENTS.md` names the reference instead of the path.
  It adds no permission rules, so the configuration allows that folder as an external directory.
  Agent `edit` rules still decide who writes there.
  Maintenance can also add skills to the global `skills/` folder, which is this repository when installed.
- `cli.json` holds the terminal client settings, such as the theme and keybinds.
  V2 ignores `tui.json` after `cli.json` exists.
  In the full-screen TUI, Tab cycles agents forward and Shift+Tab cycles them back, as in Kilo,
  while no autocomplete list, dialog, or form is open; those keep Tab.
  `mini` has no agent cycling. The V2 default binds `agent.cycle` to Shift+Tab and leaves `agent.cycle.reverse` unbound.
  `session.thinking` shows model reasoning.
  `session.verbosity` `medium` shows more tool activity in the transcript than the default, `low`.
  The `session` settings apply to the full-screen TUI; `mini` has its own `mini.*` settings.
  `session.permissions` sets the default, `prompt`, because the `ask` rules in `opencode.jsonc` depend on it:
  with `autoaccept`, the TUI approves each request once without a prompt, unless a policy marks the request as required.
  `opencode --auto` still turns on auto-accept for one launch,
  and `opencode run` rejects requests from `ask` rules unless `--auto` is given.
  `themes/pink.json` uses the V1 theme format, which V2 still renders.

## Plugin tooling

Keep local plugin entrypoints in `plugins/` unless a documented loader or runtime constraint requires another location.
Keep shared helper modules outside auto-discovered plugin directories so their exports are not treated as plugins.
Document placement exceptions in source or these maintenance notes.
Verify native discovery before moving or registering entrypoints,
and do not register an auto-discovered entrypoint again, except to pass options.
Server plugins are `plugins/<name>.ts` files. TUI-only plugins are `plugins/<name>/tui.ts` folders.
A server plugin with options is a `plugins/<name>/index.ts` folder with an entry in `opencode.jsonc` `plugins`.
OpenCode passes options only through such an entry, ignores entries that name a file,
and loads a discovered folder once when an entry names it too.
OpenCode discovers all of them in the global configuration directory,
so `opencode.jsonc` and `cli.json` do not list plugins without options.

Run `npm ci` before editing plugins/extensions. Use workspace TypeScript and preserve compiler/OpenTUI JSX settings.
The DOM library supports Solid declarations; runtime ESLint globals remain limited to Node.js.
Keep npm, pinned dependencies, and `Plugin.define` default exports. Explain narrow lint suppressions.

| Command | Purpose |
| --- | --- |
| `npm run lint:fix` | Apply ESLint fixes. |
| `npm run format` | Format plugin/extension code, tests, and tooling configuration. |
| `npm run check` | Type check, strict lint, formatting check, and unit tests. |
| `npm run test:native` | Install and verify newest supported V2 runtime, then exercise native integration. |
| `npm run test:render` | Render the shared value view with Bun. |

After changing code, tests, or JSON or JSONC files, run `npm run lint:fix`, then `npm run format`, then `npm run check`.

Use Node 22.18 or newer. Rendered value-view tests need Bun on PATH. Native installation supports x64 Linux/Windows.
Source TUI activation needs Linux `script`; report skips elsewhere.
Set `npm_config_cache` to a writable task-local directory when necessary.

Test only what lives in this repository: `plugins/`, `extensions/`, their native loading, and `opencode.jsonc` policy.
Never test npm-installed or other third-party plugins here, including Tool Inspector.
Do not add unit or native tests that load, configure, or assert their behavior,
and do not install them as dependencies to make such tests possible.
Their behavior belongs in their owning repositories. Native fixtures load only local plugins and extensions.
Do not add unit or native snapshot assertions for personal config shapes,
fixed agent names/counts, model inventories, or exact permission maps.
Use ad hoc reference and permission inspection during migrations.
Report native loading separately from model-assisted execution.
Do not send paid provider requests or use real credentials in test fixtures.
Native tests that need tool calls use the local mock provider in `tests/native-session.ts`.

The user always runs the newest OpenCode release.
`engines.opencode` is a caret range so that new releases need no pin change.
Run native tests and probes only against the newest release in that range; do not test older releases.
The native runner installs that release and uses fresh temporary state.
Registry/installation failures stop the run; do not silently fall back to a cached binary.
Report unavailable checks and preexisting failures.

## Plugin contracts

Read `plugins/block-secrets.ts`, `extensions/security/secret-paths.ts`, and their tests before modifying them.
Preserve path keys `filePath`, `file_path`, and `path`; `pattern` is a path only for glob.
Match case-insensitively and normalize backslashes. A complete `secrets` segment overrides template basenames.
V2 server plugins cannot show toasts. A thrown error blocks the call, and the model receives its message.
Keep denial diagnostics accurate. Full Code Mode scripts can read and write files with `Bun.file` and `Bun.write`.
These calls skip tool hooks, but OpenCode checks them with the `read` and `edit` permissions.
The plugin's permission `evaluate` hook denies secret paths at that check.
comment-guard has no such hook, so `Bun.write` skips it. Scripts can also use `fetch`.
Shell token checks are heuristic; expansion, aliases, symlinks, and parent-directory searches limit protection.
Shell words split at whitespace and control operators,
and the text after the first few and the last `:` or `=` is also checked,
so Git `rev:path` reads such as `git show HEAD:.env` are denied.
Keep that bound; checking every suffix of a long word takes quadratic time.
Blob ids, globs, brace expansion, archives, and paths inside interpreter code,
such as `python3 -c "open('.env')"` or `node -e`, still bypass the check.
`plugins/scrub-secrets.ts` removes secret variables from agent shell commands through the shell `create.before` hook.
No test shows that V2 runs this hook for terminal panels.
It redacts completed tool results and failed tool errors, including the message of the original error cause.
A class instance that holds a secret becomes a plain copy of its fields.
With full Code Mode, scripts call built-in tools such as `read` and `shell`.
block-secrets and the shell variable removal apply to those calls.
Plugin and MCP tools are also reachable from Code Mode; only result redaction covers them.
It redacts the `execute` result. It also drops hunk lines and binary patch data of denied paths from diff output.
Keep hunk header counts and the non-hunk-line check as the hunk end,
so a cut or combined hunk cannot hide the next `diff ` header.
A denied hunk fails closed: lines after it drop until a new file, commit, or hunk header.
Not redacted: `--graph`, indented, line-numbered, or JSON-escaped patches, normal-format `diff` output,
hunks without a file header, and header-less patches after a hunk whose counts are too large.
Use synthetic credential-shaped values in its tests. Do not describe the plugin as a sandbox.

`plugins/comment-guard.ts` blocks edit, write, and patch calls
whose added comment lines reference the conversation, prompt, requests, or earlier iterations.
It checks added line, block, trailing, and Python docstring comments in code files, not strings, code, or prose files.
Keep its phrase list narrow to avoid false positives.
`OPENCODE_COMMENT_GUARD=all` blocks every new non-directive comment,
`off` disables the guard, and any other value blocks only leaks.
Comment detection is heuristic, not a parser.

`plugins/auto-approval/` answers a permission prompt for the user when the conversation shows that they want the action.
Its permission `evaluate` hook sends the conversation, the action, and the state of the repository
to a model through `experimental.generate.text`.
One model judges every action from the same material.
Do not add rules in code, counters, or phrase lists for single kinds of actions, such as pushes.
What the model has to respect, such as that a push needs a request for that work, is in the prompt in `renderPrompt`.
When you change that prompt, try it on made-up conversations with a model like the configured one.

These limits are in code, because a model can be wrong or misled:

- Only an `ask` can change, and only to `allow`.
  Deny rules run before the hook, so the model never sees a denied action.
- An error, a timeout, an answer other than yes, or anything the user says or declines during a judgment
  keeps the prompt. So does a message from another agent or program, but not a report such as a task result.
- The prompts of subagent sessions and of the memory maintenance session look like the user's, but the user did not
  write them. Those sessions and forks of them always ask.
- A request without a running tool call asks, and so does a session without a message that the user typed.
- A call whose message is not in the conversation asks. An automation runs its tools like this
  in the session that created it, also when the user is away.
- One tool call has at most 20 judgments, which bounds what a script in a loop can spend.

The conversation comes from OpenCode's stored messages, so it survives a restart and leaves out undone messages.
Each line tells the model who wrote it, and only the user's lines can request something:

- Messages without metadata are the user's. Prompts from an agent carry `sessionOrigin` metadata,
  and prompts from an automation, a goal, or a background task are `synthetic` messages.
- Answers to the `question` tool are the user's. The agent wrote the question, so it is on a line of its own.
- What the agent wrote is left out, except its last text before a message or an answer of the user,
  which explains a reply such as "yes". Any other text could only argue for the action.
  The end time of the text decides, because the user can send a message while the agent still writes.
  It is `time.streamed`. `time.completed` is later, because it includes the tool calls of the message.
- Earlier actions of the agent are shortened, and only the last 60 are shown.
  Long commands and texts of the agent and of programs keep their start and end,
  because a push often follows a long commit message in the same command.
  Above the size limit, the oldest actions and texts of the agent are left out, and the oldest synthetic messages.
  The last 10 lines of the agent stay, because they can show that the action was already done.
  Do not shorten or leave out what the user said: a cut could remove an instruction not to act.
  That includes the first message of a goal, which has a `description`. OpenCode repeats the goal in later messages.
  When the rest is still above the limit, the action asks.
- OpenCode replaces older messages with a summary when it compacts a session. The agent writes that summary.
  OpenCode can prepare it in the background and use it several messages later, and no hook runs at that time.
  Plugins cannot read the replaced messages, so the plugin remembers what it has seen of each session.
  It reads the session when the user sends a message, when a summary is prepared, and for each judgment.
  After a restart, in a fork of a compacted session, and after a session moved to another directory,
  the model sees the summary instead, so an older request then no longer counts.
- `session.inbox.enqueued` adds messages and goals that the agent has not received yet,
  because they can withdraw a request.
  The `prompt` hook cannot add them, because it also runs for prompts that OpenCode refuses.
- An undo removes a message from the list, and so does a compaction. The time at which the agent received the message
  tells them apart. The time at which the user sent it does not, because a message can wait during a compaction.
  An undo also removes messages that the user queued after the agent received the undone one.
  OpenCode sends only `session.revert.committed` for them.
- The event stream adds the user's replies to permission prompts.
  The model sees what the user declined in any session, because one agent can go on with the work of another.
- The `execute.after` hook adds the results of calls, also of calls from a script, which OpenCode does not store.
  Only the error type `Permission.CorrectedError` holds a comment of the user. The stored error looks the same
  for the text of a deny rule or a plugin, so the plugin never shows stored errors as the user's words.
  `opencode run` rejects with the same type and a text of its own, which can only limit what is approved.
  The event of a script's call does not name the script, so each script that runs in the same message shows the call.

The model judges the whole tool call, which the agent wrote, so the prompt tells it to treat that text as data.
The call comes from `execute.before`, because other plugins can still change the stored input.
A Code Mode request names its script, so the model sees the script with its running and finished calls.
One call can raise several requests, such as `external_directory` and then `shell`. Each is judged.
Access to a folder also covers the folders inside it for the rest of the call,
until the user, another agent, or a program sends a message.
The request for `../notes.txt` names the whole parent folder.
So a root, a folder that holds the project or the home folder, and a path on another machine or a network share
cover only themselves.

Known limits: pasted text, the text of a custom command, and the text of an MCP prompt command, which a third party
writes, are part of the user's message. Only the model's instructions separate such text from their own words.
A plain `/goal` is not the user's message, so it can limit an action but not request one.
An agent that calls the OpenCode server directly from the shell is not detected.
The repository state is that of the project directory, also when the command works in another one.
The prompt tells the model so. Git settings and hooks, which can change what a push does, are not shown.
A restart loses the user's replies to prompts, and the messages that the agent had not received.
The `model` option of its `opencode.jsonc` entry sets the model. Without the option, the plugin does nothing.
A malformed model fails the plugin at startup, which only the OpenCode log shows.
The `log` option names a file that receives each decision about an action that would ask, as JSON lines:
the reason, and the request to the model and its answer when the model was asked.
Give an absolute path or one that starts with `~/`.
The file holds the user's messages and whole tool calls, which can include file contents and secrets in commands.
Above 5 MB the file moves to `<name>.old`.
Native tests use the mock provider, so they do not show how well a real model judges a conversation.
`tests/auto-approval-server.native.ts` starts a server,
because a run cannot ask the user, interrupt, undo, or compact.

The `/inspect-config` panel is a TUI plugin in `plugins/effective-config/`.
Its shared code is in `extensions/session-tools/` and `extensions/tui/`.
Keep the config view read-only and preserve evidence limits. Leave existing bookmark data untouched.
The config panel shows request header names only, because a header name does not show if its value is a credential.
Do not add workflow-stage tracking to this panel.

## Writing prompts

Root `AGENTS.md`, agents, skills, commands, and references load into sessions in every project,
so each line costs attention everywhere.
Current models follow plain instructions well, and heavy steering works against them.

- Keep what an agent can't learn from the code or the configuration,
  such as a host quirk, a preference that differs from good defaults, or the reason for a rule.
  Don't describe the folder structure or restate configuration rules.
- Don't restate what a tool, reference, or harness message already tells the agent,
  such as parameters, paths, or behavior.
  Say when to use the tool, and add only the rules that this configuration adds.
- Give the goal and the reason, not a step-by-step script. Put real multi-step procedures in a skill.
- Write rules as plain sentences. All-caps emphasis such as IMPORTANT or MUST makes models apply a rule too widely.
- If a rule must never be broken,
  enforce it with a permission rule, a plugin, or a test, and keep one plain sentence in the prompt that explains it.
- Drop rules that only correct a one-off mistake or an older model's habit, and rules that a linter or formatter checks.
- When you shorten an instruction, check that its conditions and exceptions survive.
  Report behavior changes separately from wording changes.

## Documentation and third-party material

Read `@agent-references/asd-ste100.md`; apply repository rules first.
Use LF, readable Markdown, and 120-character lines except indivisible URLs or literals.
Preserve code, paths, identifiers, uncertainty, and requirement strength. Use two spaces for YAML indentation.

Before adapting third-party text, inspect the source and license.
Required notices belong in `notices/` with covered files identified in the README.
Keep the root license separate and include notices with standalone distributions.
Do not add licenses merely for general ideas or independently authored guidance.
Text that the user wrote is not third-party text, also when it is copied from another of the user's repositories.
Apply the rules above to third-party text in the user's repositories too.
