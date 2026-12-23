export interface RecentProject {
  path: string;
  name: string;
  openedAt: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const PLUS_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;
const FOLDER_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>`;

/** Links use the `jot-action:` scheme, which the main process intercepts on navigation. */
export function renderWelcomePage(opts: { recent: RecentProject[]; version: string; platform: string; error?: string }): string {
  const recent = opts.recent
    .map(
      (p) => `
      <a class="recent" href="jot-action://open-recent?path=${encodeURIComponent(p.path)}" title="${escapeHtml(p.path)}">
        <span class="name">${escapeHtml(p.name)}</span>
        <span class="path">${escapeHtml(p.path)}</span>
      </a>`
    )
    .join("");

  const mod = opts.platform === "darwin" ? "⌘" : "Ctrl+";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:" />
<title>jot</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    background: #fafaf9; color: #1c1917; -webkit-user-select: none; user-select: none;
    -webkit-app-region: drag;
  }
  main { width: 460px; -webkit-app-region: no-drag; }
  .logo { width: 44px; height: 44px; border-radius: 11px; background: #1c1917; color: #fcd34d;
    display: flex; align-items: center; justify-content: center; margin-bottom: 18px; }
  h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 6px; }
  p.sub { margin: 0 0 26px; color: #78716c; font-size: 14px; line-height: 1.5; }
  .primary { display: inline-flex; align-items: center; gap: 8px; background: #1c1917; color: #fff;
    text-decoration: none; padding: 9px 16px; border-radius: 8px; font-size: 14px; font-weight: 500; }
  .primary:hover { background: #292524; }
  .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .action { display: flex; flex-direction: column; gap: 4px; padding: 14px; border-radius: 10px; text-decoration: none;
    color: inherit; border: 1px solid #e7e5e4; background: #fff; }
  .action:hover { border-color: #d6d3d1; background: #fafaf9; }
  .action.new { background: #1c1917; border-color: #1c1917; color: #fff; }
  .action.new:hover { background: #292524; }
  .action .title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
  .action .desc { font-size: 12px; line-height: 1.45; color: #a8a29e; }
  .action.new .desc { color: #a8a29e; }
  .action .key { margin-left: auto; font-size: 11px; font-weight: 400; color: #a8a29e; }
  h2 { margin: 34px 0 8px; font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #a8a29e; }
  .recent { display: block; padding: 8px 10px; margin: 0 -10px; border-radius: 8px; text-decoration: none; color: inherit; }
  .recent:hover { background: #f0efed; }
  .name { display: block; font-size: 14px; font-weight: 500; }
  .path { display: block; font-size: 12px; color: #a8a29e; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .error { margin-top: 18px; padding: 10px 12px; border-radius: 8px; background: #fef2f2; color: #b91c1c; font-size: 13px;
    -webkit-user-select: text; user-select: text; }
  footer { margin-top: 34px; font-size: 11px; color: #d6d3d1; }
</style>
</head>
<body>
<main>
  <div class="logo">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12.67 19a2 2 0 0 0 1.416-.588l6.154-6.172a6 6 0 0 0-8.49-8.49L5.586 9.914A2 2 0 0 0 5 11.328V18a1 1 0 0 0 1 1z"/>
      <path d="M16 8 2 22"/><path d="M17.5 15H9"/>
    </svg>
  </div>
  <h1>jot</h1>
  <p class="sub">Write jots, sketch diagrams and turn them into OpenSpec plans with your coding agent. Start a new project or open one you have.</p>
  <div class="actions">
    <a class="action new" href="jot-action://new-project">
      <span class="title">${PLUS_ICON} New project…<span class="key">${opts.platform === "darwin" ? "⇧⌘N" : "Ctrl+Shift+N"}</span></span>
      <span class="desc">Choose a folder, and jot sets it up.</span>
    </a>
    <a class="action" href="jot-action://open-folder">
      <span class="title">${FOLDER_ICON} Open project…<span class="key">${mod}O</span></span>
      <span class="desc">Open a folder that already has jots, or any code project.</span>
    </a>
  </div>
  ${opts.error ? `<div class="error">${escapeHtml(opts.error)}</div>` : ""}
  ${recent ? `<h2>Recent projects</h2>${recent}` : ""}
  <footer>jot ${escapeHtml(opts.version)}</footer>
</main>
</body>
</html>`;
}
