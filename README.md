# Redmoon Motion Studio

Desktop app of The Redmoon Productions for making every kind of video with Claude. The Motion Design skill is the rulebook for every project: its 7 approved steps (Brief, Assets, Ending, Storyboard, Build, Render, Sound) and its quality rules. 79 skills ship inside the app as technique libraries.

## Using it on a studio PC

1. Copy the `Redmoon Motion Studio` folder anywhere (a drive, a USB stick) and run `Redmoon Motion Studio.exe`.
2. First run: if Claude Code is not on the PC, press **Install**, then **Sign in** with the studio's Claude account. The app never sees the password; Claude Code keeps the login on that PC.
3. Open **Tools** and press **Get all missing** if any tool is not installed yet. Everything lands in `data/` next to the .exe, so it travels with the folder.
4. **New project**, pick a format, and work through the steps with Claude. Press **Approve** at each step to move on.

The app is for studio PCs only: it uses the Claude account signed in on each PC. Giving it to people outside the studio would need each of them to use their own API key instead (Anthropic's rules for apps given to others).

## Where things are

| Folder | What |
|---|---|
| `data/workspace/projects/<Name>/` | One folder per project: `assets/`, `sounds/`, `out/`, `scripts/` |
| `data/tools/` | FFmpeg, Chrome for Testing, Python, Rhubarb, Piper, Real-ESRGAN, RIFE |
| `skills/` | The bundled skills (Motion Design first) |
| `resources/formats.json` | Format profiles |
| `resources/studio-rules.md` | What Claude is told about the app, before the Motion Design skill |

## Development

```powershell
npm install
npm start                      # run from source (data/ sits in this folder)
npm run skills                 # re-bundle skills after updating any of them
npm run pack                   # portable build in dist/win-unpacked
```

`Redmoon Motion Studio.exe --install-tools` downloads every missing tool from the command line.

## Kronos Digital

Kronos Digital (the agency dashboard) writes a production script for every reel and video it plans. Redmoon takes that work
and hands the finished MP4 back, following Kronos's contract (`docs/REDMOON.md` in the Kronos Digital folder).

Set it up in **Settings > Kronos Digital**: turn it on, keep the address `http://127.0.0.1:4318` when Kronos runs on the same PC,
and paste the key from Kronos (**Automation > Redmoon > Copy the key**). The key is stored encrypted with Windows' own protection.
Optionally enter `http://localhost:4327/kronos` in Kronos under "Tell Redmoon about new work", so new scripts start at once
instead of within a minute.

What happens, with no one approving steps (Kronos's quality check and client approval are the gates):

1. Every minute Redmoon asks Kronos for waiting scripts and claims the most urgent one. One Kronos piece is made at a time.
2. It finds or creates the client by company name, puts the logo in the brand kit, saves the production script (with the exact
   spec, brand and every scene) and any attached footage as references, and starts a video with a suggested format.
3. Claude follows Motion Design; when each turn ends the app passes that step automatically. Progress goes to Kronos each minute.
4. After Step 7 (Sound) the app checks the newest MP4 in `out/` against Kronos's spec (size, frame rate, codec, sound, length).
   A file that misses it goes back to Claude, up to twice. A good file is uploaded, captions first when there is an `.srt`.
5. If Kronos's check fails it, the piece comes back as round 2 with timed fixes: the same video returns to Step 5 (Build) with the
   fixes saved as a reference. A rewritten script sends it back to Step 1.
6. If Claude cannot finish a step three times, or the file still misses the spec, Kronos is told the piece could not be made
   (it shows as "needs you" there). If the app closes mid-job, it carries on from the same step when it opens again.

**Kronos on another PC:** in Kronos turn on Automation > Redmoon > "Let Redmoon on another PC connect" (restart Kronos once after
updating it), allow it on Private networks when Windows Firewall asks, then put the address it shows (`http://<that PC's IP>:4320`)
in Redmoon. Videos go by upload, so nothing else is shared. For the optional webhook, Redmoon then listens on this PC's network
address too (Settings shows it) and Windows Firewall asks once on this PC.

A refused key stops the checks until a new key is saved or Check now is pressed, because Kronos locks a PC out for 10 minutes
after 10 wrong keys.

## Updates

Installed copies check the latest release of this repository (**github.com/VigneshMathavan/TheRedMoonProductions_Studio**,
which must stay public so they can download without a password) while the opener plays. When a
newer version is published, the opener holds on the moon, shows what changed, and **Update now** downloads it (the
horizon line is the download bar), hands over to the installer window, and the studio reopens on the new version.
Settings, Updates can check by hand or turn the check off.

A release is only offered when its `update.json` is signed with the Apex Digital Systems key; the public certificate
(`build/apex-digital-systems.cer`) ships inside the app. Downloads are checked against the fingerprints in that signed
file before anything is replaced, and a failed update puts the previous version back.

Most releases are a small **app update** (`resources/app` and `resources/engine`). When Electron, the bundled tools or
the installer change, the release carries a new **full installer** instead (the "base" in `scripts/base-id.cjs`).

## Publishing a new version

Needs, on the PC that publishes:
- the Apex Digital Systems signing certificate (it is on the studio's build PC only)
- a GitHub token with **Contents: Read and write** on `TheRedMoonProductions_Studio`, set for that terminal window only

```powershell
npm version patch --no-git-tag-version   # or minor / major
git commit -am "Version x.y.z"
$env:GH_TOKEN = '<token>'
npm run release                          # builds, signs, pushes the code, tags vX.Y.Z, uploads the release
```

The release goes up as a hidden draft and is made public only after every file has uploaded completely. If the upload
breaks, `npm run release:finish` uploads what was already built. Release notes come from `release-notes.md` if it
exists (one line per change), otherwise from the commit subjects since the last release.

`node scripts/release.cjs --feed <folder>` writes a release into a local folder instead, for trying an update out:
start the installed app with `STUDIO_UPDATE_FEED=<folder>\` set.
