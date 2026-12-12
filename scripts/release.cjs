// Publishes a new version of Redmoon Motion Studio as a GitHub release that installed copies pick up on their next start.
//
//   1. set the new version:            npm version patch --no-git-tag-version   (or minor / major)
//   2. write what changed (optional):  release-notes.md, one line per change
//   3. publish:                        $env:GH_TOKEN = '<token>'; npm run release
//
// What it does: packages the app, stamps its base, makes the small app update (resources/app + engine), builds and
// signs the full installer only when the base changed since the last release (otherwise the release points to the
// last full installer, and new installs update themselves on first start), writes update.json and signs it with the
// Apex Digital Systems key, commits nothing, pushes the code and tags v<version>, then uploads the release to the
// releases repository (lib/updater-repo.json), the same way Zoro Gaming does: one hidden draft, every file checked
// after upload, made public only when all of them are there, so installed copies never see a half-finished update.
//
// Uploading needs a GitHub token in the GH_TOKEN environment variable with "Contents: Read and write" on the releases
// repository. It is read from the environment only and never written anywhere.
//   $env:GH_TOKEN = '<token>'; npm run release
//
//   --upload-only     upload what is already in dist/release-<version> (when a release built fine but the upload broke)
//   --feed <folder>   write the release into a local folder instead of GitHub (for trying updates out)
//   --skip-build      reuse dist/win-unpacked as it is
//   --full            build a new full installer even when the bundled tools did not change
//   --add-full        add a full installer to the version that is already published (npm run release:add-full):
//                     builds it without a token, then uploads it and the re-signed update.json when GH_TOKEN is set
//   --notes-file <f>  release notes (default: release-notes.md if present, else the commit subjects since the last tag)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const has = k => process.argv.includes(k);
const pkg = require(path.join(ROOT, 'package.json'));
const version = pkg.version, tag = 'v' + version;
const REPO = require(path.join(ROOT, 'lib', 'updater-repo.json')).repo;
const FEED = arg('--feed') ? path.resolve(arg('--feed')) : null;
const UNPACKED = path.join(ROOT, 'dist', 'win-unpacked');
const OUT = path.join(ROOT, 'dist', 'release-' + version);
const SEVEN = require.resolve('7zip-bin').replace(/index\.js$/, '') + 'win\\x64\\7za.exe';
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...o });
const out = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8' }).trim();
const step = s => console.log(`\n- ${s}`);
const UPLOAD_ONLY = has('--upload-only');
const sha256 = f => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

