// Clients and their videos. A client is Motion Design's <Brand>: a folder with client.json and brand/ (the brand kit
// every video for that client shares). Each video is a subfolder laid out like a Motion Design project: assets, sounds,
// out, scripts, references/ (this video's reference files), .claude/skills (a junction to the app's bundled skills)
// and .studio/ (step, Claude session id, the composed system prompt, links and notes). A video's slug is
// "<Client>/<Video>"; the app keys sessions, outputs and logs by it.
const fs = require('node:fs');
const path = require('node:path');
const { P, readJSON, writeJSON } = require('./paths.cjs');
const tools = require('./tools.cjs');

const STEPS = ['Setup', 'Brief', 'Assets', 'Ending', 'Storyboard', 'Build', 'Render', 'Sound'];
const formats = () => readJSON(path.join(P.resources, 'formats.json'), { families: [] }).families;
function findFormat(id) { for (const f of formats()) for (const x of f.formats) if (x.id === id) return { ...x, family: f.name }; return null; }

const dir = slug => path.join(P.projects, ...String(slug).split('/'));
const clientOf = slug => String(slug).split('/')[0];
const clientDir = client => path.join(P.projects, client);
const clientFile = client => path.join(clientDir(client), 'client.json');
const brandDir = client => path.join(clientDir(client), 'brand');
const RESERVED = new Set(['brand', 'client.json']);

/** Client puppet scenes run the studio's puppet pipeline, whose scripts expect the repo layout. The project gets
 *  that layout: editable copies of the director scripts, the Python tools and the reference job, plus links to the
 *  app's prebuilt engine packages and libraries. Safe to call again: it only fills what is missing or broken. */
function ensurePuppet(slug) {
  const root = dir(slug), E = P.engine;
  if (!fs.existsSync(path.join(E, 'packages'))) return false;
  for (const name of ['packages', 'node_modules']) {
    const link = path.join(root, name);
    if (fs.existsSync(link)) continue;
    try { fs.unlinkSync(link); } catch {}   // a link left pointing at an older install
    fs.symlinkSync(path.join(E, name), link, 'junction');
  }
  const copyOnce = (from, to) => { if (!fs.existsSync(path.join(root, to))) fs.cpSync(path.join(E, from), path.join(root, to), { recursive: true }); };
  copyOnce('productions/lib', 'productions/lib');
  copyOnce('productions/christmas-s1', 'productions/christmas-s1');
  copyOnce('tools', 'tools');
  copyOnce('docs', 'docs');
  for (const d of ['imports', 'exports', 'projects']) fs.mkdirSync(path.join(root, d), { recursive: true });
  return true;
}
const metaFile = slug => path.join(dir(slug), '.studio', 'project.json');
function slugify(name) { return name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').slice(0, 60) || 'Untitled'; }

const subdirs = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };
const newest = (a, b) => (b.updated || '').localeCompare(a.updated || '');
const unique = (base, taken) => { let s = base, n = 2; while (taken(s)) s = `${base} ${n++}`; return s; };

/** Projects made before clients existed sit directly in projects/. Each becomes a client with that one video.
 *  The Claude conversation id is dropped because the folder moved (the app's own log of the conversation stays). */
function migrate() {
  for (const name of subdirs(P.projects)) {
    if (fs.existsSync(clientFile(name)) || !fs.existsSync(path.join(P.projects, name, '.studio', 'project.json'))) continue;
    const tmp = path.join(P.projects, `${name}.moving`);
    fs.renameSync(path.join(P.projects, name), tmp);
    fs.mkdirSync(brandDir(name), { recursive: true });
    const video = RESERVED.has(name.toLowerCase()) ? `${name} video` : name;
    fs.renameSync(tmp, path.join(clientDir(name), video));
    const meta = readJSON(path.join(clientDir(name), video, '.studio', 'project.json'), {});
    writeJSON(clientFile(name), { slug: name, name: meta.name || name, created: meta.created || new Date().toISOString(), updated: meta.updated });
    Object.assign(meta, { slug: `${name}/${video}`, client: name, sessionId: null });
    writeJSON(path.join(clientDir(name), video, '.studio', 'project.json'), meta);
  }
}

