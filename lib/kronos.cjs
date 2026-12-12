// Kronos Digital link. Kronos plans the content and writes a production script for each video; this module takes
// that work and hands the finished MP4 back, following Kronos's contract (docs/REDMOON.md in the Kronos folder).
//
//   poll (every minute, or when Kronos calls the webhook)  GET  /api/handoff/scripts
//   take the most urgent piece                              POST /api/handoff/claim
//   make it in a normal video with Claude, no person in the loop: each Motion Design step passes on its own
//   while making                                            POST /api/handoff/status  (progress, or "cannot make this")
//   when the last step ends, check the MP4 against the spec POST /api/handoff/upload  (captions first, then the video)
//   Kronos checks it: a fail comes back as round 2+ with timed fixes, and the same video gets them.
//
// One Kronos piece is made at a time; the rest stay "waiting" in Kronos until then.
// The address can be another PC's (Kronos has to accept it); uploads work across PCs, file paths would not.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { spawn } = require('node:child_process');
const { safeStorage } = require('electron');
const { P, readJSON, writeJSON } = require('./paths.cjs');

const VERSION_HEADER = 'Redmoon Motion Studio';
const POLL_MS = 60000;
const HOOK_PORT = 4327;               // Kronos > Automation > Redmoon > "Tell Redmoon about new work": http://localhost:4327/kronos
const MAX_TRIES = 2;                  // failed turns, or a final file that misses the spec, before Kronos is told "cannot make this"
const LAST_STEP = 7;                  // Sound
const BUILD_STEP = 5;
const JOBS = path.join(P.data, 'kronos', 'jobs.json');

let ctx = null;                       // what main.cjs gives: projects, settings, saveSettings, send, startVideo, say, approve, stop, busy, ffEnv
let status = { state: 'off' };        // shown on the Settings page
let timer = null, polling = false;
let pauseUntil = 0;                // after a refused key or a lockout, wait instead of knocking again (Kronos locks out 10 wrong keys in 10 minutes)
const resumed = new Set();         // jobs already picked up again since the app started

