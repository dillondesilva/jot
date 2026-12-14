export interface RecentProject {
  path: string;
  name: string;
  openedAt: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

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
  main { width: 420px; -webkit-app-region: no-drag; }
  .logo { width: 44px; height: 44px; border-radius: 11px; background: #1c1917; color: #fcd34d;
    display: flex; align-items: center; justify-content: center; margin-bottom: 18px; }
  h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 6px; }
  p.sub { margin: 0 0 26px; color: #78716c; font-size: 14px; line-height: 1.5; }
  .primary { display: inline-flex; align-items: center; gap: 8px; background: #1c1917; color: #fff;
    text-decoration: none; padding: 9px 16px; border-radius: 8px; font-size: 14px; font-weight: 500; }
  .primary:hover { background: #292524; }
  .hint { margin-left: 10px; color: #a8a29e; font-size: 12px; }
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
  <p class="sub">Open a project folder to write jots, sketch diagrams and turn them into OpenSpec plans with Claude.</p>
  <a class="primary" href="jot-action://open-folder">Open folder…</a><span class="hint">${mod}O</span>
  ${opts.error ? `<div class="error">${escapeHtml(opts.error)}</div>` : ""}
  ${recent ? `<h2>Recent</h2>${recent}` : ""}
  <footer>jot ${escapeHtml(opts.version)}</footer>
</main>
</body>
</html>`;
}
