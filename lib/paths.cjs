// Where everything lives.
// Installed (Program Files, read-only): projects and settings go to <home>\Redmoon Motion Studio, and the tools
// that ship inside the installer are read from <install>\resources\tools.
// Portable (a "data" folder sits next to the .exe): everything stays in that folder, so copying it moves it all.
const path = require('node:path');
const fs = require('node:fs');
const { app } = require('electron');

const ROOT = path.join(__dirname, '..');
const os = require('node:os');
const besideExe = path.join(path.dirname(process.execPath), 'data');
const DATA = !app.isPackaged ? path.join(ROOT, 'data')
  : fs.existsSync(besideExe) ? besideExe
  : path.join(os.homedir(), 'Redmoon Motion Studio');
const BUNDLED_TOOLS = app.isPackaged ? path.join(process.resourcesPath, 'tools') : null;
const P = {
  root: ROOT,
  data: DATA,
  resources: path.join(ROOT, 'resources'),
  skills: path.join(ROOT, 'skills'),
  engine: app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(ROOT, 'engine-res', 'engine'),   // the Moon-style puppet pipeline, built by scripts/bundle-engine.cjs
  tools: path.join(DATA, 'tools'),
  bundledTools: BUNDLED_TOOLS && fs.existsSync(BUNDLED_TOOLS) ? BUNDLED_TOOLS : null,
  bin: path.join(DATA, 'tools', '_bin'),
  workspace: path.join(DATA, 'workspace'),
  projects: path.join(DATA, 'workspace', 'projects'),
  settings: path.join(DATA, 'settings.json'),
};
for (const k of ['data', 'tools', 'bin', 'workspace', 'projects']) fs.mkdirSync(P[k], { recursive: true });

function readJSON(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJSON(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
/** true when `child` is inside `parent` (used to keep file access inside the workspace). */
function inside(parent, child) { const r = path.relative(parent, child); return !!r && !r.startsWith('..') && !path.isAbsolute(r); }

module.exports = { P, readJSON, writeJSON, inside };
