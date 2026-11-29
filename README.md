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

## Quick Start

```bash
npm install
npm run build
```

Link `jot` locally (or run via `npm run jot -- <command>`):

```bash
npm link
```

### Usage

```bash
# 1. Initialize jots/ and the /jot-attach Claude Code skill in your project
jot init

# 2. Launch the minimal jot editor + side-by-side terminal for a new jot
jot new
jot new "API rate limiter"

# 3. Open existing jots
jot open
jot list

# 4. View or update system settings (e.g. max word limit)
jot config
jot config maxWords 500
jot config maxWords 800 --system
```

### Development

```bash
npm run dev       # Runs backend API/PTY server (4722) + Vite HMR UI (4721)
npm run typecheck # Typechecks both UI and CLI/server
npm run build     # Builds dist/ui and dist/server
```