// ---------------------------------------------------------------- settings and the key
const conf = () => ({ on: false, url: 'http://127.0.0.1:4318', key: '', ...(ctx.settings().kronos || {}) });
function readKey() {
  const k = conf().key; if (!k) return '';
  try { return k.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(k.slice(4), 'base64')) : k; } catch { return ''; }
}
function saveConf(patch) {
  const next = { ...conf(), ...patch };
  if ('key' in patch) {
    const raw = String(patch.key || '').trim();
    next.key = !raw ? '' : safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(raw).toString('base64') : raw;
  }
  if ('url' in patch) next.url = String(patch.url || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:4318';
  ctx.saveSettings({ kronos: next });
  status = { state: next.on ? 'checking' : 'off' };
  if ('key' in patch || 'url' in patch || 'on' in patch) pauseUntil = 0;
  restartHook();
  setTimeout(poll, 50);
  return view();
}

// ---------------------------------------------------------------- jobs (one per Kronos piece)
const store = () => readJSON(JOBS, { active: null, jobs: {} });
const keyOf = p => `${p.clientId}/${p.contentId}`;
function update(key, patch) {
  const s = store(); s.jobs[key] = { ...(s.jobs[key] || {}), ...patch, at: new Date().toISOString() };
  writeJSON(JOBS, s); ctx.send('kronos:changed', view()); return s.jobs[key];
}
function setActive(key) { const s = store(); s.active = key; writeJSON(JOBS, s); }
const activeJob = () => { const s = store(); return s.active ? { key: s.active, ...s.jobs[s.active] } : null; };
function bySlug(slug) { const s = store(); const key = s.active; return key && s.jobs[key]?.slug === slug ? { key, ...s.jobs[key] } : null; }

// ---------------------------------------------------------------- talking to Kronos
async function call(method, route, body) {
  const { url } = conf(); const key = readKey();
  if (!key) throw Object.assign(new Error('Paste the Redmoon key from Kronos first.'), { kind: 'key' });
  let res;
  try {
    res = await fetch(url + route, { method, headers: { 'X-Kronos-Key': key, 'X-Redmoon-Version': VERSION_HEADER, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  } catch { throw Object.assign(new Error(`Kronos Digital is not answering at ${url}.`), { kind: 'offline' }); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error('Kronos refused the key. Copy it again from Kronos: Automation > Redmoon, then Save.'), { kind: 'key' });
  if (res.status === 429) throw Object.assign(new Error('Kronos stopped answering this PC for 10 minutes after too many wrong keys. Check the key; Redmoon tries again after that.'), { kind: 'locked' });
  if (!res.ok) throw Object.assign(new Error(data.error || `Kronos answered ${res.status}.`), { status: res.status });
  return data;
}
/** Downloads one of Kronos's files (the logo, attached footage) into a folder. */
async function fetchFile(route, dir, name) {
  const res = await fetch(conf().url + route, { headers: { 'X-Kronos-Key': readKey(), 'X-Redmoon-Version': VERSION_HEADER }, signal: AbortSignal.timeout(10 * 60000) });
  if (!res.ok) throw new Error(`Could not fetch ${name} from Kronos (${res.status})`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'));
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}
/** Streams a file to Kronos's upload route; works the same on one PC or across the network. */
function upload(p, file, kind, type, onProgress) {
  return new Promise((ok, fail) => {
    const u = new URL(`${conf().url}/api/handoff/upload?clientId=${p.clientId}&contentId=${p.contentId}${kind === 'video' ? '' : `&kind=${kind}`}`);
    const size = fs.statSync(file).size; let sent = 0;
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { 'X-Kronos-Key': readKey(), 'X-Redmoon-Version': VERSION_HEADER, 'Content-Type': type, 'Content-Length': size } }, res => {
      let text = ''; res.on('data', c => { text += c; });
      res.on('end', () => { let d = {}; try { d = JSON.parse(text); } catch { /* not JSON */ } res.statusCode === 200 ? ok(d) : fail(new Error(d.error || `Kronos answered ${res.statusCode} to the upload`)); });
    });
    req.on('error', e => fail(new Error(`The upload stopped: ${e.message}`)));
    const s = fs.createReadStream(file);
    s.on('data', c => { sent += c.length; onProgress?.(sent, size); });
    s.pipe(req);
  });
}

// ---------------------------------------------------------------- what Claude is given
const clock = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function productionMarkdown(p) {
  const pr = p.production || {}, sp = p.spec || {}, b = p.brand || {}, k = p.kit || {};
  const L = [`# ${p.piece?.title || pr.title || 'Untitled'} (Kronos Digital, round ${p.round})`, '',
    `Company: ${p.company}. Format: ${p.piece?.format}. Due ${p.dueDate || 'not set'}${p.postTime ? ` at ${p.postTime}` : ''}. Script version ${p.version}.`, '',
    '## The finished file (Kronos measures these)',
    `- ${sp.width}x${sp.height} (${sp.aspect}), ${sp.fps} fps, ${sp.container} with ${sp.videoCodec} video and ${sp.audioCodec} audio at ${sp.audioSampleRate} Hz`,
    `- Length ${sp.seconds?.min}-${sp.seconds?.max} s${sp.seconds?.best ? `, best ${sp.seconds.best.join('-')} s` : ''}; this script is ${pr.length || '?'} s`,
    `- Loudness ${sp.loudness?.integratedLufs} LUFS integrated, true peak at or below ${sp.loudness?.truePeakDb} dB`,
    sp.safeZone ? `- Safe zone: ${sp.safeZone.note}` : '', `- First seconds: ${sp.firstSeconds}`, `- Captions: ${sp.captions}`, `- Logo: ${sp.logo}`, `- Pass mark ${sp.passMark}/100`, '',
    '## Brand', `- Name: ${b.name}. Niche: ${b.niche || '-'}. Audience: ${b.audience || '-'}`, `- Voice: ${b.voice || '-'}`, `- Call to action (the only one): ${b.offer || '-'}`,
    `- Never say or show: ${b.avoid || '-'}`, b.dos ? `- Do: ${b.dos}` : '', b.donts ? `- Do not: ${b.donts}` : '',
    `- Colours: ${(k.colors || []).join(', ') || '-'}. Heading font: ${k.headingFont || '-'}. Body font: ${k.bodyFont || '-'}`,
    `- Voice for the voiceover: ${k.voice || '-'} (${k.language || 'English'}). Music: ${k.music || '-'}${k.musicAvoid ? `; avoid ${k.musicAvoid}` : ''}`,
    `- Logo: ${k.logo ? 'in the brand kit as ' + k.logo.name : 'none sent; use the brand name as a wordmark'}`, '',
    '## The piece', `- Hook: ${p.piece?.hook || '-'}`, `- Caption: ${p.piece?.caption || '-'}`, p.piece?.notes ? `- Notes: ${p.piece.notes}` : '', '',
    '## Production script', `- Voice: ${pr.voice || '-'}`, `- Music: ${pr.music || '-'}`, `- Captions: ${pr.captions || '-'}`, `- Logo: ${pr.logo || '-'}`, ''];
  for (const s of pr.scenes || []) {
    L.push(`### Scene ${s.n}, ${clock(s.start)} to ${clock(s.end)} (${s.kind})`);
    for (const [label, v] of [['Visual', s.visual], ['Prompt', s.prompt], ['Camera', s.camera], ['On screen', s.onScreenText], ['Text position', s.textPosition], ['Motion', s.motion],
      ['Voiceover', s.voiceover], ['Voice direction', s.voiceDirection], ['Music', s.music], ['Sound effects', s.sfx], ['Transition', s.transition]]) if (v) L.push(`- ${label}: ${v}`);
    L.push('');
  }
  if (!pr.scenes?.length && p.piece?.script) L.push('## Script', p.piece.script, '');
  return L.filter(x => x !== '').join('\n').replace(/\n(#+ )/g, '\n\n$1') + '\n';
}
function fixesMarkdown(p) {
  const r = p.rework || {};
  return [`# Fixes from Kronos Digital, round ${p.round}`, '', r.lastCheck ? `Last check: ${r.lastCheck.score}/100, ${r.lastCheck.verdict}. ${r.lastCheck.summary || ''}` : '', '',
    ...(r.fixes || []).map((f, i) => `${i + 1}. [${f.severity}] ${f.area} at ${f.at}: ${f.problem} Fix: ${f.fix}`), '', r.note || 'Fix every item; keep everything else as it was.', ''].join('\n');
}
const AUTO = 'This video is an automatic job from Kronos Digital: no person reviews the steps and nobody will answer questions. '
  + 'Follow Motion Design and do every step fully, including its own checks, but never stop to ask: where a step would ask the user, take the option Motion Design recommends, say in one line what you chose, and finish the step. '
  + 'The app passes each step for you when your turn ends. The production script and the spec below are the approved brief: match the spec exactly (Kronos measures it), use the exact on-screen words and voiceover lines, and keep the brand\'s colours, fonts and logo. '
  + 'In Step 7 (Sound) leave exactly one finished MP4 in out/ with the final sound mixed, plus the captions as an .srt next to it if you can. The app checks it and sends it to Kronos.';

/** A Motion Studio format to suit the piece; the spec in the brief governs size and length either way. */
function formatFor(p) {
  const scenes = p.production?.scenes || [];
  if ((p.files || []).some(f => f.kind === 'video')) return 'promo-footage';
  if (scenes.some(s => s.voiceover)) return 'faceless';
  return 'kinetic-type';
}

// ---------------------------------------------------------------- taking a piece
async function take(p) {
  const key = keyOf(p), prev = store().jobs[key];
  const claim = await call('POST', '/api/handoff/claim', { clientId: p.clientId, contentId: p.contentId }).catch(e => { if (e.status === 409) return null; throw e; });
  if (!claim) return false;
  resumed.add(key);
  const { projects } = ctx;
  let meta = prev?.slug && projects.get(prev.slug);
  const round = `round ${p.round}`;
  const fileName = `kronos-${p.round > 1 ? `round-${p.round}-` : ''}production-script.md`;
  const tmp = path.join(P.data, 'kronos', 'incoming', p.contentId);
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, fileName), productionMarkdown(p));
  fs.writeFileSync(path.join(tmp, `kronos-package-r${p.round}.json`), JSON.stringify(p, null, 2));
  if (p.rework) fs.writeFileSync(path.join(tmp, `kronos-fixes-round-${p.round}.md`), fixesMarkdown(p));
  for (const f of p.files || []) { if (!prev || !prev.files?.includes(f.id)) await fetchFile(f.url, tmp, f.name).catch(() => null); }
  const started = Date.now();

  if (!meta) {
    let client = projects.clients().find(c => c.name.trim().toLowerCase() === p.company.trim().toLowerCase());
    if (!client) client = projects.createClient({ name: p.company });
    if (p.kit?.logo && !fs.existsSync(path.join(projects.brandDir(client.slug), p.kit.logo.name))) { const logo = await fetchFile(p.kit.logo.url, path.join(tmp, 'brand'), p.kit.logo.name).catch(() => null); if (logo) projects.addBrand(client.slug, [logo]); }
    meta = projects.create({ client: client.slug, name: p.piece?.title || p.production?.title || 'Kronos piece', formatId: formatFor(p), brief: '' });
    meta.kronos = { clientId: p.clientId, contentId: p.contentId, company: p.company }; projects.save(meta);
    const added = projects.addRefFiles(meta.slug, fs.readdirSync(tmp).filter(f => f !== 'brand').map(f => path.join(tmp, f)));
    update(key, { slug: meta.slug, title: meta.name, company: p.company, round: p.round, version: p.version, status: 'making', tries: 0, started, files: (p.files || []).map(f => f.id), error: '' });
    setActive(key);
    ctx.startVideo(meta, `\n\n${AUTO}\n\nThe production script from Kronos Digital is in ${added.filter(a => a.endsWith('.md')).map(a => '`references/' + a + '`').join(', ')} (the whole package as JSON next to it). ${p.files?.length ? 'The footage and images Kronos attached are in references/ too: use them where the scenes call for them. ' : ''}${p.kit?.logo ? 'The logo is in the brand kit. ' : ''}Read it all in Step 1 and build the brief from it.`);
  } else {
    const added = projects.addRefFiles(meta.slug, fs.readdirSync(tmp).filter(f => f !== 'brand').map(f => path.join(tmp, f)));
    const changed = prev && p.version !== prev.version, again = prev && p.round === prev.round && !changed && !p.rework;
    if (!again) { meta.step = p.rework && !changed ? BUILD_STEP : 1; projects.save(meta); ctx.send('project:step', { slug: meta.slug, step: meta.step }); }
    update(key, { round: p.round, version: p.version, status: 'making', tries: 0, started: again ? prev.started : started, error: '' });
    setActive(key);
    const refs = added.map(a => '`references/' + a + '`').join(', ');
    const text = p.rework && !changed
      ? `[Kronos Digital, ${round}] Kronos checked the video you delivered and sent it back with fixes, in ${refs}. ${AUTO}\n\nYou are back at Step ${BUILD_STEP} (Build): edit what you made rather than starting over, fix every item, keep everything else as it was, then go on through Render and Sound.`
      : changed ? `[Kronos Digital, ${round}] The production script was rewritten in Kronos; the new one is in ${refs}. ${AUTO}\n\nYou are back at Step 1 (Brief): say what changed, keep what still fits, then go on through every step.`
      : `[Kronos Digital] The app restarted while you were making this. Continue Step ${meta.step} (${projects.STEPS[meta.step]}) from where it stopped. ${AUTO}`;
    ctx.say(meta.slug, text, p.rework && !changed ? `Fixes from Kronos Digital (${round})` : changed ? `New script from Kronos Digital (${round})` : 'Continue the Kronos job');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  report();
  return true;
}

// ---------------------------------------------------------------- while making: progress, turn ends, delivery
async function report() {
  const j = activeJob(); if (!j) return;
  const meta = ctx.projects.get(j.slug); if (!meta) return;
  const step = j.status === 'delivering' ? 'Sending the video to Kronos' : `Step ${meta.step} of ${LAST_STEP}: ${ctx.projects.STEPS[meta.step]}`;
  const [clientId, contentId] = j.key.split('/');
  try {
    const r = await call('POST', '/api/handoff/status', { clientId, contentId, progress: Math.round((meta.step / (LAST_STEP + 1)) * 95), step });
    if (j.status === 'delivering') return;
    if (r.changed || r.status !== 'making') {
      ctx.stop(j.slug); setActive(null);
      update(j.key, { status: r.changed ? 'changed' : 'stopped', error: r.changed ? 'The script changed in Kronos; it is taken again with the new one.' : `Kronos moved it to "${r.status}", so the work stopped.` });
      ctx.log(j.slug, r.changed ? 'Kronos rewrote the production script. Starting again with the new one.' : `Stopped: Kronos moved this piece to "${r.status}".`);
    }
  } catch { /* offline for a moment: the next minute tries again */ }
}
async function fail(j, note) {
  const [clientId, contentId] = j.key.split('/');
  setActive(null); update(j.key, { status: 'failed', error: note });
  ctx.log(j.slug, `Kronos was told this video could not be made: ${note}`);
  await call('POST', '/api/handoff/status', { clientId, contentId, failed: true, note: note.slice(0, 590) }).catch(() => null);
}
/** Called by main.cjs whenever a Claude turn ends. */
function turnEnded(slug, { error } = {}) {
  const j = bySlug(slug); if (!j || j.status !== 'making') return;
  const meta = ctx.projects.get(slug); if (!meta) return;
  if (error) {
    const tries = (j.tries || 0) + 1; update(j.key, { tries });
    if (tries > MAX_TRIES) return void fail(j, `Claude could not finish Step ${meta.step} (${ctx.projects.STEPS[meta.step]}): ${String(error).slice(0, 300)}`);
    return void setTimeout(() => ctx.say(slug, `[Kronos Digital] The last turn stopped with an error. Continue Step ${meta.step} (${ctx.projects.STEPS[meta.step]}) and finish it. ${AUTO}`, 'Continue after an error'), 20000);
  }
  if (meta.step < LAST_STEP) { ctx.approve(slug); report(); return; }
  deliver(j).catch(e => deliveryFailed(j, e));
}
function probe(file) {
  return new Promise(ok => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration', '-of', 'json', file], { env: ctx.ffEnv(), windowsHide: true });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.on('error', () => ok(null));
    p.on('close', () => { try { ok(JSON.parse(out)); } catch { ok(null); } });
  });
}
/** What is wrong with the file against Kronos's spec, or [] (an empty list also when ffprobe is missing). */
async function specProblems(file, spec) {
  const info = await probe(file); if (!info) return [];
  const v = info.streams?.find(s => s.codec_type === 'video'), a = info.streams?.find(s => s.codec_type === 'audio');
  const dur = +info.format?.duration || 0, out = [];
  const [n, d] = String(v?.r_frame_rate || '0/1').split('/').map(Number), fps = d ? n / d : 0;   // r_frame_rate is "30/1"
  if (!v) out.push('it has no video stream');
  else {
    if (v.width !== spec.width || v.height !== spec.height) out.push(`it is ${v.width}x${v.height}, not ${spec.width}x${spec.height}`);
    if (v.codec_name !== spec.videoCodec) out.push(`the video is ${v.codec_name}, not ${spec.videoCodec}`);
    if (Math.abs(fps - spec.fps) > 0.5) out.push(`it runs at ${fps.toFixed(2)} fps, not ${spec.fps}`);
  }
  if (!a) out.push('it has no sound');
  if (spec.seconds && (dur < spec.seconds.min || dur > spec.seconds.max)) out.push(`it is ${dur.toFixed(1)} s long, outside ${spec.seconds.min}-${spec.seconds.max} s`);
  return out;
}
// The newest file made since the job started. A copy keeps its old modified time on Windows, so its creation time counts too.
const newestIn = (dir, exts, since) => {
  const found = [];
  const walk = (d, depth) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (depth < 2) walk(f, depth + 1); } else if (exts.includes(path.extname(e.name).toLowerCase())) { const st = fs.statSync(f), m = Math.max(st.mtimeMs, st.birthtimeMs); if (m >= since) found.push({ f, m }); } } };
  if (fs.existsSync(dir)) walk(dir, 0);
  return found.sort((x, y) => y.m - x.m)[0]?.f || null;
};
function deliveryFailed(j, e) {
  update(j.key, { status: 'delivering', error: e.message });
  ctx.log(j.slug, `Could not send the video to Kronos yet: ${e.message}. The app tries again in a minute.`);
}
async function deliver(j) {
  const slug = j.slug, out = path.join(ctx.projects.dir(slug), 'out');
  const video = newestIn(out, ['.mp4'], j.started - 1000);
  const p = await call('GET', `/api/handoff/job/${j.key}`);
  const problems = video ? await specProblems(video, p.spec) : ['there is no new MP4 in out/'];
  if (problems.length) {
    const tries = (j.tries || 0) + 1; update(j.key, { tries });
    if (tries > MAX_TRIES) return fail(j, `The finished file does not meet Kronos's spec: ${problems.join('; ')}.`);
    ctx.say(slug, `[Kronos Digital] The app checked the finished file before sending it: ${problems.join('; ')}. Kronos needs ${p.spec.width}x${p.spec.height}, ${p.spec.fps} fps, ${p.spec.videoCodec} with ${p.spec.audioCodec} sound, ${p.spec.seconds.min}-${p.spec.seconds.max} s. Fix it, render again, and leave the final MP4 in out/. ${AUTO}`, 'Fix the file for Kronos');
    return;
  }
  update(j.key, { status: 'delivering', error: '' });
  ctx.log(slug, `Sending ${path.basename(video)} to Kronos Digital.`);
  const srt = newestIn(out, ['.srt', '.vtt'], j.started - 1000);
  if (srt) await upload(p, srt, 'captions', srt.endsWith('.vtt') ? 'text/vtt' : 'text/plain').catch(() => null);
  let last = 0;
  const r = await upload(p, video, 'video', 'video/mp4', (sent, size) => { const pct = Math.floor(sent / size * 100); if (pct >= last + 10) { last = pct; ctx.send('kronos:upload', { slug, pct }); } });
  setActive(null);
  update(j.key, { status: 'delivered', delivered: new Date().toISOString(), file: path.basename(video) });
  ctx.log(slug, `Delivered to Kronos Digital (round ${j.round}). Kronos is checking it${r.status === 'passed' ? '; it passed straight away (Kronos has its check switched off)' : ''}. If it is sent back, the fixes come here.`);
  setTimeout(poll, 2000);
}

