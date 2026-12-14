# mutedit

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Egrn/claude-code-mutedit/badge)](https://scorecard.dev/viewer/?uri=github.com/Egrn/claude-code-mutedit)
[![CodeQL](https://github.com/egrn/claude-code-mutedit/actions/workflows/codeql.yml/badge.svg)](https://github.com/egrn/claude-code-mutedit/actions/workflows/codeql.yml)

**Hey, Muted it! Ditch the diff cut the riff, no more edits less of credits**

A Claude Code mod that mutes edit diffs. When Claude edits or creates a file, the terminal shows one grey summary line instead of the full diff:

```
● Update(src/app.js)
  ⎿  Muted it: updated · src/app.js · +2 −1
● Write(notes.txt)
  ⎿  Muted it: created · notes.txt · 4 lines
```

Only the screen changes. The saved tool result and what the model sees stay the same.

![Edit and Bash results without and with mutedit](docs/mutedit.gif)

## Install

Mods need Claude Code v2.1.287 or later.

```
claude plugin marketplace add egrn/claude-code-mutedit
claude plugin install mutedit@mutedit
```

Start a new Claude Code session, or run `/reload-plugins` in an open one.

Or do the same inside Claude Code, at the prompt:

```
/plugin install mutedit --marketplace egrn/claude-code-mutedit
/reload-plugins
```

Answer `y` to add the marketplace, then pick a scope. Check it with `/mutedit on`: it answers `mutedit: on`.

Update:

```
claude plugin marketplace update mutedit
claude plugin update mutedit@mutedit
```

Remove: `claude plugin uninstall mutedit@mutedit`.

## About

Tested with Claude Code 2.1.295 on Linux. Node.js is not needed: the mod runs inside Claude Code. The checks also need tmux (tested 3.6). `/mutedit diff`, `list`, `git` and ctrl+o (0.4.0): tested with Claude Code 2.1.346 on macOS.

The mod uses only the public Claude Code mod API, and no Anthropic rule forbids it: see [legacy.md](legacy.md) with sources. License: [MIT](LICENSE). Security reports: [SECURITY.md](SECURITY.md).

## What it shows

| Tool | Summary line |
| --- | --- |
| Edit | `updated · <path> · +<added> −<removed>` |
| Write, new file | `created · <path> · <lines> lines` |
| Write, existing file | `updated · <path> · +<added> −<removed>` |
| NotebookEdit | `<mode> cell <id> · <path>` |
| Bash that changed files | the command's output, then one line per file: `updated · <path> · +<added> −<removed>`, `created · <path> · <lines> lines`, `deleted · <path> · <lines> lines`, `changed · <path>` for a file Claude Code shows no diff for (too large or binary), and `… <n> more files` when it does not name them all |

Each line starts with `Muted it: `, under the tool row with the same `⎿` indent as Claude Code's own result. A failed edit or command shows the normal error. Other tools and Bash commands that changed no files look normal.

The path is shown as it really is. Characters that can move the cursor, break the line, hide text or turn it right-to-left are shown as escapes, for example `\x1b`, `\n`, `\u202e`. A path longer than 1000 characters is cut in the middle with `…`.

## Switch it on and off

| Command | What it does |
| --- | --- |
| `/mutedit` | shows the state and a short help, then asks On or Off |
| `/mutedit on` | one summary line for new edit results, answers `mutedit: on` |
| `/mutedit off` | full diff for new edit results, answers `mutedit: off` |

The choice is saved and kept in new sessions. It changes only edit results drawn after it: results already on the screen keep their look.

**ctrl+o** (and `--verbose`) shows the full diffs again: the mod folds a result only in the condensed view.

## Open a change in Zed

| Command | What it does |
| --- | --- |
| `/mutedit diff` | opens the last change in Zed's diff view, in the Zed window used last (`zed --existing --diff before after`) |
| `/mutedit diff <n>` | opens the n-th last change (1 = last) |
| `/mutedit list` | lists the remembered changes, newest first, numbered for `diff` |
| `/mutedit git` | opens the uncommitted changes against HEAD, or when there are none, the last commit |

```
❯ /mutedit list
  ⎿  mutedit: 1 · Bash · docs/plan.md +3 −1, src/web.h +12 −4
     2 · Edit · src/main.cpp +1 −1
     3 · Write · /tmp/notes.txt +20 −0
❯ /mutedit diff 2
  ⎿  mutedit: opened in zed: Edit · src/main.cpp +1 −1
```

A change is one Edit, Write or Bash call that changed files, remembered from the moment it finished (the last 30, in memory: a new session or a reload starts empty). Each file shows its path relative to the project (the session's folder), or its full path outside it, and the lines added and removed where Claude Code counted them. A change of several files opens as one multi-file diff, with the project's folders kept. The before and after copies are written to the session's scratchpad folder (`mutedit-diff/`); Zed opens them in the window you used last.

Where the before comes from:

- **Edit, Write:** the original file in the tool's result (documented). The after is the file read right after the call.
- **Bash:** Claude Code's own record of the command's file changes (`bashEditDiff`, an internal field): the after is read right after the command, the before rebuilt from its hunks. Where a file has no hunks (too large) or they don't fit, **git** gives the before: the file at HEAD when it has an uncommitted change, else before its last commit (a command that edited and committed). Outside git such a file is skipped.
- **Nothing remembered** (no change yet, or Claude Code stopped keeping the record): `/mutedit diff` says so; `/mutedit git` works from git alone.
- Claude Code records Bash file changes only inside the session's working folder: a Bash change elsewhere (say `/tmp`) is not remembered.

## Warning

The mod hides what Claude changed. A bad or unwanted change is not visible on the screen. Read the changes with `git diff` or in your editor before you trust them.

## Limits

- In the manual permission mode Claude Code shows the diff in the permission dialog before the edit. A mod cannot change this dialog.
- Checked live only in the terminal. The VS Code extension and the desktop app are not checked.
- Claude Code groups edits in the session scratchpad folder into one row before the mod can draw them, so these edits keep the normal view.
- A file name can contain text that looks like the summary, for example `a.ts · +0 −0`. The mod does not detect this.
- A new file with only `\r` (old Mac) line breaks counts as one line.
- The mod API is in early access. After a Claude Code update, run the gate (see below).
- `/mutedit diff` needs the `zed` command line tool on the PATH (Zed: *Install CLI*). Changes made before the mod loaded, or in another session, are not remembered: use `/mutedit git`.

## Develop

The repository is for development. Users get only the `plugin/` folder: the marketplace file points there.

```
plugin/          what users install: manifest, hooks module, readme, license
tests/check.sh   all checks and the gate
tests/unit/      unit tests
```

Run Claude Code with the mod loaded from your copy:

```
claude --plugin-dir /path/to/claude-code-mutedit/plugin
```

The first such session creates `plugin/.claude-plugin/types/` and `plugin/tsconfig.json` (the mod API types, not in git). Until then the root `tsconfig.json` has nothing to extend, and the editor shows a config error.

## Why

Claude Code has no setting to hide edit diffs. Requests for one:

- [#25060](https://github.com/anthropics/claude-code/issues/25060) Add setting to hide/collapse file diff output in chat
- [#33412](https://github.com/anthropics/claude-code/issues/33412) Add global setting to suppress verbose diff/edit output
- [#5740](https://github.com/anthropics/claude-code/issues/5740) Implement `--summary` mode for concise execution overview
- [#13065](https://github.com/anthropics/claude-code/issues/13065) Add setting to control Edit tool output verbosity
- [#21520](https://github.com/anthropics/claude-code/issues/21520) Add diffDisplay setting to control Edit tool output verbosity
- [#72788](https://github.com/anthropics/claude-code/issues/72788) Add option to suppress file diff output

## Tests and the gate

One script runs all checks: `tests/check.sh`. Without flags it prints its help.

| Call | Needs | What it does | Time |
| --- | --- | --- | --- |
| `tests/check.sh --unit` | claude | static check + unit tests | ~3 s |
| `tests/check.sh --live` | claude, tmux | static check + live check in a real terminal, no model | ~40 s |
| `tests/check.sh --live --baseline` | claude, tmux | the above + the same session without the mod, to compare | ~45 s |
| `tests/check.sh --gate` | claude, tmux | the gate: static check + unit tests + live check with baseline | ~50 s |
| add `--keep` to a live run | | keeps the temp folder and the session copy | |

Flags combine. Exit code is 0 only when every check passes. Output goes to `tests/results/`.

On macOS the script needs the GNU tools first on the PATH (`brew install tmux coreutils gnu-sed grep`):

```
PATH="$(brew --prefix)/opt/coreutils/libexec/gnubin:$(brew --prefix)/opt/gnu-sed/libexec/gnubin:$(brew --prefix)/opt/grep/libexec/gnubin:$PATH" tests/check.sh --gate
```

Known failures with Claude Code 2.1.346 on macOS, the same before and after 0.4.0: the speed threshold for a 100 000-line patch (~15 ms, limit 5 ms), the user rejection row (drawn differently by this Claude Code), and picking On in the `/mutedit` dialog in the live check.

**Static check** `claude plugin validate` must report exactly these hooks: `tool.call{tool=Edit|MultiEdit|Write|Bash}`, `session.start`, `command.run{command=mutedit}`, `ui.render{component=ToolResult}`, and these calls: `$.command.register`, `$.fs.read`, `$.fs.write`, `$.process.run`, `$.session.cwd`, `$.session.info`, `$.store.get`, `$.store.set`, `$.ui.ask`, `$.ui.resolve`. No network. A mod runs with your permissions, so this list must stay this short. Files and processes are only for `/mutedit diff` and `git`: `tool.call` passes every result on unchanged and only reads the files a call changed; `$.process.run` runs `git` (diff, log, show, rev-parse) and `zed --existing --diff`; `$.fs.write` writes only below the scratchpad's `mutedit-diff/`.

**Unit tests** (274, `claude plugin test`, each one on the terminal and the desktop surface where it draws). The summary line (`tests/unit/register.test.ts`, 185):

| Class | Tests | What it checks |
| --- | --- | --- |
| summary line | 26 | the line for every tool and case, line count of new files |
| broken input | 20 | broken patch, wrong field types: no crash |
| control characters | 46 | escapes, bidi and zero-width chars, broken UTF-16, cut of long paths |
| stock drawing kept | 18 | errors, other tools, empty output go to the normal drawing |
| Bash file changes | 44 | one line per changed, created, deleted file, files with no diff, `… more files`, escaped paths, broken diff data; the command's output still drawn; no diff, errors: normal drawing |
| command | 11 | `/mutedit on/off`, unknown and hostile arguments |
| dialog | 5 | On, Off, Esc, free text |
| switch keeps rows | 4 | rows drawn before a switch keep their look |
| broken store | 7 | bad saved values, failed read and save |
| speed | 2 | time limits from 10 lines to 1 million lines, 100 000 rows |

`/mutedit diff`, `list`, `git` and ctrl+o (`tests/unit/diff.test.ts`, 89):

| Class | Tests | What it checks |
| --- | --- | --- |
| unapply | 25 | rebuilding the before from Bash hunks: changes, inserts, deletes, context, CRLF, no-newline markers; hunks that don't fit or are broken give nothing |
| remembered from tool calls | 17 | Edit, MultiEdit, Write (new, over a file, unchanged, no patch), Bash (hunks, created, deleted, no hunks with Claude Code's line counts); git as the fallback (uncommitted, committed in the same command, new in that commit); unreadable files, staged, errored and refused calls; the result reaches the model unchanged |
| list | 3 | numbering, the last 30 kept, relative inside the project only, `.` and `..` paths kept full and never written outside the diff folder |
| diff | 14 | one file or folders, names that clash, refused and odd arguments, Zed failing or missing |
| git | 5 | uncommitted changes, the last commit, names with spaces and umlauts (`-z`), no commits, no repository |
| control characters | 5 | escapes, bidi and zero-width chars in paths of `list` and `diff` answers |
| broken results | 14 | wrong types and junk in Edit, Write and Bash results: nothing remembered, no crash; the host failing to write: reported |
| ctrl+o | 4 | the detailed view draws the stock diff (Edit, Bash), the folded view one line, switched off: stock |
| speed | 2 | 100 000 lines with 1 000 hunks rebuilt under 100 ms; a Bash call over 50 files remembered under 200 ms |

`claude plugin test` finds tests only inside the plugin folder, so the script copies `plugin/` and `tests/unit/` to a temp folder and runs them there.

**Live check** The script builds a made-up saved session: every permission mode, every file tool, Bash commands that change files, errors, a user rejection, a plan file, a parallel group, bad paths. Then it opens the session with `claude --resume` in a hidden tmux window. Claude Code draws the saved results again through the mod, and the script reads the screen. It checks that ctrl+o shows every diff and folds them again when closed, answers `/mutedit list`, `diff` and `git` (the resumed session made no change, the folder is no repository), drives `/mutedit` and its dialog and checks that the choice is kept in a new session. Nothing is sent to the model. Your own on/off state is read first and put back at the end.

**The gate** After every code change run:

```
tests/check.sh --gate
```

Do not ship when it fails.
