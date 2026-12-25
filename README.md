# jot

A combined CLI and minimal web studio for writing short technical stories (**jots**) with embedded **images**, **KaTeX equations**, and **Excalidraw diagrams**, then turning them into **OpenSpec plans** — with tabs of live agent terminals beside your notes and `@jotai` (Claude Code, OpenCode with any provider including OpenRouter, or Cursor's agent), and the `/jot-attach`, `/jot-plan` and `/jot-apply` agent skills. Applying a plan builds it in its own git worktree and branch, and the agent opens a pull request when it’s done.

![jot studio: jots and diagrams on the left, the jot in the centre, agent terminals on the right](docs/screenshots/20-terminal-tabs.png)

## Why jots?

Developers think in short stories: what's wrong, what we suspect, what we'll try. jot gives that story a proper technical writing space, with prose, a sketch, an equation or a screenshot, instead of a ticket comment or a template to fill in.

The story is also what gets reviewed. Reading a jot takes a couple of minutes, so teammates (and your agent) can poke holes and agree on a direction before anyone writes a plan or code. Once it holds up, **Plan this →** turns it into an OpenSpec plan, and the agent builds from a story everyone already understands.

## The studio

The web studio is laid out like an Obsidian vault:

| Pane | What's there |
|------|--------------|
| **Left sidebar** | Search, **Jots** (word count, diagrams, where their plans are), **Diagrams** (thumbnails of `jots/diagrams/`; drag one into the jot, or click one to edit it), **Plans** (OpenSpec changes with status and task progress, archived ones folded away), **Specs** |
| **Centre** | The open jot or OpenSpec change as a full page (edit or reading view). Changes show proposal, design, tasks and spec deltas, **read-only unless you unlock them** |
| **Right sidebar** | **Agent terminals**: tabs of real shells, one per agent session, so you can run several side by side. Hidden tabs (and a closed sidebar) keep running |

Keyboard shortcuts (`Mod` is ⌘ on macOS, Ctrl elsewhere; the `Ctrl` ones are Ctrl on macOS too, so they never clash with your browser's tab shortcuts or take a key your agent uses):

| Shortcut | Action |
|----------|--------|
| ``Ctrl+` `` | Jump between the document and the agent terminal (back to where your cursor was) |
| `Ctrl+Shift+[` / `Ctrl+Shift+]` | Previous / next: terminal tab when you're in a terminal, jot when you're in the document |
| `Ctrl+Shift+1…9` | Jump to terminal tab 1–9 |
| ``Ctrl+Shift+` `` | New terminal tab |
| `Mod+Shift+\` | Show or hide the agent terminals |
| `Mod+\` | Toggle the left sidebar |
| `Mod+E` | Switch between editing and reading view |
| `Mod+P` | Find a file in the project and peek at it, read-only (Esc goes back). `Ctrl+P` stays your shell's in a terminal; on macOS it's `⌘P` everywhere |
| `Mod+B` / `Mod+I` | Bold / italic: wraps the selection (or the word at the cursor) in `**` / `*`, or unwraps it if it's already styled |
| `[[` | Link another jot (autocomplete) |
| `@jotai …` + Enter | Ask AI to write into the jot at that spot |
| `Mod+S` | Create a new jot (existing jots and plan files autosave) |

Panel sizes and open/closed state are remembered per browser. Files changed on disk (by Claude, OpenSpec or your editor) refresh live.

### Writing

The editor is plain markdown with live previews: images and Excalidraw diagrams show underneath the line that embeds them while you type, with an **Edit diagram** button. **Equations render as you write**, as in Obsidian: inline `$…$` and `$$…$$` blocks show the rendered equation, and clicking one (or moving the cursor into it) shows the LaTeX to edit. Long titles wrap. Existing jots autosave about a second after you stop typing.

**Diagrams autosave too.** While you draw, jot saves the diagram a moment after each change (the dialog shows *Saving… / Saved*), so closing the window or the app doesn't lose your work. A local backup is kept as well; if a save ever fails, the next time you open the diagram it offers to restore it.

![The diagram editor showing Saved](docs/screenshots/14-diagram-autosave.png)

**@jotai.** On a new line type `@jotai` and what you want, for example `@jotai list the three biggest risks`, then press Enter. The line turns into an *AI thinking…* block, then the answer streams in and lands in the document at that spot. Click **Stop** to cancel. @jotai only writes text into the jot: it can't edit files or run commands.

![Equations rendered while editing](docs/screenshots/16-equation-preview.png)

![A diagram preview while editing, with a long title wrapping](docs/screenshots/12-editor-preview.png)

![@jotai thinking inside a jot](docs/screenshots/13-jotai-thinking.png)

### Keeping your jots safe

Jots are plain markdown files in your project's `jots/` folder, so they're never locked inside jot. On top of that:

- **Safe saves.** jot writes each file to a temporary copy and swaps it in, so a crash mid-save can't leave a half-written jot.
- **Trash.** Deleting a jot moves it to `jots/.trash/` instead of removing it.
- **Snapshots.** The snapshot button in the top bar (a dot means there are changes) commits `jots/` and `openspec/` to your project's git repository, and nothing else: code changes you're in the middle of, staged or not, are left alone. Add an optional note, or choose **Snapshot & push** when the repository has a remote. If the project isn't a git repo yet, the button offers to set one up.
- **History.** The history button on a jot lists its snapshots. Open one to read it and **Restore this version**. Your current version is snapshotted first, so a restore can be undone.

![The snapshot button](docs/screenshots/17-snapshots.png)

### Linking jots

Type `[[` in a jot to link another jot: pick one from the list and jot writes `[[slug]]`. `[[slug|label]]` shows your own text, and a title works too (`[[API rate limiter]]`). In reading view links open the jot, and links to jots that don't exist yet show dashed. The foot of each jot lists what it **links to** and what it's **referenced by**.

Links are between jots only: plans are tracked separately (below). `/jot-attach` follows a jot's links one level deep, so Claude gets the jots it builds on.

![A jot linking two others, with one link to a jot that doesn't exist yet](docs/screenshots/10-jot-links.png)

### Jot → plan

Click **Plan this →** on a jot. jot runs `/jot-plan <slug>` in the terminal, and Claude follows OpenSpec's propose workflow with the jot and its diagrams as context. The new change records `> Source jot: jots/<slug>.md`, the jot's frontmatter gains `plans: [<change>]`, and each links to the other: the jot lists its plans at the foot of the page, and the plan shows *From <jot>* above its files. You can also create an empty change with the **+** next to *Plans*.

**Tracking.** Each plan has a status worked out from its files, so it follows the work as Claude applies it:

| Status | Meaning |
|--------|---------|
| **Proposed** | No tasks ticked yet |
| **In progress** | Some tasks done (shown as `3/8`) |
| **Done** | Every task ticked, ready to archive |
| **Shipped** | Archived by OpenSpec (`changes/archive/<date>-<name>`) |

The status shows next to the plan in the sidebar, at the top of the plan, on the jot it came from (in the sidebar and at the foot of the page) and in `jot list`. Archived plans stay linked to their jot, with the date they shipped.

![A jot with one plan in progress and one shipped](docs/screenshots/11-plan-tracking.png)

**From jot to spec.** Specs (`openspec/specs/`) describe how the system works now; plans are the changes that get it there, and OpenSpec merges a plan's spec edits into the specs when it's archived. jot shows the whole chain: each plan at the foot of a jot names the spec it changes, and each spec shows **Shaped by**, listing the plans that changed it and the jots they came from.

![A spec showing the plan and jot that shaped it](docs/screenshots/18-spec-shaped-by.png)

**Apply builds the plan on its own branch.** jot creates a git worktree for the change at `../<repo>-worktrees/<change>` on branch `jot/<change>`, opens a terminal tab named after it, and starts your agent there: Claude Code, OpenCode or Cursor, whichever is set in Settings. The `/jot-apply` skill has the agent build the tasks, tick them, run the project's tests and checks, commit, push and open a pull request (with `gh`, if it's signed in). Because each plan has its own folder, several agents can build different plans at once without touching each other or your checkout. The plan shows **Building** and live task progress from its worktree; click it to jump back to that tab. Once the pull request is merged and pulled, **Archive** removes the worktree (keeping the branch) and archives the change.

![Apply builds a plan in its own worktree](docs/screenshots/22-apply-worktree.png)

**Plans are records.** A plan captures what was decided, so it opens read-only. The agent ticks tasks as it goes. To fix a typo or tick a task by hand, click the lock to unlock it (autosave is on while unlocked). Archived plans can't be edited at all. For a change of direction, write a new jot and plan that instead; ask your agent to draft it from the plan.

![An OpenSpec change open in the centre pane](docs/screenshots/04-plan-tasks.png)

### Peeking at code

jot is for writing, but sometimes you want to look at what an agent wrote without leaving it. Press **`Mod+P`** to find any file in the project by name (fuzzy, so `trmod` finds `notebooks/train_model.ipynb`). The file opens over the document as a read-only **peek** with syntax highlighting and `Mod+F` search. **Esc** puts it away and returns you to your jot.

- **Click a file path in a terminal** (`src/app.py`, `src/app.py:42`, or the `file://` links Claude Code prints) to peek at it in jot, at that line, instead of handing it to another app.
- **Jupyter notebooks** show as cells: markdown rendered, code highlighted, and their saved outputs (text, tables, images, errors). Nothing is run.
- The list follows `.gitignore`. Only files in the project and its plans' worktrees can be opened.

### Agent terminals

The right sidebar holds your agent terminals. Each tab is its own shell in the project, so you can run several agent sessions at once, for example one planning a jot while another applies a plan.

- **+** opens a plain shell. The **✦** button opens a new tab and starts your agent in it (whichever is chosen in Settings: Claude Code, OpenCode or Cursor).
- A tab is named after what's running in it (`claude`, `opencode`, `agent`…), with an amber dot while a program runs and green at the prompt.
- **Attach**, **Plan this →** and **Archive** run in the tab you're looking at (**Apply** opens its own tab in the plan's worktree). If it's at a shell prompt, jot starts the agent with the command; if an agent is already running there, jot types the command into it.
- Closing a tab ends its shell. Hiding the sidebar doesn't: everything keeps running.
- **Shells survive a dropped connection.** If the terminal's connection drops (say your laptop slept), the shell and any agent in it keep running, and the tab reconnects by itself and catches up on the output it missed. Anything you type meanwhile is sent once it's back.

### AI agent: Claude Code, OpenCode (incl. OpenRouter) or Cursor

jot works with [Claude Code](https://claude.com/claude-code), [OpenCode](https://opencode.ai) or [Cursor's CLI agent](https://cursor.com/cli) (`agent`). Pick one in **Settings → AI agent**, or with `jot config agent auto|claude|opencode|cursor`. **Auto** (the default) uses the first one installed, in that order. The agent is used by the terminal's **✦** button, `@jotai`, and the **Attach** and **Plan this →** buttons, which start `claude`, `opencode` or `agent` in the terminal.

**OpenCode / OpenRouter:** `npm i -g opencode-ai`, then `opencode auth login` to connect a model provider. To run models through [OpenRouter](https://openrouter.ai), choose OpenRouter in `opencode auth login` (or set `OPENROUTER_API_KEY`) and set the model in **Settings → OpenCode model**, or with `jot config opencode-model openrouter/anthropic/claude-sonnet-4.5`. OpenCode reads the same `.claude/skills/`, so `/jot-attach`, `/jot-plan` and `/jot-apply` work there too.

**Cursor:** install the CLI with `curl https://cursor.com/install -fsS | bash` and sign in with `agent login` (older installs named it `cursor-agent`; jot finds either). Pick a model in **Settings → Cursor model** or with `jot config cursor-model sonnet-4.5`; leave it empty for Cursor's default.

Each agent keeps its own model setting, so switching agents never hands one agent another's model id.

![Choosing the AI agent and its model in Settings](docs/screenshots/19-cursor-agent.png)

## Features

- **`jot init`** — Creates a single `jots/` workspace at your project root (refuses to create duplicate `jots/` folders in nested directories):
  - `jots/` — Markdown jots with YAML frontmatter
  - `jots/diagrams/` — Excalidraw `.excalidraw` source files and `.svg` renders
  - `jots/assets/` — Pasted, dropped, or uploaded images
  - `jots/config.json` — Project settings (`port: 4721`, `planner`)
  - `.claude/skills/jot-attach/SKILL.md` — Claude Code skill for attaching jots as context
  - `.claude/skills/jot-plan/SKILL.md` — Claude Code skill for turning a jot into an OpenSpec change
  - `.claude/skills/jot-apply/SKILL.md` — skill that builds a plan in its worktree, checks it, commits, pushes and opens a pull request
  - `openspec/` — set up with `openspec init` when you accept the prompt (or pass `--openspec`; skip with `--no-openspec`)
- **`jot new [title]`** — Launches the focused, tweet-style markdown composer with:
  - `[[wiki-links]]` to other jots, with autocomplete and backlinks
  - Inline/block **LaTeX equations** (KaTeX) with live preview
  - Embedded **Excalidraw** diagram modal (click any diagram chip or "Edit in Excalidraw" to re-edit)
  - Image upload via picker, drag-and-drop, or clipboard paste
- **Agent terminals & `/jot-attach`** — Tabs of real interactive PTY terminals beside your jot, so you can run several agents and `/jot-attach <slug>` (or click **Attach** / **`/jot-attach`**) to pass the jot, its Excalidraw diagram semantics, and images into Claude Code as context.

## Desktop app

jot also ships as a desktop app for macOS, Windows and Linux, built with Electron. It's the same studio in its own window, with no terminal or Node install needed. Download it from [GitHub Releases](https://github.com/dillondesilva/jot/releases):

| Platform | File |
|----------|------|
| macOS (Apple Silicon / Intel) | `Jot-<version>-mac-arm64.dmg` / `Jot-<version>-mac-x64.dmg` |
| Windows *(experimental)* | `Jot-<version>-win-x64.exe` |
| Linux | `Jot-<version>-linux-x86_64.AppImage` or `Jot-<version>-linux-amd64.deb` |

- **Start screen.** When you open the app, it asks whether to start a **New project** (⇧⌘N / Ctrl+Shift+N: choose or create its folder, and jot sets it up, with OpenSpec too if you like) or **Open project** (⌘O / Ctrl+O), and lists your recent projects. Opening a folder with no `jots/` yet offers to set it up. Each project opens in its own window.
- **Everything is bundled.** The app includes OpenSpec and the Claude Code binary that `@jotai` uses. The terminal gets an `openspec` command even if you never installed it. Your own `claude`, `git` and globally installed `openspec` are picked up from your shell's `PATH`.

![The start screen: new project or open one](docs/screenshots/21-start-screen.png)

The builds aren't code-signed or notarized yet:

- **macOS:** after dragging Jot to Applications, run `xattr -dr com.apple.quarantine /Applications/Jot.app` once. Or open Jot, then go to **System Settings → Privacy & Security** and click **Open Anyway**. (Right-click → Open no longer skips this check on macOS 15 and later.)
- **Windows:** in SmartScreen, choose **More info → Run anyway**. The terminal uses PowerShell.

The installers are large (around 200 MB) because each one includes the Claude Code binary that `@jotai` runs.

### Building the desktop app

```bash
npm install
npm run desktop          # build and run it from source
npm run dist:desktop     # package installers for this OS into release/
```

Releases are built by [`.github/workflows/release.yml`](.github/workflows/release.yml). Push a version tag and the workflow builds every platform and publishes the installers to a GitHub release:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

Running the workflow by hand (**Actions → Release desktop app → Run workflow**) builds the installers as downloadable artifacts. Fill in the tag field to publish a release as well.

## Installation

### Prerequisites

- **Node.js 20+** and **npm** (**22.20+** for the bundled OpenSpec CLI)
- **Native build tools** (only needed if `node-pty` compiles from source on your platform):
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Debian/Ubuntu):** `sudo apt install build-essential python3`
- **An AI agent** *(optional)*: the **Claude Code CLI (`claude`)**, signed in, **OpenCode** (`npm i -g opencode-ai`, then `opencode auth login`; works with OpenRouter), or **Cursor's CLI agent** (`agent`, signed in with `agent login`). Used by the agent terminals, `@jotai`, `/jot-attach`, `/jot-plan` and `/jot-apply`

[OpenSpec](https://github.com/Fission-AI/OpenSpec) (`@fission-ai/openspec`) is installed alongside jot as a dependency. jot uses an `openspec` already on your `PATH` if there is one, otherwise the bundled copy, and adds it to the terminal's `PATH`.

### Install globally from source

Clone the repository, build both the CLI and web UI, and install the `jot` command globally:

```bash
git clone <your-repo-url> jot
cd jot
npm install
npm run build
npm install -g .
```

> **Developing locally?** Use `npm link` instead of `npm install -g .` so changes you rebuild with `npm run build` take effect immediately in your global `jot` command.
>
> **Permission error (`EACCES`) on global install?** If your npm global prefix points to a system directory, use a Node version manager (`nvm`/`fnm`) or install into a user prefix on your `PATH` (for example `npm install -g --prefix ~/.local .` with `~/.local/bin` in `PATH`).

### Verify installation

```bash
jot --version
jot --help
```

### Uninstall

```bash
npm uninstall -g jot-cli
```

## Usage

Run `jot` from inside any project directory:

```bash
cd /path/to/your-project

# 1. Initialize jots/, the Claude Code skills and (optionally) OpenSpec
jot init
jot init --openspec      # set up OpenSpec without asking

# 2. Launch the minimal jot editor + side-by-side terminal for a new jot
jot new
jot new "API rate limiter"

# 3. Open existing jots, or list them with their plans' status
jot open
jot list

# 4. View or update settings
jot config
jot config port 4800
jot config planner none  # hide plans (or: openspec)
jot config agent cursor    # AI agent: auto, claude, opencode or cursor
jot config opencode-model openrouter/anthropic/claude-sonnet-4.5  # OpenCode via OpenRouter
jot config cursor-model sonnet-4.5   # or "default" to clear
```

Click **Attach** to run `/jot-attach <slug>` in the terminal, or **Plan this →** to run `/jot-plan <slug>`. If the terminal is at a shell prompt, jot starts the agent (`claude`, `opencode` or `agent`) with the command; if it's already running, it types the command into it.

## Development

```bash
npm run dev       # Runs backend API/PTY server (4722) + Vite HMR UI (4721)
npm run typecheck # Typechecks both UI and CLI/server
npm run build     # Builds dist/ui and dist/server
```