// ---------------------------------------------------------------- GitHub (the releases repository)
const [OWNER, NAME] = REPO.split('/');
const API = `https://api.github.com/repos/${REPO}`;
const auth = () => ({ Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'redmoon-motion-studio-release', 'X-GitHub-Api-Version': '2022-11-28' });
async function gh(url, init = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...init, headers: { ...auth(), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
      if (r.status >= 500) throw new Error(`GitHub answered ${r.status}`);
      return r;
    } catch (e) {
      last = e;
      if (i < tries - 1) { console.log(`  connection problem (${e.cause?.code ?? e.message}); trying again in ${5 * (i + 1)} seconds`); await new Promise(r => setTimeout(r, 5000 * (i + 1))); }
    }
  }
  throw new Error(`could not reach GitHub after ${tries} tries (${last?.cause?.code ?? last?.message})`);
}
/** Streams one file into a release (files here are up to 1.5 GB, so not through fetch, which would hold it all and can time out). */
function uploadAsset(id, file) {
  const https = require('node:https');
  const size = fs.statSync(file).size, name = path.basename(file);
  return new Promise((res, rej) => {
    const req = https.request({ method: 'POST', host: 'uploads.github.com', path: `/repos/${OWNER}/${NAME}/releases/${id}/assets?name=${encodeURIComponent(name)}`,
      headers: { ...auth(), 'Content-Type': 'application/octet-stream', 'Content-Length': size } }, r => {
      let body = ''; r.on('data', d => { body += d; }); r.on('end', () => { try { res({ status: r.statusCode, json: JSON.parse(body) }); } catch { res({ status: r.statusCode, json: {} }); } });
    });
    req.on('error', rej);
    let sent = 0, last = 0;
    fs.createReadStream(file, { highWaterMark: 1 << 20 }).on('data', d => {
      sent += d.length; const now = Date.now();
      if (now - last > 2000) { last = now; process.stdout.write(`\r    ${(sent / 1048576).toFixed(0)} of ${(size / 1048576).toFixed(0)} MB`); }
    }).on('end', () => process.stdout.write(`\r    ${(size / 1048576).toFixed(0)} of ${(size / 1048576).toFixed(0)} MB\n`)).pipe(req);
  });
}
async function publish(files, notesText) {
  const repo = await gh(API);
  const info = await repo.json();
  if (repo.status === 404) throw new Error(`github.com/${REPO} was not found, or the token cannot see it. Check the name in lib/updater-repo.json and that the token has access to it.`);
  if (!repo.ok) throw new Error(`GitHub refused the token: ${info.message || repo.status}`);
  if (info.private) throw new Error(`github.com/${REPO} is private, so installed copies could not download updates from it. Make it public.`);
  if (!info.permissions?.push) throw new Error(`The token cannot write to github.com/${REPO}. Give it "Contents: Read and write" on that repository.`);
  if (!info.size && !(await gh(`${API}/commits?per_page=1`)).ok) throw new Error(`github.com/${REPO} is empty. Add a README on GitHub first (a release needs one commit to point at).`);

  const list = await (await gh(`${API}/releases?per_page=50`)).json();
  const mine = list.filter(r => r.tag_name === tag);
  const live = mine.find(r => !r.draft);
  if (live) throw new Error(live.assets.length >= files.length ? `${tag} is already published. Raise the version before releasing again.` : `${tag} is public on GitHub but incomplete. Fix it on its release page, or raise the version.`);
  for (const d of mine) { console.log(`  removing an unfinished draft of ${tag}`); await gh(`${API}/releases/${d.id}`, { method: 'DELETE' }); }

  console.log(`  creating a draft release for ${tag}`);
  const made = await gh(`${API}/releases`, { method: 'POST', body: JSON.stringify({ tag_name: tag, name: `Redmoon Motion Studio ${version}`, body: notesText, draft: true }) });
  const rel = await made.json();
  if (!rel.id) throw new Error(`GitHub would not create the release: ${rel.message || made.status}`);
  for (const f of files) {
    console.log(`  uploading ${path.basename(f)}`);
    let up;
    for (let i = 0; i < 2; i++) { try { up = await uploadAsset(rel.id, f); break; } catch (e) { if (i) throw e; console.log(`  connection problem (${e.code || e.message}); trying again`); } }
    if (up.json.size !== fs.statSync(f).size) throw new Error(`"${path.basename(f)}" did not upload fully (${up.json.message || up.status}). Run "npm run release:finish" to try again.`);
  }
  console.log('  all files are up; making the release public');
  const pub = await gh(`${API}/releases/${rel.id}`, { method: 'PATCH', body: JSON.stringify({ draft: false, make_latest: 'true' }) });
  if (!pub.ok) throw new Error(`Could not make the release public (GitHub answered ${pub.status}). Run "npm run release:finish".`);
}