// ---------------------------------------------------------------- the loop
async function poll({ manual } = {}) {
  if (polling || !ctx) return;
  if (!manual && Date.now() < pauseUntil) return;
  polling = true;
  try {
    const c = conf();
    if (!c.on) { status = { state: 'off' }; return; }
    if (!readKey()) { status = { state: 'key', error: 'Paste the Redmoon key from Kronos: Automation > Redmoon > Copy the key.' }; return; }
    const hello = await call('GET', '/api/handoff/hello');
    status = { state: 'ok', waiting: hello.waiting, companies: hello.companies, at: Date.now() };
    const j = activeJob();
    if (j) {
      if (!ctx.projects.get(j.slug)) { setActive(null); update(j.key, { status: 'stopped', error: 'The video folder was deleted in Redmoon.' }); }
      else if (!resumed.has(j.key) && !ctx.busy(j.slug)) { resumed.add(j.key); await resume(j); }
      else if (j.status === 'delivering' && !ctx.busy(j.slug)) await deliver(j).catch(e => deliveryFailed(j, e));
      else await report();
      return;
    }
    const list = await call('GET', '/api/handoff/scripts');
    const jobs = store().jobs;
    for (const p of list) {
      const prev = jobs[keyOf(p)];
      if (prev?.status === 'failed' && prev.round === p.round && prev.version === p.version) continue;
      if (await take(p)) break;
    }
  } catch (e) {
    status = { state: e.kind || 'error', error: e.message };
    // A wrong key waits for a new one (or Check now); a lockout waits it out. Being offline keeps the minute rhythm.
    if (e.kind === 'key') pauseUntil = Infinity; else if (e.kind === 'locked') pauseUntil = Date.now() + 11 * 60000;
  }
  finally { polling = false; ctx.send('kronos:changed', view()); }
}
/** After the app restarts mid-job: claim again (Kronos may have put it back in the queue) and carry on. */
async function resume(j) {
  const p = await call('GET', `/api/handoff/job/${j.key}`).catch(() => null);
  if (!p) return;
  if (j.status === 'delivering' && p.status === 'making') return;          // the upload is retried by the loop
  setActive(null);
  if (['waiting', 'rework', 'making'].includes(p.status)) await take(p);
  else if (['checking', 'passed'].includes(p.status)) update(j.key, { status: 'delivered' });   // it arrived before the app closed
  else update(j.key, { status: 'stopped', error: `Kronos has it as "${p.status}" now.` });
}

