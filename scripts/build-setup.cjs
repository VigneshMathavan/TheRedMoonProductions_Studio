// Builds "Redmoon Motion Studio Setup <version>.exe": the custom installer (installer/Setup.cs + setup.xaml, compiled
// with the C# compiler that ships with Windows), a 7-Zip archive of the packaged app, the uninstaller, and a 64-byte trailer:
//   [stub length][unpacked bytes][SHA-256 of the archive: 32 bytes][uninstaller length]["RMSETUP3"]  (int64s)
//
//   node scripts/build-setup.cjs               build the full installer from dist/win-unpacked
//   node scripts/build-setup.cjs --stub-only   compile the installer window only (for trying the UI)
//   node scripts/build-setup.cjs --payload <folder> --out <file>
//   --keep-archive keeps the compressed app in dist/setup-payload.7z; --reuse-archive uses it instead of compressing again
//   --sign signs the installer and its uninstaller as Apex Digital Systems
//   add --test for a copy that runs without admin rights, installs only into %REDMOON_SETUP_TESTDIR% and never
//   touches the registry or shortcuts (for trying it out next to a real install)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const version = require(path.join(ROOT, 'package.json')).version;
const payloadDir = path.resolve(arg('--payload') || path.join(ROOT, 'dist', 'win-unpacked'));
const outFile = path.resolve(arg('--out') || path.join(ROOT, 'dist', `Redmoon Motion Studio Setup ${version}.exe`));
const TEST = process.argv.includes('--test');
// --sign: sign the installer and uninstaller with the "Apex Digital Systems" code-signing certificate in the current
// user's certificate store (its private key never leaves this PC). Timestamped, so the signature outlives the certificate.
const SIGN = process.argv.includes('--sign');
function sign(file) {
  const ps = `$c = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert | Where-Object Subject -like 'CN=Apex Digital Systems*' | Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $c) { throw 'No Apex Digital Systems code-signing certificate in this user''s store' }
$r = Set-AuthenticodeSignature -FilePath $env:SIGN_FILE -Certificate $c -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com'
if (-not $r.SignerCertificate) { throw ('Signing failed: ' + $r.StatusMessage) }
'signed ' + $r.Status`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit', env: { ...process.env, SIGN_FILE: file } });
}
const OBJ = path.join(ROOT, 'dist', TEST ? 'setup-obj-test' : 'setup-obj');
const FW = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const SEVEN = require.resolve('7zip-bin').replace(/index\.js$/, '') + 'win\\x64\\7za.exe';

const step = s => console.log(`- ${s}`);
fs.rmSync(OBJ, { recursive: true, force: true });
fs.mkdirSync(OBJ, { recursive: true });

step('assets');
execFileSync('python', [path.join(ROOT, 'installer', 'make-assets.py'), path.join(OBJ, 'assets')], { stdio: 'inherit' });
fs.writeFileSync(path.join(OBJ, 'version.txt'), version);

step('compiling the installer window');
const resources = [
  [path.join(ROOT, 'installer', 'setup.xaml'), 'setup.xaml'],
  [path.join(OBJ, 'version.txt'), 'version.txt'],
  [path.join(ROOT, 'build', 'icon.ico'), 'icon.ico'],
  [SEVEN, '7za.exe'],
  ...['op-disc.png', 'op-mountains.png', 'caption.png'].map(f => [path.join(OBJ, 'assets', f), f]),
  ...['Regular', 'SemiBold', 'Bold'].map(w => [path.join(OBJ, 'assets', 'fonts', `HankenGrotesk-${w}.ttf`), `fonts/HankenGrotesk-${w}.ttf`]),
];
const stub = path.join(OBJ, 'stub.exe');
let manifest = path.join(ROOT, 'installer', 'app.manifest');
if (TEST) { manifest = path.join(OBJ, 'test.manifest'); fs.writeFileSync(manifest, fs.readFileSync(path.join(ROOT, 'installer', 'app.manifest'), 'utf8').replace('requireAdministrator', 'asInvoker')); }
execFileSync(path.join(FW, 'csc.exe'), [
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', `/out:${stub}`,
  `/win32icon:${path.join(ROOT, 'build', 'icon.ico')}`, `/win32manifest:${manifest}`, ...(TEST ? ['/define:TEST'] : []),
  ...['WPF\\PresentationFramework.dll', 'WPF\\PresentationCore.dll', 'WPF\\WindowsBase.dll', 'System.Xaml.dll', 'System.dll', 'System.Core.dll'].map(r => `/r:${path.join(FW, r)}`),
  ...resources.map(([f, n]) => `/resource:${f},${n}`),
  path.join(ROOT, 'installer', 'Setup.cs'),
], { stdio: 'inherit' });