/** Every video of one client, newest first. */
function videos(client) {
  return subdirs(clientDir(client)).map(v => readJSON(metaFile(`${client}/${v}`), null)).filter(Boolean).sort(newest);
}
/** Every client, newest activity first, with its videos. */
function clients() {
  migrate();
  return subdirs(P.projects).filter(c => fs.existsSync(clientFile(c))).map(c => {
    const vids = videos(c), meta = readJSON(clientFile(c), {});
    return { ...meta, slug: c, updated: [meta.updated, ...vids.map(v => v.updated)].filter(Boolean).sort().pop(), videos: vids };
  }).sort(newest);
}
function getClient(client) { const m = readJSON(clientFile(client), null); return m && { ...m, slug: client }; }
function createClient({ name }) {
  const clean = slugify(name || '');
  if (!name || !name.trim()) throw new Error('Give the client a name');
  const slug = unique(clean, s => fs.existsSync(clientDir(s)) || fs.existsSync(clientDir(s + '.moving')));
  fs.mkdirSync(brandDir(slug), { recursive: true });
  const meta = { slug, name: name.trim(), created: new Date().toISOString(), updated: new Date().toISOString() };
  writeJSON(clientFile(slug), meta);
  return meta;
}
function get(slug) { return readJSON(metaFile(slug), null); }
function save(meta) { meta.updated = new Date().toISOString(); writeJSON(metaFile(meta.slug), meta); return meta; }

function linkSkills(slug) {
  const link = path.join(dir(slug), '.claude', 'skills');
  if (fs.existsSync(link)) return;
  fs.mkdirSync(path.dirname(link), { recursive: true });
  try { fs.symlinkSync(P.skills, link, 'junction'); } catch { fs.cpSync(P.skills, link, { recursive: true }); }
}

function create({ client, name, formatId, brief }) {
  const fmt = findFormat(formatId); if (!fmt) throw new Error('Pick a format first');
  if (!client || !getClient(client)) throw new Error('This client folder is missing');
  const v = unique(slugify(name), s => RESERVED.has(s.toLowerCase()) || fs.existsSync(path.join(clientDir(client), s)));
  const slug = `${client}/${v}`;
  fs.mkdirSync(path.join(dir(slug), 'references'), { recursive: true });
  for (const sub of ['assets', 'sounds', 'out', '.studio']) fs.mkdirSync(path.join(dir(slug), sub), { recursive: true });
  const scripts = path.join(P.skills, 'motion-design', 'scripts');
  if (fs.existsSync(scripts)) fs.cpSync(scripts, path.join(dir(slug), 'scripts'), { recursive: true });
  linkSkills(slug);
  if (formatId === 'puppet-scene') ensurePuppet(slug);
  return save({ slug, client, name: name.trim() || v, formatId, format: fmt.name, family: fmt.family, step: 0, brief: brief || '', sessionId: null, created: new Date().toISOString() });
}

/** What Claude is told about the client and this video. Motion Design stays the process: the brand kit is its Step 2
 *  (Assets) for this <Brand>, and the references feed Step 1 (Brief) and Step 4 (Storyboard). */
function clientSection(meta) {
  const client = getClient(clientOf(meta.slug)) || { name: clientOf(meta.slug) };
  const brandPath = brandDir(clientOf(meta.slug)).replace(/\\/g, '/');
  const brand = describeBrand(clientOf(meta.slug)), refs = describeRefs(meta.slug);
  const siblings = videos(clientOf(meta.slug)).filter(v => v.slug !== meta.slug).map(v => `${v.name} (${v.format})`);
  return [
    '# Client and video',
    `- Client: ${client.name}. This is Motion Design's \`<Brand>\`. This video: ${meta.name}. The working folder is this video's own folder; Motion Design's \`<Brand>/assets\`, \`sounds\` and \`out\` are the ones in it.`,
    siblings.length ? `- Other videos for this client (separate conversations, do not change their files): ${siblings.join(', ')}.` : '',
    `- Brand kit, shared by every video for this client, read-only: \`${brandPath}\``,
    brand.length ? brand.join('\n') : '- (The brand kit is empty so far.)',
    '- Motion Design Step 2 (Assets) for this video starts from the brand kit: show its inventory table with verdicts first, then ask only for what is missing or not good enough for this video. Never ask again for a file the brand kit already has. Copy the brand files this video uses into its `assets/` (with node cpSync) and work from the copies. If the user wants a file added to the brand kit, tell them to drop it on the Brand kit page.',
    '- References for this video only. They are direction (look, pacing, motion, tone, structure), not assets: never put another brand\'s logo, footage, music or characters from a reference into this video. Read every one in Step 1 (Brief) and say in the brief table which reference drives what; use them again when writing the Step 4 storyboard. You cannot watch video or hear audio: for a clip, pull frames with ffmpeg and look at them; for an audio file, measure it (length, tempo, loudness) and say what you could not judge; for a link, you cannot open it, so ask the user to describe it or add a screenshot or the file. Say which references you could not check.',
    refs.length ? refs.join('\n') : '- (No references yet. The user adds them on the References page; a message tells you when they do.)',
  ].filter(Boolean).join('\n');
}

