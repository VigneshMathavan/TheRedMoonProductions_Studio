// Publishes a new version of Redmoon Motion Studio as a GitHub release that installed copies pick up on their next start.
//
//   1. set the new version:            npm version patch --no-git-tag-version   (or minor / major)
//   2. write what changed (optional):  release-notes.md, one line per change
//   3. publish:                        npm run release
//
// What it does: packages the app, stamps its base, makes the small app update (resources/app + engine), builds and
// signs the full installer only when the base changed since the last release (otherwise the release points to the
// last full installer, and new installs update themselves on first start), writes update.json and signs it with the
// Apex Digital Systems key, commits nothing, then pushes the branch, tags v<version> and creates the release with gh.
//
//   --feed <folder>   write the release into a local folder instead of GitHub (for trying updates out)
//   --skip-build      reuse dist/win-unpacked as it is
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
// gh by name, or where winget puts it (a terminal opened before installing it does not have it on PATH yet)
const GH = (() => { try { execFileSync('gh', ['--version'], { stdio: 'ignore' }); return 'gh'; } catch {
  const f = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'); return fs.existsSync(f) ? f : null; } })();
const sha256 = f => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

(async () => {
  if (!FEED) {
    if (!GH) throw new Error('The GitHub CLI (gh) is needed to publish. Install it with: winget install GitHub.cli, then run: gh auth login');
    try { execFileSync(GH, ['auth', 'status'], { stdio: 'ignore' }); } catch { throw new Error('Sign the GitHub CLI in first: gh auth login'); }
    if (out('git', ['status', '--porcelain'])) throw new Error('Commit your changes first; a release is made from a clean working tree.');
    if (out('git', ['tag', '--list', tag])) throw new Error(`${tag} already exists. Raise the version first: npm version patch --no-git-tag-version`);
  }
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });

  if (!has('--skip-build')) { step('packaging the app'); run(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'dir']); }
  const base = require('./base-id.cjs').stamp(UNPACKED, version);
  console.log('  base ' + base);

  step('app update (app + engine)');
  const appName = `Redmoon-Motion-Studio-${version}-app.7z`;
  const appFile = path.join(OUT, appName);
  run(SEVEN, ['a', '-t7z', '-mx=7', '-mmt=on', '-bso0', '-bsp0', appFile, 'resources\\app', 'resources\\engine'], { cwd: UNPACKED });

  // the last release, to see whether its full installer still fits this base
  let prev = null;
  try {
    if (FEED) prev = JSON.parse(fs.readFileSync(path.join(FEED, 'update.json'), 'utf8'));
    else { const r = await fetch(`https://github.com/${REPO}/releases/latest/download/update.json`); if (r.ok) prev = await r.json(); }
  } catch { prev = null; }
  const url = name => FEED ? name : `https://github.com/${REPO}/releases/download/${tag}/${name}`;

  let full, fullFile = null;
  if (prev && prev.base === base && prev.full) {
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
  const manifest = { version, base, published: new Date().toISOString().slice(0, 10), notes,
    app: { url: url(appName), size: fs.statSync(appFile).size, sha256: await sha256(appFile) }, full };
  const manFile = path.join(OUT, 'update.json');
  fs.writeFileSync(manFile, JSON.stringify(manifest, null, 2));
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

  const files = [manFile, manFile + '.sig', appFile, ...(fullFile ? [fullFile] : [])];
  if (FEED) {
    step('writing the local feed');
    fs.mkdirSync(FEED, { recursive: true });
    for (const f of files) fs.copyFileSync(f, path.join(FEED, path.basename(f)));
    if (!fullFile && prev && prev.full && !fs.existsSync(path.join(FEED, prev.full.url))) console.log('  note: the reused full installer is not in the feed folder');
    console.log(`  ${FEED}`);
    return;
  }

  step(`publishing ${tag} to github.com/${REPO}`);
  run('git', ['push', 'origin', 'HEAD']);
  run('git', ['tag', '-a', tag, '-m', `Redmoon Motion Studio ${version}`]);
  run('git', ['push', 'origin', tag]);
  const notesFile = path.join(OUT, 'notes.md');
  fs.writeFileSync(notesFile, (notes || 'Maintenance release.') + `\n\nInstalled copies update themselves on their next start.${fullFile ? `\nNew PCs: download ${path.basename(fullFile)}.` : `\nNew PCs: install ${full.version} from its release; it updates itself to ${version} on first start.`}\n`);
  run(GH, ['release', 'create', tag, ...files, '--repo', REPO, '--title', `Redmoon Motion Studio ${version}`, '--notes-file', notesFile]);
  console.log(`\nPublished: https://github.com/${REPO}/releases/tag/${tag}`);
})().catch(e => { console.error('\nRelease stopped: ' + e.message); process.exit(1); });
