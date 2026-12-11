// Connected apps. Another app on this PC sends a script, notes or an approval for one video by writing a JSON file
// into <data>/connect/inbox/. The app reads each file, acts on it through the same paths as its own buttons, and
// moves it to connect/done/ or connect/failed/ (with the reason added), so the sender can see what happened.
//
//   { "type": "script",   "client": "Kronos Digital", "video": "Launch film", "text": "...", "files": ["C:/.../script.pdf"],
//     "from": "Portal", "by": "Asha" , "format": "logo-sting" (only to create the video when it does not exist yet) }
//   { "type": "notes",    "client": "...", "video": "...", "text": "Make the logo land later", "from": "...", "by": "..." }
//   { "type": "approval", "client": "...", "video": "...", "step": "Storyboard", "from": "...", "by": "...", "text": "optional comment" }
//
// An approval names the Motion Design step it approves (its name or number). If the video has moved on, or is not at
// that step yet, the approval is refused rather than applied to a different step.
const fs = require('node:fs');
const path = require('node:path');
const { P, readJSON, writeJSON } = require('./paths.cjs');

const root = path.join(P.data, 'connect');
const dirs = { inbox: path.join(root, 'inbox'), done: path.join(root, 'done'), failed: path.join(root, 'failed'), log: path.join(root, 'activity.jsonl') };
const TYPES = ['script', 'notes', 'approval'];

const README = `# Sending work to Redmoon Motion Studio

Write one JSON file per message into the inbox folder next to this file. Write it under another name first
(for example name.tmp) and rename it to name.json when it is complete. The app picks it up within a few
seconds and moves it to done/ or failed/, with a "result" field saying what happened. activity.jsonl lists every message.

Fields in every message: "type", "client" (name), "video" (name), "from" (your app's name), "by" (the person, optional).

Script (saved in the video's references, then Claude brings it into the brief):
  { "type": "script", "client": "Kronos Digital", "video": "Launch film", "from": "Portal", "by": "Asha",
    "text": "the script", "files": ["C:/path/script.pdf"] }
  Add "format": "<format id>" to create the video if it does not exist yet.

Notes (sent to Claude as a message for that video):
  { "type": "notes", "client": "...", "video": "...", "from": "...", "text": "Make the logo land later" }

Approval (passes one Motion Design gate, the same as the Approve button):
  { "type": "approval", "client": "...", "video": "...", "from": "...", "by": "...", "step": "Storyboard", "text": "optional comment" }
  "step" is the step being approved, by name or number:
  0 Setup, 1 Brief, 2 Assets, 3 Ending, 4 Storyboard, 5 Build, 6 Render, 7 Sound.
  If the video is not at that step, nothing is approved and the message goes to failed/ with the reason.
  While Claude is working on that video the message waits in the inbox.
`;
function ensure() { for (const d of [dirs.inbox, dirs.done, dirs.failed]) fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(root, 'README.md'), README); }
function activity(limit = 30) {
  try { return fs.readFileSync(dirs.log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).reverse().slice(0, limit); } catch { return []; }
}

/** Checks one message and returns it cleaned, or throws a reason the sender can act on. */
function validate(m) {
  if (!m || typeof m !== 'object') throw new Error('The file is not a JSON object');
  if (!TYPES.includes(m.type)) throw new Error(`"type" must be one of: ${TYPES.join(', ')}`);
  for (const k of ['client', 'video', 'from']) if (!m[k] || typeof m[k] !== 'string') throw new Error(`"${k}" is missing`);
  if (m.type !== 'approval' && !(m.text && String(m.text).trim()) && !(Array.isArray(m.files) && m.files.length)) throw new Error('Send "text" or "files"');
  if (m.type === 'approval' && (m.step == null || m.step === '')) throw new Error('"step" is missing: name the Motion Design step being approved');
  if (m.files != null && !Array.isArray(m.files)) throw new Error('"files" must be a list of paths');
  return { ...m, text: m.text ? String(m.text).slice(0, 100000) : '', files: m.files || [], by: m.by ? String(m.by) : '' };
}

/** Starts watching the inbox. `handle(message)` does the work and returns a short summary, or throws.
 *  `isBusy(message)` returning true leaves the file for the next pass (Claude is mid-turn on that video). */
function start({ handle, isBusy, onActivity }) {
  ensure();
  let running = false;
  const pass = async () => {
    if (running) return; running = true;
    try {
      const files = fs.readdirSync(dirs.inbox).filter(f => f.toLowerCase().endsWith('.json')).sort();
      for (const name of files) {
        const file = path.join(dirs.inbox, name);
        let raw = null, msg = null, result;
        try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
          // A file another app is still writing gets a few more passes before it counts as broken.
          if (Date.now() - fs.statSync(file).mtimeMs < 10000) continue;
        }
        try {
          if (!raw) throw new Error('The file is not valid JSON');
          msg = validate(raw);
          if (isBusy(msg)) continue;
          result = { ok: true, summary: await handle(msg) };
        } catch (e) { result = { ok: false, error: e.message }; }
        if (!msg && raw && typeof raw === 'object') msg = raw;
        const entry = { at: new Date().toISOString(), file: name, type: msg?.type, client: msg?.client, video: msg?.video, from: msg?.from, by: msg?.by, ...result };
        const dest = path.join(result.ok ? dirs.done : dirs.failed, `${Date.now()}-${name}`);
        try { writeJSON(dest, { ...(msg || {}), result: entry }); fs.rmSync(file); } catch { /* left for the next pass */ }
        fs.appendFileSync(dirs.log, JSON.stringify(entry) + '\n');
        onActivity?.(entry);
      }
    } catch { /* inbox unreadable this pass; try again */ }
    running = false;
  };
  let t = null;
  try { fs.watch(dirs.inbox, () => { clearTimeout(t); t = setTimeout(pass, 500); }); } catch { /* the timer below still picks files up */ }
  setInterval(pass, 5000);
  pass();
}

module.exports = { start, activity, dirs, validate };
