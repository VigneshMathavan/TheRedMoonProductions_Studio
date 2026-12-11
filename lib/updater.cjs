// Updates from the GitHub releases of the studio's repository.
//
// Every release carries update.json and update.json.sig. The .sig is an RSA signature made with the Apex Digital
// Systems code-signing key (which never leaves the build PC); the public certificate ships inside the app, so an
// update.json that was not signed by that key is ignored, wherever it came from.
//
// update.json: { version, base, notes, published,
//                app:  { url, size, sha256 }            the app and engine only (a few hundred MB unpacked)
//                full: { url, size, sha256, version } } the full installer whose bundled tools match `base`
// `base` names the parts an app update does not replace (Electron, the bundled tools, the installer itself). When the
// installed base matches, the small app update is enough; otherwise the full installer runs, and the app picks up
// any app update after it restarts.
const { app, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { P, readJSON } = require('./paths.cjs');

const REPO = require('./updater-repo.json').repo;   // where releases are published
const FEED = process.env.STUDIO_UPDATE_FEED || `https://github.com/${REPO}/releases/latest/download/`;
const STUB = 'Uninstall Redmoon Motion Studio.exe';
const installDir = path.dirname(process.execPath);
const work = path.join(os.tmpdir(), 'Redmoon Motion Studio Update');

const publicKey = (() => {
  try { return new crypto.X509Certificate(fs.readFileSync(path.join(P.root, 'build', 'apex-digital-systems.cer'))).publicKey; }
  catch { return null; }
})();

/** Updates only make sense for an installed copy (the installer's helper sits beside the app). */
function canUpdate() {
  if (process.env.STUDIO_UPDATE_FEED) return true;
  return app.isPackaged && fs.existsSync(path.join(installDir, STUB));
}
const localBase = () => readJSON(path.join(process.resourcesPath || '', 'base.json'), {}).base || '';

function newer(a, b) {
  const pa = String(a).split(/[.-]/).map(n => parseInt(n, 10) || 0), pb = String(b).split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

async function get(url, ms) {
  if (!/^https?:/.test(url)) return fs.readFileSync(url);   // a local test feed
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await net.fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'RedmoonMotionStudio-Updater', 'Cache-Control': 'no-cache' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}
const join = (base, name) => /^https?:/.test(base) ? base + name : path.join(base, name);

let found = null;   // the release on offer, once checked

/** Looks for a newer release. Resolves to null when this is the newest, or an offer the window can show. */
async function check({ timeout = 6000 } = {}) {
  if (!canUpdate()) return { state: 'unavailable', version: app.getVersion() };
  if (!publicKey) throw new Error('The update key is missing from this copy of the app');
  const [body, sig] = await Promise.all([get(join(FEED, 'update.json'), timeout), get(join(FEED, 'update.json.sig'), timeout)]);
  if (!body) return { state: 'current', version: app.getVersion() };   // no release published yet
  if (!sig || !crypto.verify('sha256', body, publicKey, Buffer.from(sig.toString('utf8').trim(), 'base64')))
    throw new Error('The latest release is not signed by Apex Digital Systems, so it was not offered');
  const m = JSON.parse(body.toString('utf8'));
  if (!newer(m.version, app.getVersion())) { found = null; return { state: 'current', version: app.getVersion() }; }
  const kind = m.app && m.base && m.base === localBase() ? 'app' : 'full';
  const pkg = kind === 'app' ? m.app : m.full;
  if (!pkg || !pkg.url || !/^[0-9a-f]{64}$/.test(pkg.sha256 || '')) throw new Error('The latest release has no usable download');
  found = { kind, version: m.version, notes: String(m.notes || '').trim(), published: m.published || '', size: pkg.size || 0, pkg };
  return { state: 'available', current: app.getVersion(), version: m.version, notes: found.notes, published: found.published, size: found.size, kind };
}

let downloading = null;
/** Downloads the offered release into the temp folder, checking its fingerprint. onProgress gets { got, size }. */
function download(onProgress) {
  if (!found) return Promise.reject(new Error('Check for updates first'));
  if (downloading) return downloading;
  const { pkg } = found;
  const name = path.basename(new URL(pkg.url, 'https://x/').pathname) || 'update.bin';
  const dest = path.join(work, decodeURIComponent(name));
  downloading = (async () => {
    fs.mkdirSync(work, { recursive: true });
    // a finished download from an earlier try is reused when its fingerprint still matches
    if (fs.existsSync(dest) && fs.statSync(dest).size === pkg.size && await sha256(dest) === pkg.sha256) { onProgress({ got: pkg.size, size: pkg.size }); return dest; }
    const part = dest + '.part';
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(part);
    let got = 0, last = 0;
    try {
      if (!/^https?:/.test(pkg.url)) {
        const src = path.isAbsolute(pkg.url) ? pkg.url : join(FEED, pkg.url);
        for await (const chunk of fs.createReadStream(src, { highWaterMark: 1 << 20 })) { hash.update(chunk); got += chunk.length; if (!out.write(chunk)) await new Promise(r => out.once('drain', r)); onProgress({ got, size: pkg.size }); }
      } else {
        const r = await net.fetch(pkg.url, { headers: { 'User-Agent': 'RedmoonMotionStudio-Updater' } });
        if (!r.ok) throw new Error(`The download failed (GitHub answered ${r.status})`);
        const size = +r.headers.get('content-length') || pkg.size;
        for await (const chunk of r.body) {
          const b = Buffer.from(chunk); hash.update(b); got += b.length;
          if (!out.write(b)) await new Promise(res => out.once('drain', res));
          const now = Date.now(); if (now - last > 120) { last = now; onProgress({ got, size }); }
        }
      }
      await new Promise((res, rej) => out.end(e => e ? rej(e) : res()));
    } catch (e) { out.destroy(); fs.rmSync(part, { force: true }); throw e; }
    if (hash.digest('hex') !== pkg.sha256) { fs.rmSync(part, { force: true }); throw new Error('The download did not match the signed release, so it was thrown away. Try again.'); }
    fs.rmSync(dest, { force: true }); fs.renameSync(part, dest);
    onProgress({ got: pkg.size, size: pkg.size });
    return dest;
  })().finally(() => { downloading = null; });
  return downloading;
}

function sha256(file) {
  return new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
}

/**
 * Hands over to the installer window, which waits for this app to close, swaps the files and opens the app again.
 * Windows asks for permission first (shown as Apex Digital Systems). Resolves once the installer has started; the
 * caller then quits. Rejects if the permission prompt was declined.
 */
function apply(file) {
  if (!found) throw new Error('Check for updates first');
  const exe = found.kind === 'app' ? path.join(installDir, STUB) : file;
  const args = found.kind === 'app'
    ? ['--apply', file, '--dir', installDir, '--version', found.version, '--sha256', found.pkg.sha256, '--wait', String(process.pid)]
    : ['--update', '--dir', installDir, '--wait', String(process.pid)];
  // Start-Process goes through the Windows shell, which shows the permission prompt the installer asks for.
  const quoted = args.map(a => `'${String(a).replace(/'/g, "''")}'`).join(',');
  const ps = `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList (${quoted} | ForEach-Object { if ($_ -match '\\s') { '"' + $_ + '"' } else { $_ } })`;
  return new Promise((res, rej) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true });
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('error', rej);
    p.on('exit', code => code === 0 ? res() : rej(new Error(/cancel/i.test(err) ? 'The update needs your permission. Nothing was changed.' : 'The installer could not start: ' + err.trim().split('\n')[0])));
  });
}

module.exports = { check, download, apply, canUpdate, REPO };
