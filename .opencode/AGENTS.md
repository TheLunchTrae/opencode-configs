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
- `plugins/auto-approval/` can approve an action that would ask, when the user's messages requested it.
  See "Plugin contracts" before you change the push rules.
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

`plugins/auto-approval/` answers a permission prompt for the user when their own messages asked for the action.
Its permission `evaluate` hook sends the messages and the action to a model through `experimental.generate.text`.
Keep the judgment of the messages in that model, not in phrase lists.
Keep the limits in code, because a model can be wrong or misled:
only an `ask` can change, and only to `allow`. Deny rules run before the hook, so the model never sees a denied action.
An error, a timeout, an unclear answer, or a message that arrives during a judgment keeps the prompt.
Agents write the prompts of child sessions, and with Code Mode they can prompt any session.
Both reach the `prompt` hook. Child sessions always ask, and prompts with `sessionOrigin` metadata are ignored.
OpenCode writes the prompt of the memory maintenance session from stored conversations, so that session always asks.
Prompts with other metadata can set limits but cannot request an action.
Do not shorten the history: a cut could remove an instruction not to act. Above the size limit the action asks.

A `git push` has stricter limits than other actions.
The model sees the messages, the push, and the branch.
Do not send the rest of the shell call: an agent writes commit messages and other text in it.
Only one plain push of the current branch or `HEAD` from the session directory can be approved,
with commit and output commands around it.
Forced, deleting, mirroring, tag, `src:dst`, URL, and hook-skipping pushes always ask,
and so does a push combined with any other command.
Permission resources leave out `export`, literal `cd` targets, and the `workdir` argument,
and OpenCode can end a heredoc at another line than the shell does.
So the plugin takes the full shell call from `execute.before`
and reads it with a parser of its own, which knows only a small part of the shell syntax.
Any other syntax asks, such as a comment, a redirection to a file, or a substitution
other than the usual commit message and the name of the current commit or branch.
The resources must show the same push and no other command that is not a commit or output command.
`git log`, `git diff`, and `git show` ask with `--output` or with words that the shell expands,
because that option can write the Git configuration.
`git branch --show-current` asks with any other word, because a later option can turn it into a rename.
The push also asks when the messages or the branch changed while the model judged it,
or when the user stopped the work in that time.
Any push that the plugin recognizes uses up the messages before it, also one that the user or a rule approves.
It also uses up the messages of the sessions that its session works for:
its parents, and the sessions that sent it a prompt, which `sessionOrigin` names.
Shell text with `git` and a separate word `push` counts as a push,
except in a commit message, an output command, or a search that is the only command of its resource.
Later push judgments see used messages only as limits.
Shell text with `git` before `push` that the push pattern does not know, such as `sudo git push` or `Git push`,
always asks, so no push reaches the judgment for other actions.
This also catches other commands with those two words, such as `git stash push`.

For any other action the model must see the whole tool call, which the agent wrote,
so its instructions tell it to treat that text as data. This path has fewer limits in code:

- Only typed messages of the current turn can request an action. Earlier messages only set limits.
  A turn starts with the first message after the turn before it ended, and with each prompt that the user did not type.
- A turn ends when the session goes idle, is interrupted, or fails, and when the user rejects a request.
  Nothing is approved from then until the next message, also when background work or an agent wakes the session.
  The `experimental.idle` hook reports idle. It does not run after an interruption or a failure,
  and no tool hook runs after a rejection without feedback, so the plugin also reads those three from the event stream.
  The plugin reads the stream again after it ends or fails, and the log, when it is on, notes the loss.
  A rejection, an interruption, or a failure also uses up the messages for a push.
  A message that the user sends just before they interrupt belongs to the turn that the interruption ends.
  A call that was left to the user and ends with an error ends the turn as well.
  A rejection with feedback is such an error. So is a tool failure, such as a missing file, after the user approved.
- After one request of a call was left to the user, later requests of that call ask.
  A script can catch a rejection and try another way before the reply reaches the plugin.
