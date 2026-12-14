# jot

A combined CLI and minimal web studio for writing short technical markdown notes (**jots**) with embedded **images**, **KaTeX equations**, and **Excalidraw diagrams**, then turning them into **OpenSpec plans** — with a minimisable live terminal, a Claude chat panel, and the `/jot-attach` and `/jot-plan` Claude Code skills.

![jot studio: jots and plans on the left, the jot in the centre, diagrams on the right](docs/screenshots/01-three-pane.png)

## The studio

The web studio is laid out like an Obsidian vault:

| Pane | What's there |
|------|--------------|
| **Left sidebar** | Search, **Jots** (word count, diagrams, where their plans are), **Plans** (OpenSpec changes with status and task progress, archived ones folded away), **Specs** |
| **Centre** | The open jot or OpenSpec change as a full page (edit or reading view). Changes show proposal, design, tasks and spec deltas, **read-only unless you unlock them** |
| **Right sidebar** | **Diagrams** (thumbnails of `jots/diagrams/`; drag one into the jot or click + to insert) and **Chat** |
| **Terminal drawer** | A real PTY at the bottom. Minimise it to a one-line strip; it keeps running |

Keyboard shortcuts (`Mod` is ⌘ on macOS, Ctrl elsewhere):

| Shortcut | Action |
|----------|--------|
| ``Ctrl+` `` | Toggle the terminal drawer |
| `Mod+\` | Toggle the left sidebar |
| `Mod+Shift+\` | Toggle the right sidebar |
| `Mod+Shift+L` | Open chat |
| `Mod+E` | Switch between editing and reading view |
| `[[` | Link another jot (autocomplete) |
| `Mod+S` | Create a new jot (existing jots and plan files autosave) |

Panel sizes and open/closed state are remembered per browser. Files changed on disk (by Claude, OpenSpec or your editor) refresh live.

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

**Plans are records.** A plan captures what was decided, so it opens read-only. **Apply** and **Archive** run the OpenSpec skills in the terminal, and Claude ticks tasks as it goes. To fix a typo or tick a task by hand, click the lock to unlock it (autosave is on while unlocked). Archived plans can't be edited at all. For a change of direction, write a new jot and plan that instead; the chat's *Write a follow-up jot* action helps.

![An OpenSpec change open in the centre pane](docs/screenshots/04-plan-tasks.png)

### Chat

The **Chat** tab is Claude Code running in your project through the Claude Agent SDK, so it sees the same skills, `CLAUDE.md` and OpenSpec setup. The open jot or plan, your selection and its diagrams are attached as context chips, with quick actions such as *Tighten this jot*, *Poke holes*, *Plan this jot* and *What's next?*.

- **Ask** mode (default) shows every edit or command as an approval card with a diff.
- **Auto-edit** mode applies file edits without asking (commands still ask).

Chat uses your existing Claude Code sign-in and is billed like any Claude Code session.

![Chat asking to approve an edit](docs/screenshots/06-chat-approval.png)

## Features

- **`jot init`** — Creates a single `jots/` workspace at your project root (refuses to create duplicate `jots/` folders in nested directories):
  - `jots/` — Markdown jots with YAML frontmatter
  - `jots/diagrams/` — Excalidraw `.excalidraw` source files and `.svg` renders
  - `jots/assets/` — Pasted, dropped, or uploaded images
  - `jots/config.json` — Project settings (`port: 4721`, `planner`)
  - `.claude/skills/jot-attach/SKILL.md` — Claude Code skill for attaching jots as context
  - `.claude/skills/jot-plan/SKILL.md` — Claude Code skill for turning a jot into an OpenSpec change
  - `openspec/` — set up with `openspec init` when you accept the prompt (or pass `--openspec`; skip with `--no-openspec`)
- **`jot new [title]`** — Launches the focused, tweet-style markdown composer with:
  - `[[wiki-links]]` to other jots, with autocomplete and backlinks
  - Inline/block **LaTeX equations** (KaTeX) with live preview
  - Embedded **Excalidraw** diagram modal (click any diagram chip or "Edit in Excalidraw" to re-edit)
  - Image upload via picker, drag-and-drop, or clipboard paste
- **Side-by-side Terminal & `/jot-attach`** — Real interactive PTY terminal right beside your jot so you can launch `claude` and run `/jot-attach <slug>` (or click **Attach** / **`/jot-attach`**) to pass the jot, its Excalidraw diagram semantics, and images into Claude Code as context.

## Desktop app

jot also ships as a desktop app for macOS, Windows and Linux, built with Electron. It's the same studio in its own window, with no terminal or Node install needed. Download it from [GitHub Releases](https://github.com/dillondesilva/jot/releases):

| Platform | File |
|----------|------|
| macOS (Apple Silicon / Intel) | `Jot-<version>-mac-arm64.dmg` / `Jot-<version>-mac-x64.dmg` |
| Windows *(experimental)* | `Jot-<version>-win-x64.exe` |
| Linux | `Jot-<version>-linux-x86_64.AppImage` or `Jot-<version>-linux-amd64.deb` |

- **Open a folder** (⌘O / Ctrl+O) to work in a project. If it has no `jots/` yet, jot offers to set it up, with OpenSpec too. Each project opens in its own window, and the app reopens your last project on launch.
- **Everything is bundled.** The app includes OpenSpec and the Claude Code binary for the chat panel. The terminal gets an `openspec` command even if you never installed it. Your own `claude`, `git` and globally installed `openspec` are picked up from your shell's `PATH`.
- **Chat** uses your existing Claude Code sign-in, as in the browser version.

The builds aren't code-signed or notarized yet:

- **macOS:** after dragging Jot to Applications, run `xattr -dr com.apple.quarantine /Applications/Jot.app` once, or right-click the app and choose **Open**.
- **Windows:** in SmartScreen, choose **More info → Run anyway**. The terminal uses PowerShell.

The installers are large (around 200 MB) because each one includes the Claude Code binary that the chat panel runs.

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
- **Claude Code CLI (`claude`)** *(optional)* — for running Claude Code in the terminal with `/jot-attach` and `/jot-plan`, and signed in for the chat panel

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
```

Click **Attach** to run `/jot-attach <slug>` in the terminal, or **Plan this →** to run `/jot-plan <slug>`. If the terminal is at a shell prompt, jot starts `claude` with the command; if Claude is already running, it types the command into it.

## Development

```bash
npm run dev       # Runs backend API/PTY server (4722) + Vite HMR UI (4721)
npm run typecheck # Typechecks both UI and CLI/server
npm run build     # Builds dist/ui and dist/server
```
