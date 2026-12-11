// Copies the Moon-style puppet pipeline from the studio repo into motion-studio/engine-res/engine, so the app ships it.
// Layout mirrors the repo root, which is what the pipeline's scripts expect:
//   engine/packages/<shared|engine|renderer|backend>/   built code + package.json
//   engine/node_modules/                                 @studio/* copies, gsap, @resvg/resvg-js (+ win32 binary), zod
//   engine/productions/lib/                              director, stills, pose test, After Effects export
//   engine/productions/christmas-s1/                     the reference job (scripts and timing only, no client art)
//   engine/tools/                                        rigging, mouth, lip-sync and transcription scripts + rig examples
//   engine/docs/REDMOON_PRODUCTION_GUIDE.md
// Run: npm run engine   (after `npm run build` in the repo root)
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
// One level down: the packager drops a node_modules folder sitting at the top of a copied folder.
const OUT = path.resolve(__dirname, '..', 'engine-res', 'engine');
const keep = f => !/\.(map|d\.ts|tsbuildinfo)$/.test(f) && !f.endsWith('.d.ts.map');
const copy = (from, to, filter = () => true) => fs.cpSync(from, to, { recursive: true, filter: s => fs.statSync(s).isDirectory() || filter(path.basename(s)) });

fs.rmSync(OUT, { recursive: true, force: true });
for (const name of ['shared', 'engine', 'renderer', 'backend']) {
  const src = path.join(REPO, 'packages', name);
  if (!fs.existsSync(path.join(src, 'dist'))) throw new Error(`packages/${name}/dist is missing: run npm run build in ${REPO}`);
  const pj = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  // only what the pipeline needs at run time; the backend server's own dependencies are not shipped
  const slim = { name: pj.name, version: pj.version, type: pj.type, main: pj.main, exports: pj.exports };
  if (name === 'backend') delete slim.exports;   // the pipeline imports backend files by path (dist/import/rigPackage.js)
  for (const dest of [path.join(OUT, 'packages', name), path.join(OUT, 'node_modules', '@studio', name)]) {
    copy(path.join(src, 'dist'), path.join(dest, 'dist'), keep);
    fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(slim, null, 2));
  }
}
for (const dep of ['gsap', 'zod', '@resvg/resvg-js', '@resvg/resvg-js-win32-x64-msvc']) {
  const src = path.join(REPO, 'node_modules', dep);
  if (!fs.existsSync(src)) throw new Error(`node_modules/${dep} is missing in ${REPO}`);
  copy(src, path.join(OUT, 'node_modules', dep));
}
copy(path.join(REPO, 'productions', 'lib'), path.join(OUT, 'productions', 'lib'));
copy(path.join(REPO, 'productions', 'christmas-s1'), path.join(OUT, 'productions', 'christmas-s1'));
const TOOLS = ['ai_inspect.py', 'ai_layers.py', 'ai_rig.py', 'mouth_fit.py', 'mouth_reg.py', 'mouth_sheet.py', 'lipsync.py', 'transcribe.py', 'render_bg.py', 'render_bg_layers.py'];
fs.mkdirSync(path.join(OUT, 'tools'), { recursive: true });
for (const t of TOOLS) fs.copyFileSync(path.join(REPO, 'tools', t), path.join(OUT, 'tools', t));
copy(path.join(REPO, 'tools', 'rigs'), path.join(OUT, 'tools', 'rigs'));
fs.mkdirSync(path.join(OUT, 'docs'), { recursive: true });
fs.copyFileSync(path.join(REPO, 'docs', 'REDMOON_PRODUCTION_GUIDE.md'), path.join(OUT, 'docs', 'REDMOON_PRODUCTION_GUIDE.md'));
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({ name: 'redmoon-puppet-engine', private: true, type: 'module' }, null, 2));

const size = d => fs.readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`engine bundled: ${(size(OUT) / 1e6).toFixed(1)} MB at ${OUT}`);