(async () => {
  if (has('--add-full')) return addFull();
  if (!FEED) {
    if (!process.env.GH_TOKEN) throw new Error(`Set GH_TOKEN to a GitHub token that can write to github.com/${REPO} first:  $env:GH_TOKEN = '<token>'`);
    if (!UPLOAD_ONLY) {
      if (out('git', ['status', '--porcelain'])) throw new Error('Commit your changes first; a release is made from a clean working tree.');
      if (out('git', ['tag', '--list', tag])) throw new Error(`${tag} already exists. Raise the version first: npm version patch --no-git-tag-version`);
    }
  }
  if (UPLOAD_ONLY) return finishUpload();
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });

  if (!has('--skip-build')) { step('packaging the app'); run(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'dir']); }
  const base = require('./base-id.cjs').stamp(UNPACKED, version);
  console.log('  base ' + base);

  step('app update (app + engine)');
  const appName = `Redmoon-Motion-Studio-${version}-app.7z`;
  const appFile = path.join(OUT, appName);
  run(SEVEN, ['a', '-t7z', '-mx=7', '-mmt=on', '-bso0', '-bsp0', appFile, 'resources\\app', 'resources\\engine'], { cwd: UNPACKED });
  if (!fs.existsSync(appFile)) throw new Error('7-Zip finished but the app update was not written. Nothing was published.');
  console.log(`  ${(fs.statSync(appFile).size / 1048576).toFixed(0)} MB`);

  // the last release, to see whether its full installer still fits this base
  let prev = null;
  try {
    if (FEED) prev = JSON.parse(fs.readFileSync(path.join(FEED, 'update.json'), 'utf8'));
    else { const r = await fetch(`https://github.com/${REPO}/releases/latest/download/update.json`); if (r.ok) prev = await r.json(); }
  } catch { prev = null; }
  const url = name => FEED ? name : `https://github.com/${REPO}/releases/download/${tag}/${name}`;

  let full, fullFile = null;
  if (prev && prev.base === base && prev.full && !has('--full')) {
    step(`bundled tools unchanged since ${prev.full.version}: reusing that full installer`);
    full = prev.full;
  } else {
    step('full installer (the bundled tools or Electron changed)');
    const name = `Redmoon-Motion-Studio-Setup-${version}.exe`;
    fullFile = path.join(OUT, name);
    run(process.execPath, [path.join(__dirname, 'build-setup.cjs'), '--sign', '--out', fullFile]);
    full = { url: url(name), size: fs.statSync(fullFile).size, sha256: await sha256(fullFile), version };
  }

  step('release notes');
  let notes = '';
  const nf = arg('--notes-file') || (fs.existsSync(path.join(ROOT, 'release-notes.md')) ? path.join(ROOT, 'release-notes.md') : null);
  if (nf) notes = fs.readFileSync(nf, 'utf8').trim();
  else {
    let range = 'HEAD';
    try { range = out('git', ['describe', '--tags', '--abbrev=0']) + '..HEAD'; } catch { /* first release */ }
    try { notes = out('git', ['log', range, '--pretty=format:- %s', '--no-merges']).split('\n').slice(0, 12).join('\n'); } catch { notes = ''; }
  }
  console.log(notes || '(none)');

  step('update.json, signed by Apex Digital Systems');
  for (const f of [appFile, fullFile].filter(Boolean)) if (!fs.existsSync(f)) throw new Error(`${path.basename(f)} disappeared from dist/release-${version} during the build (was the folder cleaned while this ran?). Run the release again.`);
  const manifest = { version, base, published: new Date().toISOString().slice(0, 10), notes,
    app: { url: url(appName), size: fs.statSync(appFile).size, sha256: await sha256(appFile) }, full };
  const manFile = path.join(OUT, 'update.json');
  fs.writeFileSync(manFile, JSON.stringify(manifest, null, 2));
  signManifest(manFile);

  const files = [manFile, manFile + '.sig', appFile, ...(fullFile ? [fullFile] : [])];
  if (FEED) {
    step('writing the local feed');
    fs.mkdirSync(FEED, { recursive: true });
    for (const f of files) fs.copyFileSync(f, path.join(FEED, path.basename(f)));
    if (!fullFile && prev && prev.full && !fs.existsSync(path.join(FEED, prev.full.url))) console.log('  note: the reused full installer is not in the feed folder');
    console.log(`  ${FEED}`);
    return;
  }

  fs.writeFileSync(path.join(OUT, 'notes.md'), (notes || 'Maintenance release.') + `\n\nInstalled copies update themselves on their next start.${fullFile ? `\nNew PCs: download ${path.basename(fullFile)}.` : `\nNew PCs: install ${full.version} from its release; it updates itself to ${version} on first start.`}\n`);

  step('code: pushing and tagging the code repository');
  run('git', ['push', 'origin', 'HEAD']);
  run('git', ['tag', '-a', tag, '-m', `Redmoon Motion Studio ${version}`]);
  run('git', ['push', 'origin', tag]);
  await finishUpload();
})().catch(e => { console.error('\nRelease stopped: ' + e.message); process.exit(1); });

async function finishUpload() {
  step(`publishing ${tag} to github.com/${REPO}`);
  const files = ['update.json', 'update.json.sig', `Redmoon-Motion-Studio-${version}-app.7z`, `Redmoon-Motion-Studio-Setup-${version}.exe`]
    .map(n => path.join(OUT, n)).filter(f => fs.existsSync(f));
  if (files.length < 3) throw new Error(`dist/release-${version} is incomplete. Run "npm run release" to build it.`);
  // the signed list must name exactly these files
  const m = JSON.parse(fs.readFileSync(files[0], 'utf8'));
  if (m.version !== version) throw new Error(`update.json is for ${m.version}, not ${version}. Run "npm run release" again.`);
  if (await sha256(path.join(OUT, `Redmoon-Motion-Studio-${version}-app.7z`)) !== m.app.sha256) throw new Error('The app update does not match update.json. Run "npm run release" again.');
  await publish(files, fs.readFileSync(path.join(OUT, 'notes.md'), 'utf8'));
  console.log(`\nPublished: https://github.com/${REPO}/releases/tag/${tag}\nInstalled copies offer it on their next start.`);
}