/** The system prompt for a video: studio rules, then Motion Design itself, then the format profile, client and references. */
function composePrompt(meta) {
  const fmt = findFormat(meta.formatId) || {};
  const rules = fs.readFileSync(path.join(P.resources, 'studio-rules.md'), 'utf8');
  const skill = fs.readFileSync(path.join(P.skills, 'motion-design', 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  const profile = [
    '# Format profile for this project',
    `- Video: ${meta.name}`,
    `- Format: ${fmt.name} (${fmt.family}). ${fmt.summary || ''}`,
    `- Defaults: aspect ${fmt.aspect}, length ${fmt.length}, ${fmt.fps} fps. Confirm or change them in the brief.`,
    `- Skills to draw on (in .claude/skills): ${(fmt.skills || []).join(', ')}. Read the ones you need before the storyboard.`,
    ...(fmt.rules || []).map(r => `- Added rule: ${r}`),
    ...(meta.formatId === 'puppet-scene' && ensurePuppet(meta.slug) ? [
      '- Puppet pipeline: this project folder is laid out like the studio repo the redmoon-puppet-production skill describes: `productions/lib/` (director, stills, pose test, After Effects export), `productions/christmas-s1/` (the reference job), `tools/` (rigging, mouth, lip-sync, transcription scripts and rig examples), `docs/REDMOON_PRODUCTION_GUIDE.md`, `packages/` and `node_modules/` (the prebuilt engine, linked from the app). Put the client package in `imports/<scene>/`, new scenes in `productions/<scene>/`, deliveries in `exports/` and copy finished review files into `out/` so the user sees them.',
      '- Skip the skill\'s one-time setup: the engine is already built and nothing needs installing. Use `python` where the skill writes `./.venv-tools/Scripts/python.exe`, and `node` as written.',
    ] : []),
    fmt.length && !/^8/.test(fmt.length) ? '- This format replaces only the 8–20 s length default; every other Motion Design rule still applies.' : '',
  ].filter(Boolean).join('\n');
  // Commands that expand a variable are refused (Claude Code cannot check them first), so the paths are written out.
  const env = tools.env();
  const toolPaths = ['CHROME', 'PIPER_VOICES', 'REDMOON_PY_EXTRAS'].filter(k => env[k])
    .map(k => `- ${k}: \`${env[k].replace(/\\/g, '/')}\``).join('\n');
  const pathNote = toolPaths ? `\n\n# Tool paths on this PC\nUse these literal paths in commands instead of \`$VARIABLES\` (a command with a variable is refused).\n${toolPaths}` : '';
  const file = path.join(dir(meta.slug), '.studio', 'system-prompt.md');
  fs.writeFileSync(file, `${rules}\n\n---\n\n# Motion Design skill (primary rulebook)\n\nThe skill's own folder is .claude/skills/motion-design (references/, templates/, scripts/).\n\n${skill}\n\n---\n\n${profile}\n\n${clientSection(meta)}${pathNote}\n`);
  return file;
}

/** Newest review files in out/ for the preview panel. */
function outputs(slug) {
  const out = path.join(dir(slug), 'out'); const res = [];
  const walk = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 2) walk(f, depth + 1); continue; }
      const ext = path.extname(e.name).toLowerCase();
      const kind = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext) ? 'image' : ['.mp4', '.webm', '.mov'].includes(ext) ? 'video' : null;
      if (!kind) continue;
      const st = fs.statSync(f);
      res.push({ path: f, rel: path.relative(out, f).replace(/\\/g, '/'), kind, size: st.size, mtime: st.mtimeMs });
    }
  };
  if (fs.existsSync(out)) walk(out, 0);
  return res.sort((a, b) => b.mtime - a.mtime).slice(0, 200);
}

// ---------------------------------------------------------------- brand kit and references
const KINDS = { image: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.avif', '.bmp', '.tif', '.tiff'], video: ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v'],
  audio: ['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg'], pdf: ['.pdf'], document: ['.md', '.txt', '.docx', '.doc', '.rtf', '.fdx', '.fountain'], font: ['.ttf', '.otf', '.woff', '.woff2'], design: ['.ai', '.psd', '.fig', '.eps', '.sketch', '.xd'] };