- A request that is left to the user ends the turn of every session that its session works for.
  A script of such a session can wait for the other session and go on after the user rejects that request.
  When a parent cannot be read, the turn of every other session ends.
  A rejection, or an interruption by the user, also ends these turns and uses up their messages for a push.
  OpenCode reports the agent's own `cancel` and `opencode_session_interrupt` calls as interruptions by the user,
  so the plugin remembers which sessions those calls name. A subagent of such a session is not named,
  so its interruption still ends the turns above it.
  Deleting a session interrupts it and usually leaves no parent to read, so that ends no other turn.
- A request that is left to the user also ends the turn of every other session,
  unless a message that the user typed started the work of its session and that work has not stopped.
  The session at the top of the parents decides this. It must have a typed message in its current turn,
  must not be the memory maintenance session, and must not have gone idle, been interrupted, failed
  or had a request rejected since that turn began.
  An agent can set up an automation that prompts or wakes another session, and OpenCode runs no `prompt` hook for it,
  so no link to the session behind it exists.
  The cost: each request that asks in an unattended session, such as memory maintenance or a scheduled automation,
  stops approvals in the user's other sessions until their next message there.
  So does a further request that asks in a session after the user rejected one of its requests.
  So does a request of a background subagent that still works after its parent went idle.
  The rule does not cover an automation that steers a session while the user's own work runs there.
  The agent would need that session's ID.
- Judgments of one session run one at a time, and the model sees the actions that it judged earlier in the turn.
  It also sees which of them were approved, by itself or by the user, so that it does not approve an action twice.
  The plugin learns that the user approved an action when its call completes.
- The same action is judged once in a turn, and a turn has at most 20 judgments.
  Only identical actions count as the same.
- `external_directory` requests ask for access to a folder, not for one action, so their rules differ.
  An approval holds for the rest of the call that asked, and covers the folder and the folders inside it.
  The request for `../notes.txt` names the whole parent folder.
  So a root, a folder that holds the project or the home folder, and a path on another machine or a network share
  cover only themselves.
  A new message ends the approval, and the call is judged again.
  Approved access is not used up: a later call is judged even when it is the same, such as a second test run,
  and the model is not told about the earlier approval.
  A turn has at most 100 of these judgments, because work in another repository takes many calls.
- A permission request names its tool call. A Code Mode request names the script instead.
  A script can also read and write files itself, and such a request looks the same as one from its tool calls.
  The model therefore judges the script, and a repeated request of one script asks, except for access to a folder.
  A shell request also shows the script's running shell call that contains its resources,
  and asks when no call or several different calls do.
- A request without a known running call asks.

One call can raise several requests, such as `external_directory` and then `shell`. Each is judged.

Messages are held in memory only, so a server restart or a fork drops them, including limits.
Known limits: pasted text, the text of a custom command, and the text of an MCP prompt command, which a third party
writes, are part of the user's message. Only the model's instructions separate such text from their own words.
A message that the user undoes or takes out of the queue no longer counts.
The plugin reads this from the event stream, so it misses it while the stream is down.
A queued message counts before the agent receives it, so a push can come earlier than the user meant.
A message that OpenCode refuses, such as one with an unknown skill, still counts.
The plugin does not see answers to the `question` tool or a plain `/goal`,
and the model does not see what the agent said, so a bare "yes" requests nothing.
An agent that calls the OpenCode server directly from the shell is not detected.
Git configuration, such as `remote.<name>.push` or `push.followTags`, hooks, and the checked-out branch decide
what a plain push does, and agents can change them without a prompt.
The `model` option of its `opencode.jsonc` entry sets the model. Without the option, the plugin does nothing.
A malformed model fails the plugin at startup, which only the OpenCode log shows.
The `log` option names a file that receives each decision about an action that would ask, as JSON lines:
the reason, and the request to the model and its answer when the model was asked.
Give an absolute path or one that starts with `~/`.
The file holds the user's messages and whole tool calls, which can include file contents and secrets in commands.
Above 5 MB the file moves to `<name>.old`.
Native tests use the mock provider, so they do not show how well a real model judges messages.
`tests/auto-approval-turns.native.ts` and `tests/auto-approval-messages.native.ts` start a server,
because only a server sends the events for a rejection, an interruption, an undone message, and a cancelled one.
They fail when OpenCode changes those event names or their data.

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