/** Signs update.json with the Apex Digital Systems key and checks it the way the app will. */
function signManifest(manFile) {
  const ps = `$c = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert | Where-Object Subject -like 'CN=Apex Digital Systems*' | Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $c) { throw 'No Apex Digital Systems code-signing certificate on this PC' }
$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)
$sig = $rsa.SignData([IO.File]::ReadAllBytes($env:MAN), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
[IO.File]::WriteAllText($env:MAN + '.sig', [Convert]::ToBase64String($sig))`;
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, MAN: manFile } });
  // check it the way the app will, with the public certificate that ships inside the app
  const key = new crypto.X509Certificate(fs.readFileSync(path.join(ROOT, 'build', 'apex-digital-systems.cer'))).publicKey;
  if (!crypto.verify('sha256', fs.readFileSync(manFile), key, Buffer.from(fs.readFileSync(manFile + '.sig', 'utf8'), 'base64'))) throw new Error('The update.json signature does not verify');
  console.log('  signature verified with the public certificate');
}

/** Adds a full installer to an already published version: builds it (no token needed), points update.json at it,
 *  re-signs that, then uploads the installer and swaps update.json and its signature on the release. */
async function addFull() {
  const manFile = path.join(OUT, 'update.json');
  if (!fs.existsSync(manFile)) throw new Error(`dist/release-${version} has no update.json. Publish ${version} first with "npm run release".`);
  const m = JSON.parse(fs.readFileSync(manFile, 'utf8'));
  if (m.version !== version) throw new Error(`update.json is for ${m.version}, not ${version}.`);
  const name = `Redmoon-Motion-Studio-Setup-${version}.exe`, fullFile = path.join(OUT, name);
  if (m.full && m.full.version === version && fs.existsSync(fullFile)) {
    step(`${name} is already built`);
    if (await sha256(fullFile) !== m.full.sha256) throw new Error(`${name} does not match update.json. Delete it and run again.`);
  } else {
    step(`full installer for ${version}`);
    run(process.execPath, [path.join(__dirname, 'build-setup.cjs'), '--sign', '--out', fullFile]);
    if (!fs.existsSync(fullFile)) throw new Error(`${name} was not written. Nothing was changed on GitHub.`);
    const base = require('./base-id.cjs').baseId(UNPACKED);
    if (base !== m.base) throw new Error(`This build's base (${base}) is not the base ${version} was published with (${m.base}). dist/win-unpacked changed since the release; publish a new version instead.`);
    m.full = { url: `https://github.com/${REPO}/releases/download/${tag}/${name}`, size: fs.statSync(fullFile).size, sha256: await sha256(fullFile), version };
    fs.writeFileSync(manFile, JSON.stringify(m, null, 2));
    step('update.json now points new PCs at this installer; signing it again');
    signManifest(manFile);
    fs.writeFileSync(path.join(OUT, 'notes.md'), (m.notes || 'Maintenance release.') + `\n\nInstalled copies update themselves on their next start.\nNew PCs: download ${name}.\n`);
  }
  if (!process.env.GH_TOKEN) { console.log(`\nBuilt ${fullFile}\nTo upload it, set GH_TOKEN and run "npm run release:add-full" again (it will not build twice).`); return; }

  step(`adding it to ${tag} on github.com/${REPO}`);
  const r = await gh(`${API}/releases/tags/${tag}`);
  const rel = await r.json();
  if (!r.ok || !rel.id) throw new Error(`${tag} was not found on GitHub (${rel.message || r.status}).`);
  if (rel.draft) throw new Error(`${tag} is still a draft. Run "npm run release:finish" first.`);
  const asset = n => rel.assets.find(a => a.name === n);
  const drop = async n => { const a = asset(n); if (a) { const d = await gh(`${API}/releases/assets/${a.id}`, { method: 'DELETE' }); if (!d.ok) throw new Error(`Could not remove the old ${n} (GitHub answered ${d.status}).`); } };
  const put = async f => {
    console.log(`  uploading ${path.basename(f)}`);
    let up;
    for (let i = 0; i < 2; i++) { try { up = await uploadAsset(rel.id, f); break; } catch (e) { if (i) throw e; console.log(`  connection problem (${e.code || e.message}); trying again`); } }
    if (up.json.size !== fs.statSync(f).size) throw new Error(`"${path.basename(f)}" did not upload fully (${up.json.message || up.status}). Run "npm run release:add-full" again.`);
  };
  // the installer goes up first, so update.json never names a file that is not there yet
  if (asset(name)?.size === fs.statSync(fullFile).size) console.log(`  ${name} is already on the release`);
  else { await drop(name); await put(fullFile); }
  await drop('update.json'); await drop('update.json.sig');
  await put(manFile); await put(manFile + '.sig');
  const body = await gh(`${API}/releases/${rel.id}`, { method: 'PATCH', body: JSON.stringify({ body: fs.readFileSync(path.join(OUT, 'notes.md'), 'utf8') }) });
  if (!body.ok) console.log(`  note: the release text was not updated (GitHub answered ${body.status})`);
  console.log(`\nDone: https://github.com/${REPO}/releases/tag/${tag}\nNew PCs now download ${name}.`);
}