const kindOf = f => Object.keys(KINDS).find(k => KINDS[k].includes(path.extname(f).toLowerCase())) || 'file';
/** Files under a folder (two levels deep), newest first. Hidden files and the app's own folders are left out. */
function listFiles(root) {
  const res = [];
  const walk = (d, depth) => {
    for (const e of (() => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } })()) {
      if (e.name.startsWith('.')) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 2) walk(f, depth + 1); continue; }
      const st = fs.statSync(f);
      res.push({ path: f, rel: path.relative(root, f).replace(/\\/g, '/'), kind: kindOf(e.name), size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(root, 0);
  return res.sort((a, b) => b.mtime - a.mtime);
}
/** Copies files or folders the user picked into a folder; a name already there gets a number. Returns the new names. */
function addFiles(dest, sources) {
  fs.mkdirSync(dest, { recursive: true });
  const added = [];
  for (const src of sources || []) {
    if (!src || !fs.existsSync(src)) continue;
    const ext = fs.statSync(src).isDirectory() ? '' : path.extname(src), base = path.basename(src, ext);
    const name = unique(base, n => fs.existsSync(path.join(dest, n + ext))) + ext;
    fs.cpSync(src, path.join(dest, name), { recursive: true });
    added.push(name);
  }
  return added;
}
const brandFiles = client => listFiles(brandDir(client));
function addBrand(client, sources) {
  if (!getClient(client)) throw new Error('This client folder is missing');
  const added = addFiles(brandDir(client), sources);
  const m = readJSON(clientFile(client), {}); m.updated = new Date().toISOString(); writeJSON(clientFile(client), m);
  return added;
}

const refDir = slug => path.join(dir(slug), 'references');
const notesFile = slug => path.join(dir(slug), '.studio', 'references.json');
const refItems = slug => readJSON(notesFile(slug), { items: [] }).items;
function references(slug) { return { files: listFiles(refDir(slug)), items: refItems(slug) }; }
function addRefFiles(slug, sources) { const a = addFiles(refDir(slug), sources); touch(slug); return a; }
function addRefItem(slug, { url, text }) {
  url = (url || '').trim(); text = (text || '').trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Error('Paste a full link that starts with http:// or https://');
  if (!url && !text) throw new Error('Paste a link or write a note');
  const items = refItems(slug), item = { id: Date.now().toString(36), type: url ? 'link' : 'note', url: url || undefined, text: text || undefined, added: new Date().toISOString() };
  items.unshift(item); writeJSON(notesFile(slug), { items }); touch(slug);
  return item;
}
/** Removing a reference never destroys it: files move to .studio/removed-references, links and notes are kept there too. */
function removeRef(slug, { id, file }) {
  const bin = path.join(dir(slug), '.studio', 'removed-references'); fs.mkdirSync(bin, { recursive: true });
  if (file) {
    const f = path.resolve(refDir(slug), file);
    if (!f.startsWith(refDir(slug) + path.sep) || !fs.existsSync(f)) throw new Error('That reference is already gone');
    fs.renameSync(f, path.join(bin, unique(path.basename(f), n => fs.existsSync(path.join(bin, n)))));
  } else {
    const items = refItems(slug), gone = items.find(i => i.id === id);
    if (gone) fs.appendFileSync(path.join(bin, 'links-and-notes.jsonl'), JSON.stringify(gone) + '\n');
    writeJSON(notesFile(slug), { items: items.filter(i => i.id !== id) });
  }
  touch(slug);
}
function touch(slug) { const m = get(slug); if (m) save(m); }

/** One line per reference for Claude: where a file is and what kind it is, or the link and note as written. */
function describeRefs(slug) {
  const { files, items } = references(slug);
  return [...files.map(f => `- file \`references/${f.rel}\` (${f.kind})`), ...items.map(i => i.type === 'link' ? `- link ${i.url}${i.text ? ` (note: ${i.text})` : ''}` : `- note: ${i.text}`)];
}
const describeBrand = client => brandFiles(client).map(f => `- \`${f.rel}\` (${f.kind})`);

/** Conversation log kept by the app, so reopening a project shows what was said. */
const logFile = slug => path.join(dir(slug), '.studio', 'conversation.jsonl');
function appendLog(slug, entry) { fs.appendFileSync(logFile(slug), JSON.stringify({ ...entry, at: Date.now() }) + '\n'); }
function readLog(slug) {
  try { return fs.readFileSync(logFile(slug), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}

module.exports = { clients, videos, getClient, createClient, clientOf, brandDir, brandFiles, addBrand, references, addRefFiles, addRefItem, removeRef, describeRefs, describeBrand, kindOf, ensurePuppet, STEPS, formats, findFormat, get, save, create, composePrompt, outputs, dir, appendLog, readLog };
