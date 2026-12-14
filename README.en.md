# dsh-liketavern

[中文](./README.md) · [Release v0.7.0](https://github.com/Amakurai/dsh-liketavern/releases/tag/v0.7.0) · [Changelog](./CHANGELOG.md) · [Architecture](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ARCHITECTURE.md) · [MIT](./LICENSE)

Use SillyTavern character cards in [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (`dsh`). Import a PNG or JSON card, pick a greeting, and chat with the model you already use in `dsh`. The plugin manages character definitions, lorebooks, long-term memory and interactive cards. The host manages conversation history and model calls.

**One card can have several independent stories.** Suppose you tell the night watchman a password at the harbor. If you regenerate an earlier turn, the new branch rolls back the memory of that password. The original conversation keeps it. If you put the password in the shared character card, both branches can see it.

[Install](#install) · [First chat](#first-chat) · [Branches and continuations](#branches-and-continuations) · [Settings and scope](#settings-and-scope) · [Data and backups](#data-and-backups) · [Troubleshooting](#troubleshooting) · [Development](#development)

## Install

First check that a normal `dsh` chat works. The plugin requires **Node.js 24 or later**. For recent hosts, use Node.js 24.x starting at 24.22.3, or 26.13.1 or later. The CLI installation also requires `pnpm`. Both the repository and the release archive include a prebuilt `lib/` directory.

The examples install **v0.7.0**. The development baseline is `dsh 0.3.0-rc.2`. We also checked `0.3.0-rc.1` and the previous baseline, `0.2.2-rc.5`. The host requirement is `*`. See the [host compatibility record](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/HOST_COMPATIBILITY.md) for the checks performed on each version and the installation issue in `0.2.3-alpha.1`.

### Desktop

Open **Plugins → Add plugin**, paste the address below, install, then fully quit and restart the desktop app.

```text
https://github.com/Amakurai/dsh-liketavern.git#v0.7.0
```

### Web

Run these commands in a terminal. Stop any existing Web instance before starting the new one.

```bash
dsh plugin --profile web add github:Amakurai/dsh-liketavern#v0.7.0
dsh plugin --profile web list --depth 0
dsh web
```

You can also download `dsh-liketavern-0.7.0.tgz` from the [release page](https://github.com/Amakurai/dsh-liketavern/releases/tag/v0.7.0), verify it against `SHA256SUMS.txt`, run `dsh plugin --profile web add ./dsh-liketavern-0.7.0.tgz` in the download directory, and start `dsh web`. Installing dependencies may still require a network connection.

**Check the installation** by looking for **Tavern** in Settings and **Tavern 模式** in the new session picker. To upgrade, [back up your data](#data-and-backups), open **Settings → Tavern → About**, and reinstall with the new tag. Restart the host. The update checker in v0.5.9 and earlier cannot read the current host version range, so use the address above for the first upgrade.

## First chat

1. Open **Settings → Tavern → Characters** and import a SillyTavern V1, V2 or V3 card. You can also select **New blank card** and write your own description and greeting.
2. Review the compatibility report. If the card contains a lorebook, choose whether to save it. Importing only the card discards the embedded book.
3. Create a session, select **Tavern 模式** (Tavern mode), and pick a character on the welcome screen. You still choose a card even when a default preset or persona is set.
4. Cycle through greetings with `‹ ›`, select **Start chat**, and send your first line. Use the character control at the top of the conversation to change presets or add story-specific details.

## Branches and continuations

Use the action bar on a message. A **floor** is a conversation turn that may include several tool calls. Branching keeps the original conversation. Use `‹ n/m ›` below a message to move between sibling versions of the same turn.

| Goal | Action | Result |
| --- | --- | --- |
| Try another answer | Regenerate | A new branch rolls back story changes from that turn onward and resends your input |
| Change your line | Edit user message | A new branch sends the edited input |
| Rewrite the reply yourself | Edit reply | A new branch keeps your edit and revokes facts derived from that turn and later ones. The model does not automatically extract new facts |
| Keep a turn and drop what follows | Roll back to this floor | A new branch keeps the selected turn and undoes subsequent turns |
| Extend the last reply | Continue | Generation continues in the current conversation |
| Draft your next line | AI impersonation | An auxiliary call fills the composer when possible. Otherwise the plugin tries to copy or display the draft. You decide when to send it |

> **Recovering a failed turn** If generation fails before a reply is saved, choose **Retry this turn** or **Go back before this turn** beside the error. Both open a branch that undoes changes from the failed turn onward. Retry resends recoverable input. Going back sends no request and lets you retype lost input.

## Settings and scope

| What to change | Where | Effect |
| --- | --- | --- |
| Cards, presets, lorebooks, personas, regex | Settings → Tavern → corresponding tab | Shared assets. Sessions that use them pick up edits on the next turn |
| Default preset and persona | Settings → Tavern → Settings → Defaults | Applied when you pick a card in a new session |
| Active preset, persona, author's note | Character control above the conversation | Current session |
| Lore for this story | Character control → Edit session lorebook | Private to the story and copied when you branch |
| Memories, notes and world changes | Settings → Tavern → Memory | Choose a story first. Initial state affects future stories only |
| Language, speaker name, avatar and greeting sidebar | Settings → Tavern → Settings → Interface | Display preferences. Hosts without a sidebar show the greeting inline |
| Script libraries and native MVU | Settings → Tavern → Settings → Scripts | Scripts can be global or attached to a preset or card. Variables belong to the story |

**How does memory differ from context compaction?** Lorebooks supply background information and world changes track events in this story. The plugin retrieves related memories with BM25. The model can also look up or record facts through tools. Background summaries retain links to the original entries. The host's `/compact` command and automatic compaction manage conversation context separately.

**Does a large greeting use too much context?** Open **Settings → Tavern → Settings → Prompts** and enable **Greeting prompt HTML cleanup**. Strip styles, scripts and SVG, or keep plain text only. Cleanup is off by default. New stories can store the shorter text in history and save the full card separately for display. Existing histories stay intact. The effect on outgoing requests depends on the model route. Click the cleanup badge to inspect the result.

**What did the model receive?** Open **Character control → Prompt preview → Last request**. The `host` stage shows input to the host's model adapter. The `tavern-adapter` stage shows the result of applying the preset layout. Diagnostics may be truncated. The ST simulation is a separate preview. Live display uses `output/render` rules. History rewrites apply to simulation and impersonation. See [prompt assembly and diagnostics](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/architecture/PROMPTS.md).

## Data and backups

Plugin data defaults to `~/.dsh/dsh-tavern/`. If you set `DSH_HOME`, check the directory shown in Settings. **Only one host process may write to a given home at a time.**

```text
$DSH_HOME/dsh-tavern/
├── characters/
│   └── <cardId>/                 Card, avatar, embedded assets and initial state
│       └── stories/<storyId>/    Memories, notes, chat lorebook, variables and rollback log
├── library/
│   ├── presets/                  Prompt presets
│   ├── lorebooks/                Lorebook library
│   └── helper-scripts.json       Global script library
├── personas/                     User personas
├── regex/                        Global regex rules
├── sessions/                     Session-to-story bindings
└── editor-drafts/                Autosaved editor drafts
```

### Move a single session

Wait for generation to finish. Open **Settings → Tavern → Settings → Cards & Data**, choose the character and story, and click **Export selected session**. On the destination device, choose a workspace on the same page and import the JSON file. It includes history, attachments, story data and referenced assets for that session. Other branches are excluded. The host's `/export` ZIP uses a different format.

Import preserves the original session and story IDs. It stops on an existing session or a conflict with shared assets. After an interruption, retry with **the same file and workspace**. Limits are 20,000 files, 20,000 attachments, 128 MiB of content and 192 MiB of uploaded JSON. Only import trusted files. Checksums detect corruption but cannot authenticate the source.

### Back up the entire environment

To keep all branches, host history and settings, back up the entire `DSH_HOME`. Stop every `dsh` process that uses the source or destination. The `--offline` flag declares that you have done this. Run the following from the plugin directory, substituting your paths. Backup and restore destinations must be new directories with existing parents.

```bash
node lib/backup.js create --home "C:/data/dsh-home" --backup "D:/backups/tavern-copy" --offline
node lib/backup.js verify --backup "D:/backups/tavern-copy"
node lib/backup.js restore --backup "D:/backups/tavern-copy" --target "C:/data/dsh-restored" --offline
```

Protect the backup like the original private conversations and configuration. The tool skips profile dependency directories. Reinstall dependencies from the saved manifests after restoring. Back up any custom storage outside `DSH_HOME` separately.

## Troubleshooting

For the Web profile, start with read-only diagnostics. Append `--json` to the last command for structured output.

```bash
dsh --version
dsh plugin --profile web list --depth 0
dsh plugin --profile web exec dsh-tavern-doctor
```

| Symptom | Check first |
| --- | --- |
| Tavern mode is missing | Check the active host profile, restart, and inspect startup logs for loading or compatibility errors |
| Edits have no effect | Check whether you changed defaults or initial state. Verify the current binding, selected story and next turn's trigger log |
| Card shows source code or buttons do nothing | Check global and session interaction settings, scripts and parent folders. Cards run in isolated iframes. Scripts requiring the parent window or unrestricted network access may be incompatible |
| MVU status stops updating | Keep the session page open and check that native MVU is enabled. Re-enable it explicitly if you turned it off. See [Tavern Helper compatibility](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/TAVERN_HELPER.md) |
| Draft autosave fails | Save or retry before refreshing. Autosave is separate from applying edits and has a 2 MiB limit per draft. Only host-confirmed drafts survive a refresh |

When [filing an issue](https://github.com/Amakurai/dsh-liketavern/issues), include plugin and host versions, steps to reproduce and a sanitized example. Keep API keys, complete requests, private archives and conversation logs out of the report.

## Development

Use Node.js 24.x (24.22.3 or later) and npm. Run these commands from the repository root. Commit the rebuilt `lib/` alongside any `src/` changes.

```bash
npm ci
npm run host:check
npm run build
npm test
npm run package:check
```

- Start with the [architecture map](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ARCHITECTURE.md) for RPCs, story transactions, prompt assembly and display.
- Card authors can consult the [EJS guide](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/PROMPT_TEMPLATES.md), [Helper API matrix](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/TAVERN_HELPER_INTEGRATION.md) and [ST compatibility audit](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ST_COMPATIBILITY_AUDIT.md).
- Contributors can find [project conventions](https://github.com/Amakurai/dsh-liketavern/blob/main/AGENTS.md), [local setup and CI](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/CI.md) and the [release checklist](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/RELEASING.md) in the repository. Most technical guides are in Chinese.
