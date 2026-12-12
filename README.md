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

## Updates

Installed copies check the latest release of **github.com/VigneshMathavan/redmoon-motion-studio-releases** (a public,
releases-only repository, like Zoro Gaming's; this code repository can stay private) while the opener plays. When a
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
- a GitHub token with **Contents: Read and write** on `redmoon-motion-studio-releases`, set for that terminal window only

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
