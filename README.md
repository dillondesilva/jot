# jot

A combined CLI and minimal web studio for writing short, tweet-sized technical markdown notes (**jots**) with embedded **images**, **KaTeX equations**, and **Excalidraw diagrams** — paired with a side-by-side live terminal and the `/jot-attach` Claude Code skill.

## Features

- **`jot init`** — Creates a single `jots/` workspace at your project root (refuses to create duplicate `jots/` folders in nested directories):
  - `jots/` — Markdown jots with YAML frontmatter
  - `jots/diagrams/` — Excalidraw `.excalidraw` source files and `.svg` renders
  - `jots/assets/` — Pasted, dropped, or uploaded images
  - `jots/config.json` — Project settings (default `maxWords: 800`, `port: 4721`)
  - `.claude/skills/jot-attach/SKILL.md` — Claude Code skill for attaching jots as context
- **`jot new [title]`** — Launches the focused, tweet-style markdown composer with:
  - Live radial word counter ring enforcing the configurable max word limit (default **800 words**)
  - Inline/block **LaTeX equations** (KaTeX) with live preview
  - Embedded **Excalidraw** diagram modal (click any diagram chip or "Edit in Excalidraw" to re-edit)
  - Image upload via picker, drag-and-drop, or clipboard paste
  - System & project settings modal for adjusting `maxWords`
- **Side-by-side Terminal & `/jot-attach`** — Real interactive PTY terminal right beside your jot so you can launch `claude` and run `/jot-attach <slug>` (or click **Attach** / **`/jot-attach`**) to pass the jot, its Excalidraw diagram semantics, and images into Claude Code as context.

## Installation

### Prerequisites

- **Node.js 20+** and **npm**
- **Native build tools** (only needed if `node-pty` compiles from source on your platform):
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Debian/Ubuntu):** `sudo apt install build-essential python3`
- **Claude Code CLI (`claude`)** *(optional)* — for running Claude Code in the side-by-side terminal with `/jot-attach`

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

# 1. Initialize jots/ and the /jot-attach Claude Code skill
jot init

# 2. Launch the minimal jot editor + side-by-side terminal for a new jot
jot new
jot new "API rate limiter"

# 3. Open existing jots or list them in the terminal
jot open
jot list

# 4. View or update system settings (e.g. max word limit)
jot config
jot config maxWords 500
jot config maxWords 800 --system
```

Inside the side-by-side terminal, start `claude` and run `/jot-attach <slug>` (or `/jot-attach latest`) — or click the **Attach** button in the composer — to load your jot, Excalidraw diagrams, and images as context.

## Development

```bash
npm run dev       # Runs backend API/PTY server (4722) + Vite HMR UI (4721)
npm run typecheck # Typechecks both UI and CLI/server
npm run build     # Builds dist/ui and dist/server
```