if (process.argv.includes('--stub-only')) { console.log(stub); process.exit(0); }

if (!fs.existsSync(path.join(payloadDir, 'Redmoon Motion Studio.exe'))) throw new Error(`No packaged app in ${payloadDir}. Run electron-builder first.`);
// the app itself carries the Apex Digital Systems signature too (Explorer's file details and Windows show it)
if (SIGN && !process.argv.includes('--reuse-archive')) { step('signing the app as Apex Digital Systems'); sign(path.join(payloadDir, 'Redmoon Motion Studio.exe')); }
// stamp the build's base before compressing, so the installed app knows which app updates fit it
if (!process.argv.includes('--reuse-archive')) console.log('  base ' + require('./base-id.cjs').stamp(payloadDir, version));
let unpacked = 0;
const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else unpacked += fs.statSync(f).size; } };
walk(payloadDir);

if (!process.argv.includes('--reuse-archive')) step(`compressing ${(unpacked / 1e9).toFixed(2)} GB (this takes several minutes)`);
const cached = path.join(ROOT, 'dist', 'setup-payload.7z');
const reuse = process.argv.includes('--reuse-archive') && fs.existsSync(cached);
const archive = reuse ? cached : path.join(OBJ, 'payload.7z');
if (reuse) console.log('  reusing ' + cached);
else execFileSync(SEVEN, ['a', '-t7z', '-mx=7', '-mmt=on', '-bso0', '-bsp0', archive, path.join(payloadDir, '*')], { stdio: 'inherit' });

step('fingerprint and assembly');
const hash = crypto.createHash('sha256');
const fd = fs.openSync(archive, 'r'); const buf = Buffer.alloc(1 << 22); let n;
while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
fs.closeSync(fd);
const stubBytes = fs.readFileSync(stub);
// The uninstaller is a separately signed copy of the stub (signing the whole installer would change the stub's header).
const uninstaller = path.join(OBJ, 'uninstaller.exe');
fs.copyFileSync(stub, uninstaller);
if (SIGN) sign(uninstaller);
const uninstBytes = fs.readFileSync(uninstaller);
const trailer = Buffer.alloc(64);
trailer.writeBigInt64LE(BigInt(stubBytes.length), 0);
trailer.writeBigInt64LE(BigInt(unpacked), 8);
hash.digest().copy(trailer, 16);
trailer.writeBigInt64LE(BigInt(uninstBytes.length), 48);
trailer.write('RMSETUP3', 56, 'ascii');

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const out = fs.openSync(outFile, 'w');
fs.writeSync(out, stubBytes);
const inFd = fs.openSync(archive, 'r');
while ((n = fs.readSync(inFd, buf, 0, buf.length, null)) > 0) fs.writeSync(out, buf, 0, n);
fs.closeSync(inFd);
fs.writeSync(out, uninstBytes);
fs.writeSync(out, trailer);
fs.closeSync(out);
if (SIGN) { step('signing as Apex Digital Systems'); sign(outFile); }
if (process.argv.includes('--keep-archive') && !reuse) fs.renameSync(archive, cached);
else if (!reuse) fs.rmSync(archive);
console.log(`${outFile} (${(fs.statSync(outFile).size / 1e9).toFixed(2)} GB)`);
