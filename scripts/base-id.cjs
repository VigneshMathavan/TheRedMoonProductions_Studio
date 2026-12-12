// The "base" of a build: everything an app update does NOT replace. Electron itself, the bundled tools and the
// installer/updater helper. Two builds with the same base can be moved between with the small app update; a
// different base needs the full installer. Written into the packaged app as resources/base.json.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function baseId(unpackedDir) {
  const h = crypto.createHash('sha256');
  h.update('app exe signed\n');   // marks builds whose Redmoon Motion Studio.exe is signed, so they get a new full installer
  h.update('electron ' + require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version + '\n');
  for (const f of ['installer/Setup.cs', 'installer/setup.xaml', 'installer/app.manifest']) h.update(f + ' ' + crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex') + '\n');
  // the tools: every file's path and size (hashing 3 GB of contents on each build would add minutes)
  const tools = path.join(unpackedDir, 'resources', 'tools');
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f); else h.update(path.relative(tools, f).replace(/\\/g, '/') + ' ' + fs.statSync(f).size + '\n');
    }
  };
  if (fs.existsSync(tools)) walk(tools);
  return h.digest('hex').slice(0, 16);
}

function stamp(unpackedDir, version) {
  const base = baseId(unpackedDir);
  fs.writeFileSync(path.join(unpackedDir, 'resources', 'base.json'), JSON.stringify({ base, version }, null, 2));
  return base;
}

module.exports = { baseId, stamp };