// ---------------------------------------------------------------- Kronos calling us about new work (optional)
const os = require('node:os');
const isLocal = url => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i.test(url || '');
function lanAddresses() {
  return Object.entries(os.networkInterfaces()).filter(([n]) => !/vEthernet|WSL|Hyper-V|Docker|VirtualBox|VMware|Loopback|Tailscale|ZeroTier/i.test(n))
    .flatMap(([, a]) => a || []).filter(a => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)).map(a => a.address);
}
let hook = null, hookHost = '';
function restartHook() {
  const host = ctx && !isLocal(conf().url) ? '0.0.0.0' : '127.0.0.1';
  if (hook && host === hookHost) return;
  hook?.close(); hook = null; hookHost = host; listen(host);
}
function listen(host) {
  const server = http.createServer((req, res) => {
    const key = readKey(), got = String(req.headers['x-kronos-key'] || '');
    if (req.method !== 'POST' || !/^\/kronos\/?$/.test(req.url) || !key || got !== key) { res.writeHead(404); return res.end(); }
    req.resume(); req.on('end', () => { res.writeHead(204); res.end(); setTimeout(poll, 300); });
  });
  server.on('error', () => { /* the port is taken: polling still works */ });
  server.listen(HOOK_PORT, host);
  hook = server;
}

// ---------------------------------------------------------------- what the Settings page shows
function view() {
  if (!ctx) return null;
  const c = conf(), s = store();
  const jobs = Object.entries(s.jobs).map(([key, j]) => ({ key, ...j, active: key === s.active, step: j.slug ? ctx.projects.get(j.slug)?.step ?? null : null }))
    .sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 8);
  const lan = !isLocal(c.url) && lanAddresses()[0];
  return { on: c.on, url: c.url, hasKey: !!readKey(), hook: `http://${lan || 'localhost'}:${HOOK_PORT}/kronos`, remote: !!lan, status, jobs };
}

function start(context) {
  ctx = context;
  restartHook();
  clearInterval(timer); timer = setInterval(poll, POLL_MS);
  setTimeout(poll, 4000);
}
const kronosOf = slug => { const j = Object.values(store().jobs).find(x => x.slug === slug); return j ? { status: j.status, round: j.round } : null; };

module.exports = { start, poll, view, saveConf, turnEnded, kronosOf, productionMarkdown, specProblems, formatFor };
