// node-pty ships its macOS/Linux spawn-helper without the executable bit in some
// releases, which breaks every terminal with "posix_spawnp failed". Restore it.
// Runs after npm install, and from electron-builder before packaging.
const fs = require("node:fs");
const path = require("node:path");

function fixPtyHelper(nodeModulesDir) {
  const root = path.join(nodeModulesDir, "node-pty");
  const dirs = [path.join(root, "build", "Release")];
  const prebuilds = path.join(root, "prebuilds");
  if (fs.existsSync(prebuilds)) {
    for (const entry of fs.readdirSync(prebuilds)) dirs.push(path.join(prebuilds, entry));
  }
  for (const dir of dirs) {
    const file = path.join(dir, "spawn-helper");
    if (fs.existsSync(file)) fs.chmodSync(file, 0o755);
  }
}

module.exports = fixPtyHelper;
// electron-builder beforePack hook
module.exports.default = async function beforePack() {
  fixPtyHelper(path.join(__dirname, "..", "node_modules"));
};

if (require.main === module) {
  // npm sets INIT_CWD to the folder npm install ran in; fall back to this package
  try {
    fixPtyHelper(path.join(__dirname, "..", "node_modules"));
    fixPtyHelper(path.join(__dirname, "..", ".."));
  } catch {
    // Never fail an install over this; the server fixes it at runtime too
  }
}
