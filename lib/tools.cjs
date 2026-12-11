// Tool manager: downloads each tool from its official source into data/tools/<id>, and builds the PATH
// and environment Claude's commands run with. Without the Node.js tool, the app's Electron stands in as node.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawn } = require('node:child_process');
const { P, readJSON } = require('./paths.cjs');

const manifest = () => readJSON(path.join(P.resources, 'tools.json'), { tools: [] }).tools;
// A tool that shipped inside the installer is used from the install folder; anything fetched later goes to the data folder.
const ownDir = id => path.join(P.tools, id);
const manifestTool = id => manifest().find(x => x.id === id);
function dirOf(id) {
  const t = manifestTool(id);
  if (P.bundledTools && t && fs.existsSync(path.join(P.bundledTools, id, t.check))) return path.join(P.bundledTools, id);
  return ownDir(id);
}
const installed = t => fs.existsSync(path.join(dirOf(t.id), t.check));

function list() {
  return manifest().map(t => ({ id: t.id, name: t.name, group: t.group, purpose: t.purpose, source: t.source, sizeMB: t.sizeMB, installed: installed(t) }));
}

function download(url, dest, onProgress, signal) {
  return new Promise((ok, fail) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const get = (u, hops) => {
      const req = https.get(u, { headers: { 'User-Agent': 'RedmoonMotionStudio' } }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 8) { res.resume(); return get(new URL(res.headers.location, u).toString(), hops + 1); }
        if (res.statusCode !== 200) { res.resume(); return fail(new Error(`Download failed (${res.statusCode}) for ${u}`)); }
        const total = +res.headers['content-length'] || 0; let got = 0;
        const file = fs.createWriteStream(dest + '.part');
        res.on('data', c => { got += c.length; onProgress?.(got, total); });
        res.pipe(file);
        file.on('finish', () => file.close(() => { fs.renameSync(dest + '.part', dest); ok(); }));
        file.on('error', fail); res.on('error', fail);
      });
      req.on('error', fail);
      signal?.addEventListener('abort', () => { req.destroy(new Error('Cancelled')); });
    };
    get(url, 0);
  });
}

function run(cmd, args, cwd, onLine) {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    const feed = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => onLine?.(l));
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('error', fail);
    p.on('close', c => c === 0 ? ok() : fail(new Error(`${path.basename(cmd)} exited with code ${c}`)));
  });
}

/** Unzip with the tar.exe that ships with Windows 10+; `flatten` lifts a single top-level folder. */
async function unzip(zip, dir, flatten) {
  const tmp = path.join(dir, '_unzip');
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  // Windows' own bsdtar reads .zip; a GNU tar earlier on PATH (Git for Windows) would not.
  await run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp], dir);
  let src = tmp; const top = fs.readdirSync(tmp);
  if (flatten && top.length === 1 && fs.statSync(path.join(tmp, top[0])).isDirectory()) src = path.join(tmp, top[0]);
  for (const name of fs.readdirSync(src)) { const to = path.join(dir, name); fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(path.join(src, name), to); }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(zip, { force: true });
}

const jobs = new Map();   // id -> AbortController
async function install(id, report) {
  const t = manifest().find(x => x.id === id); if (!t) throw new Error('Unknown tool ' + id);
  if (jobs.has(id)) return;
  for (const need of t.needs || []) if (!installed(manifestTool(need))) throw new Error(`Get ${manifestTool(need).name} first`);
  const ac = new AbortController(); jobs.set(id, ac);
  const dir = ownDir(id); fs.mkdirSync(dir, { recursive: true });
  const n = t.steps.length;
  try {
    for (let i = 0; i < n; i++) {
      const s = t.steps[i], base = i / n, span = 1 / n;
      if (s.download) {
        report({ id, phase: 'Downloading', progress: base });
        if (!fs.existsSync(path.join(dir, s.file))) await download(s.download, path.join(dir, s.file), (got, total) => report({ id, phase: 'Downloading', progress: base + span * (total ? got / total : 0), got, total }), ac.signal);
      } else if (s.unzip) {
        report({ id, phase: 'Unpacking', progress: base });
        await unzip(path.join(dir, s.unzip), dir, s.flatten);
      } else if (s.copyResource) {
        // Small adapters kept in the app's resources (e.g. hfroot: a HyperFrames "checkout" for skills that expect one).
        // Stored as _node_modules, because packagers drop folders named node_modules.
        const to = path.join(dir, s.to);
        fs.cpSync(path.join(P.resources, s.copyResource), to, { recursive: true });
        if (fs.existsSync(path.join(to, '_node_modules'))) { fs.rmSync(path.join(to, 'node_modules'), { recursive: true, force: true }); fs.renameSync(path.join(to, '_node_modules'), path.join(to, 'node_modules')); }
      } else if (s.copy) {
        fs.cpSync(path.join(dir, s.copy), path.join(dir, s.to), { recursive: true });
      } else if (s.pth) {
        // Lets the read-only Python of an installed app also load packages the AI extras tool put in the user's folder.
        fs.writeFileSync(path.join(dir, s.pth), "import os, sys; p = os.environ.get('REDMOON_PY_EXTRAS'); p and os.path.isdir(p) and sys.path.append(p)\n");
      } else if (s.enableSite) {
        const f = path.join(dir, s.enableSite);
        fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^#\s*import site/m, 'import site'));
      } else if (s.run) {
        report({ id, phase: 'Setting up', progress: base });
        // "@python/python.exe" runs another installed tool's program; anything else is relative to this tool's folder.
        const exe = s.run[0].startsWith('@') ? path.join(dirOf(s.run[0].slice(1).split('/')[0]), s.run[0].slice(1).split('/').slice(1).join('/')) : path.join(dir, s.run[0]);
        await run(exe, s.run.slice(1), dir, line => report({ id, phase: 'Setting up', progress: base, line }));
      }
      if (ac.signal.aborted) throw new Error('Cancelled');
    }
    if (!installed(t)) throw new Error(`${t.name} finished but ${t.check} is missing`);
    report({ id, phase: 'Installed', progress: 1, done: true });
  } catch (e) {
    report({ id, phase: 'Failed', error: e.message, done: true });
  } finally { jobs.delete(id); }
}
function cancel(id) { jobs.get(id)?.abort(); }

/** node shims so `node scripts/render.mjs` runs on the app's own Electron, on PCs without Node installed. */
function writeNodeShims() {
  const exe = process.execPath;
  fs.writeFileSync(path.join(P.bin, 'node.cmd'), `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" %*\r\n`);
  fs.writeFileSync(path.join(P.bin, 'node'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${exe.replace(/\\/g, '/')}" "$@"\n`);
}

/** Environment for Claude's commands: tool folders first on PATH, plus the tool-specific variables. */
function env() {
  writeNodeShims();
  const dirs = [], extra = {};
  for (const t of manifest()) {
    if (!installed(t)) continue;
    const d = dirOf(t.id);
    if (t.bin) dirs.push(path.join(d, t.bin));
    for (const b of t.extraBin || []) dirs.push(path.join(d, b));
    for (const [k, v] of Object.entries(t.env || {})) extra[k] = path.join(d, v);
    Object.assign(extra, t.set || {});
  }
  // The real Node.js (with npm) wins when it is installed; otherwise the app's own Electron stands in as node.
  dirs.push(P.bin);
  const key = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  const e = { ...process.env, ...extra };
  delete e.ELECTRON_RUN_AS_NODE;
  e[key] = [...dirs, process.env[key] || ''].join(path.delimiter);
  return e;
}

module.exports = { list, install, cancel, env };
