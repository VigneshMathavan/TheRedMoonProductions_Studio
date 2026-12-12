// Redmoon Motion Studio, main process.
const { app, BrowserWindow, ipcMain, protocol, net, shell, nativeTheme, dialog } = require('electron');
// Self-test captures run while other windows cover this one; keep painting so the capture is current.
if (process.env.STUDIO_SHOT) { app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); app.commandLine.appendSwitch('disable-renderer-backgrounding'); app.commandLine.appendSwitch('disable-background-timer-throttling'); }
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { P, readJSON, writeJSON, inside } = require('./lib/paths.cjs');
const tools = require('./lib/tools.cjs');
const claude = require('./lib/claude.cjs');
const projects = require('./lib/projects.cjs');
const connect = require('./lib/connect.cjs');
const updater = require('./lib/updater.cjs');
const kronos = require('./lib/kronos.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'studio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

let win = null;
const settings = () => ({ theme: 'dark', model: '', updates: true, ...readJSON(P.settings, {}) });
const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
const OVERLAY = { dark: { color: '#00000000', symbolColor: '#f5f5f7' }, light: { color: '#00000000', symbolColor: '#1d1d1f' } };

function createWindow() {
  const theme = settings().theme;
  nativeTheme.themeSource = theme;
  win = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1100, minHeight: 680,
    title: 'Redmoon Motion Studio', icon: path.join(__dirname, 'build', 'icon.ico'),
    // Translucent window material (Windows 11) behind the sidebar, like a macOS source list; the content area paints its own opaque background.
    backgroundColor: '#0c0507',
    titleBarStyle: 'hidden', titleBarOverlay: { ...OVERLAY[theme], height: 52 },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // Self-test hook used during development: STUDIO_SHOT=<png> [STUDIO_EVAL=<js>] captures the window and quits.
  if (process.env.STUDIO_SHOT) win.webContents.once('did-finish-load', async () => {
    await new Promise(r => setTimeout(r, +(process.env.STUDIO_WAIT || 2500)));
    if (process.env.STUDIO_EVAL) { await win.webContents.executeJavaScript(process.env.STUDIO_EVAL).catch(e => console.error(e)); await new Promise(r => setTimeout(r, +(process.env.STUDIO_AFTER || 1200))); }
    win.webContents.invalidate(); await new Promise(r => setTimeout(r, 400));
    fs.writeFileSync(process.env.STUDIO_SHOT, (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG()); app.quit();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
}

// ---------------------------------------------------------------- sessions (one Claude conversation per project)
const sessions = new Map();   // slug -> { s: Session, text: '' }
function toolLine(name, input = {}) {
  const f = p => p ? path.basename(String(p)) : '';
  switch (name) {
    case 'Bash': return input.description || String(input.command || '').slice(0, 140);
    case 'Read': return `Reading ${f(input.file_path)}`;
    case 'Write': return `Writing ${f(input.file_path)}`;
    case 'Edit': return `Editing ${f(input.file_path)}`;
    case 'Glob': case 'Grep': return 'Searching the project';
    case 'Skill': return `Using the ${input.skill || input.name || ''} skill`;
    case 'TodoWrite': return 'Updating the plan';
    default: return name;
  }
}
function session(slug) {
  if (sessions.has(slug)) return sessions.get(slug);
  const meta = projects.get(slug); if (!meta) throw new Error('Project not found');
  const entry = { busy: false };
  entry.s = new claude.Session({
    cwd: projects.dir(slug), promptFile: projects.composePrompt(meta), resumeId: meta.sessionId, model: settings().model || null,
    readOnly: [projects.brandDir(projects.clientOf(slug))],
    onEvent: ev => onClaudeEvent(slug, entry, ev),
    onExit: (code, err) => {
      if (entry.busy) {
        const msg = /not logged in|login|auth/i.test(err) ? 'Claude is signed out on this PC. Sign in again from the sidebar.' : (err || `Claude stopped (code ${code}).`);
        projects.appendLog(slug, { role: 'error', text: msg });
        send('claude:event', { slug, kind: 'error', text: msg });
        setTimeout(() => kronos.turnEnded(slug, { error: msg }), 0);
      }
      entry.busy = false; send('claude:event', { slug, kind: 'busy', busy: false });
    },
  });
  sessions.set(slug, entry);
  return entry;
}
function onClaudeEvent(slug, entry, ev) {
  if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) {
    const meta = projects.get(slug); if (meta && meta.sessionId !== ev.session_id) { meta.sessionId = ev.session_id; projects.save(meta); }
    return;
  }
  if (ev.type === 'stream_event') {
    const d = ev.event?.delta;
    if (ev.event?.type === 'content_block_delta' && d?.type === 'text_delta') send('claude:event', { slug, kind: 'delta', text: d.text });
    return;
  }
  if (ev.type === 'assistant' && ev.message?.content) {
    for (const b of ev.message.content) {
      if (b.type === 'text' && b.text.trim()) { const e = { role: 'assistant', text: b.text }; projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e }); }
      // Keep the step rail in step with the skill's own status line ("Step 3/7 Ending"), also when the user approves by typing.
      const m = b.type === 'text' && b.text.match(/Step\s+(\d)\s*\/\s*7/);
      if (m) { const meta = projects.get(slug); const n = +m[1]; if (meta && n > meta.step && n < projects.STEPS.length) { meta.step = n; projects.save(meta); send('project:step', { slug, step: n }); } }
      if (b.type === 'tool_use') { const e = { role: 'tool', text: toolLine(b.name, b.input) }; projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e }); }
    }
    return;
  }
  if (ev.type === 'result') {
    entry.busy = false;
    for (const d of ev.permission_denials || []) {
      const e = { role: 'note', text: `Not allowed in the app: ${toolLine(d.tool_name, d.tool_input)}` };
      projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e });
    }
    if (ev.is_error) { const e = { role: 'error', text: ev.result || 'Claude could not finish this turn.' }; projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e }); }
    send('claude:event', { slug, kind: 'busy', busy: false });
    // Kronos jobs run with no person in the loop: the link passes the step or delivers the video.
    setTimeout(() => kronos.turnEnded(slug, { error: ev.is_error ? (ev.result || 'Claude could not finish this turn.') : null }), 0);
    return;
  }
  if (ev.type === 'app_error') { const e = { role: 'error', text: ev.message }; projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e }); }
}
// What changed in a video's references or its client's brand kit since Claude last heard from the user.
const pending = new Map();   // slug -> [lines]
function note(slug, line) { if (!pending.has(slug)) pending.set(slug, []); pending.get(slug).push(line); }
function say(slug, text, label) {
  const entry = session(slug);
  const p = pending.get(slug); pending.delete(slug);
  if (p?.length) text = `[Updated by the user in the app since your last turn]\n${p.join('\n')}\nLook at these before you continue, the way Motion Design's current step needs them.\n\n${text}`;
  const e = { role: 'user', text: label || text }; projects.appendLog(slug, e);
  send('claude:event', { slug, kind: 'message', entry: e });
  entry.busy = true; send('claude:event', { slug, kind: 'busy', busy: true });
  entry.s.send(text);
}

// ---------------------------------------------------------------- output watching for the preview panel
let watcher = null, watchTimer = null;
function watchOutputs(slug) {
  watcher?.close(); watcher = null;
  const out = path.join(projects.dir(slug), 'out');
  if (!fs.existsSync(out)) return;
  try {
    watcher = fs.watch(out, { recursive: true }, () => { clearTimeout(watchTimer); watchTimer = setTimeout(() => send('outputs:changed', { slug }), 400); });
  } catch { /* preview falls back to manual refresh */ }
}

// ---------------------------------------------------------------- IPC
const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => { try { return { ok: true, value: await fn(...a) } } catch (e) { return { ok: false, error: e.message } } });

handle('app:info', () => ({ data: P.data, version: app.getVersion(), skills: readJSON(path.join(P.skills, 'skills.json'), { skills: [] }).skills, steps: projects.STEPS }));
handle('settings:get', () => settings());

// ---------------------------------------------------------------- updates (GitHub releases, signed by Apex Digital Systems)
handle('update:check', o => updater.check(o));
handle('update:download', () => updater.download(p => send('update:progress', p)));
handle('update:apply', async file => {
  await updater.apply(file);
  // the installer window takes over: close conversations cleanly, then leave
  for (const e of sessions.values()) e.s.stop();
  setTimeout(() => app.quit(), 300);
});
handle('settings:set', patch => {
  const s = { ...settings(), ...patch }; writeJSON(P.settings, s);
  if (patch.theme) { nativeTheme.themeSource = s.theme; win?.setTitleBarOverlay?.({ ...OVERLAY[s.theme], height: 52 }); }
  if ('model' in patch) { for (const e of sessions.values()) e.s.stop(); sessions.clear(); }
  return s;
});
handle('claude:status', () => claude.status());
handle('claude:install', () => claude.installClaudeCode());
handle('claude:signin', () => claude.signIn());
handle('claude:send', (slug, text) => say(slug, text));
handle('claude:stop', slug => { const e = sessions.get(slug); if (e) { e.s.stop(); sessions.delete(slug); } });
handle('claude:busy', slug => !!sessions.get(slug)?.busy);

handle('formats:list', () => projects.formats());
const fileURL = f => f ? 'studio://file/' + encodeURIComponent(f) : null;
const latest = slugs => { let img = null, vid = null, n = 0;
  for (const s of slugs) for (const o of projects.outputs(s)) { n++; if (o.kind === 'image' && (!img || o.mtime > img.mtime)) img = o; if (o.kind === 'video' && (!vid || o.mtime > vid.mtime)) vid = o; }
  return { poster: img ? fileURL(img.path) + '?v=' + Math.round(img.mtime) : null, trailer: vid ? fileURL(vid.path) + '?v=' + Math.round(vid.mtime) : null, files: n }; };
const videoCard = v => ({ ...v, ...latest([v.slug]), kronos: kronos.kronosOf(v.slug), refs: (r => r.files.length + r.items.length)(projects.references(v.slug)) });
/** A client with no renders yet shows its own brand: a brand kit image named like a logo, otherwise the newest brand image. */
function brandPoster(client) {
  const imgs = projects.brandFiles(client).filter(f => f.kind === 'image');
  const f = imgs.find(x => /logo/i.test(x.rel)) || imgs[0];
  return f ? fileURL(f.path) + '?v=' + Math.round(f.mtime) : null;
}
handle('clients:list', () => projects.clients().map(c => { const l = latest(c.videos.map(v => v.slug)); return { ...c, videos: c.videos.length, ...l, poster: l.poster || brandPoster(c.slug) }; }));
handle('clients:create', o => projects.createClient(o));
handle('clients:open', client => { const c = projects.getClient(client); if (!c) throw new Error('This client folder is missing or damaged'); return { client: c, videos: projects.videos(client).map(videoCard) }; });
handle('clients:reveal', (client, sub) => shell.openPath(path.join(P.projects, client, sub || '')));
const asFiles = list => list.map(f => ({ ...f, url: fileURL(f.path) + '?v=' + Math.round(f.mtime) }));
handle('brand:list', client => asFiles(projects.brandFiles(client)));
function addBrand(client, paths) {
  const added = projects.addBrand(client, paths);
  if (added.length) for (const v of projects.videos(client)) note(v.slug, `- Added to the client brand kit: ${added.map(a => '`' + a + '`').join(', ')}`);
  return added;
}
handle('brand:add', (client, paths) => addBrand(client, paths));
const pickFiles = async title => (await dialog.showOpenDialog(win, { title, properties: ['openFile', 'multiSelections'] })).filePaths;
handle('brand:pick', async client => addBrand(client, await pickFiles('Add to the brand kit')));
handle('refs:list', slug => { const r = projects.references(slug); return { files: asFiles(r.files), items: r.items }; });
function addRefs(slug, paths) { const added = projects.addRefFiles(slug, paths); if (added.length) note(slug, `- Added reference files: ${added.map(a => '`references/' + a + '`').join(', ')}`); return added; }
handle('refs:add', (slug, paths) => addRefs(slug, paths));
handle('refs:pick', async slug => addRefs(slug, await pickFiles('Add references for this video')));
handle('refs:item', (slug, item) => { const i = projects.addRefItem(slug, item); note(slug, i.type === 'link' ? `- Added a reference link: ${i.url}${i.text ? ` (note: ${i.text})` : ''}` : `- Added a reference note: ${i.text}`); return i; });
handle('refs:remove', (slug, which) => { projects.removeRef(slug, which); note(slug, `- Removed a reference: ${which.file ? '`references/' + which.file + '`' : 'a link or note'}. Stop using it.`); });
function startVideo(meta, extra = '') {
  const fmt = projects.findFormat(meta.formatId);
  say(meta.slug, `start motion design\n\nThis video was created in Redmoon Motion Studio for the client ${projects.getClient(meta.client)?.name || meta.client}, as a ${fmt.name} (${fmt.family}). Motion Design is the rulebook for every step.${meta.brief ? `\n\nWhat the user told the app about it:\n${meta.brief}` : ''}${extra}`, 'Start the video');
}
handle('videos:create', opts => { const meta = projects.create(opts); startVideo(meta); return meta; });
handle('projects:open', slug => { const meta = projects.get(slug); if (!meta) throw new Error('This video folder is missing or damaged'); watchOutputs(slug); return { meta, log: projects.readLog(slug), busy: !!sessions.get(slug)?.busy }; });

/** The one way a Motion Design gate is passed: the Approve button and connected apps both come through here. */
function approveVideo(slug, { from, by, comment, auto } = {}) {
  const meta = projects.get(slug); const steps = projects.STEPS;
  const done = steps[meta.step], next = steps[meta.step + 1];
  if (!next) throw new Error('This video is already at its last step');
  meta.step += 1; projects.save(meta);
  if (auto) {
    say(slug, `[Passed automatically] Step ${meta.step - 1} (${done}) is passed: this is a Kronos Digital job and nobody reviews the steps. If you asked anything, take the option Motion Design recommends and say what you chose. Go ahead with Step ${meta.step}: ${next}, and finish it without stopping to ask.`, `${done} passed automatically (Kronos job)`);
    send('project:step', { slug, step: meta.step });
    return meta;
  }
  const who = from ? `in ${from}${by ? ` by ${by}` : ''}` : 'with the Approve button';
  say(slug, `[Approved] The user approved Step ${meta.step - 1} (${done}) ${who}.${comment ? ` Their comment: ${comment}` : ''} Go ahead with Step ${meta.step}: ${next}.`,
    from ? `Approved ${done} in ${from}${by ? ` (${by})` : ''}` : `Approved ${done}`);
  send('project:step', { slug, step: meta.step });
  return meta;
}
handle('projects:approve', slug => approveVideo(slug));
function logNote(slug, text) { const e = { role: 'note', text }; projects.appendLog(slug, e); send('claude:event', { slug, kind: 'message', entry: e }); }

// ---------------------------------------------------------------- Kronos Digital (see lib/kronos.cjs)
handle('kronos:view', () => kronos.view());
handle('kronos:save', patch => kronos.saveConf(patch));
handle('kronos:check', async () => { await kronos.poll({ manual: true }); return kronos.view(); });

// ---------------------------------------------------------------- connected apps (see lib/connect.cjs)
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
function findVideo(m) {
  const c = projects.clients().find(x => same(x.slug, m.client) || same(x.name, m.client));
  const v = c && c.videos.find(x => same(x.slug.split('/')[1], m.video) || same(x.name, m.video));
  return { client: c, video: v };
}
function saveScript(slug, m) {
  const added = [];
  if (m.text.trim()) {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const tmp = path.join(app.getPath('temp'), `script-${stamp}.md`);
    fs.writeFileSync(tmp, `# Script for ${m.video}\n\nFrom ${m.from}${m.by ? `, sent by ${m.by}` : ''}, ${new Date().toLocaleString()}.\n\n${m.text}\n`);
    added.push(...projects.addRefFiles(slug, [tmp])); fs.rmSync(tmp, { force: true });
  }
  added.push(...projects.addRefFiles(slug, m.files));
  return added.map(a => `references/${a}`);
}
async function fromApp(m) {
  let { client, video } = findVideo(m);
  const sender = `${m.from}${m.by ? ` (${m.by})` : ''}`;
  if (!video) {
    if (m.type !== 'script' || !m.format) throw new Error(`No video "${m.video}" for client "${m.client}"${m.type === 'script' ? '. To create it with this script, add "format" (one of the format ids)' : ''}`);
    if (!projects.findFormat(m.format)) throw new Error(`Unknown format "${m.format}"`);
    if (!client) client = projects.createClient({ name: m.client });
    const meta = projects.create({ client: client.slug, name: m.video, formatId: m.format, brief: '' });
    const files = saveScript(meta.slug, m);
    startVideo(meta, `\n\nThe script arrived from ${sender} and is saved as ${files.map(f => '`' + f + '`').join(', ')}. Treat it as the client's approved script: build the brief around it.`);
    return `Created the video and saved the script as ${files.join(', ')}`;
  }
  const slug = video.slug;
  if (m.type === 'script') {
    const files = saveScript(slug, m);
    say(slug, `[Script from ${sender}] The script for this video arrived from ${m.from} and is saved as ${files.map(f => '`' + f + '`').join(', ')}. Treat it as the client's approved script. Following Motion Design: if the brief is not agreed yet, build it around the script; if it is, say what the script changes in the brief and storyboard and ask before changing anything already approved.`, `Script from ${sender}`);
    return `Saved the script as ${files.join(', ')}`;
  }
  if (m.type === 'notes') { say(slug, `[Notes from ${sender}]\n${m.text}`, `Notes from ${sender}:\n${m.text}`); return 'Sent the notes to Claude'; }
  // approval: only for the step the video is actually at
  const steps = projects.STEPS, at = video.step;
  const want = /^\d+$/.test(String(m.step)) ? +m.step : steps.findIndex(x => same(x, m.step));
  if (want < 0) throw new Error(`Unknown step "${m.step}". Steps: ${steps.map((x, i) => `${i} ${x}`).join(', ')}`);
  if (want !== at) throw new Error(`The video is at Step ${at} (${steps[at]}), not Step ${want} (${steps[want]}). Nothing was approved`);
  approveVideo(slug, { from: m.from, by: m.by, comment: m.text });
  return `Approved Step ${at} (${steps[at]})`;
}
handle('connect:info', () => ({ inbox: connect.dirs.inbox, activity: connect.activity() }));
handle('connect:reveal', () => { fs.mkdirSync(connect.dirs.inbox, { recursive: true }); return shell.openPath(path.dirname(connect.dirs.inbox)); });
handle('projects:outputs', slug => projects.outputs(slug).map(o => ({ ...o, url: 'studio://file/' + encodeURIComponent(o.path) })));
handle('projects:reveal', (slug, sub) => shell.openPath(path.join(projects.dir(slug), sub || '')));
handle('data:reveal', () => shell.openPath(P.data));

handle('tools:list', () => tools.list());
handle('tools:install', id => { tools.install(id, p => send('tools:progress', p)); });
handle('tools:cancel', id => tools.cancel(id));

// Command-line setup: `Redmoon Motion Studio.exe --install-tools` gets every missing tool, then quits.
if (process.argv.includes('--install-tools')) {
  app.whenReady().then(async () => {
    for (const t of tools.list().filter(t => !t.installed)) {
      let last = '';
      await tools.install(t.id, p => { const line = `${t.name}: ${p.phase}${p.progress != null ? ' ' + Math.round(p.progress * 100) + '%' : ''}${p.error ? ' ' + p.error : ''}`; if (line !== last && (p.done || /0%$/.test(line) || p.error)) console.log(line); last = line; });
    }
    console.log(tools.list().map(t => `${t.installed ? 'OK     ' : 'MISSING'} ${t.name}`).join('\n'));
    app.quit();
  });
} else app.whenReady().then(() => {
  protocol.handle('studio', req => {
    const file = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''));
    if (!inside(P.projects, file) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString(), { headers: req.headers });
  });
  createWindow();
  connect.start({
    handle: fromApp,
    isBusy: m => { try { const v = findVideo(m).video; return !!(v && sessions.get(v.slug)?.busy); } catch { return false; } },
    onActivity: e => send('connect:activity', e),
  });
  kronos.start({
    projects, send, settings, startVideo, say, stop: slug => { const e = sessions.get(slug); if (e) { e.s.stop(); sessions.delete(slug); } },
    saveSettings: patch => writeJSON(P.settings, { ...settings(), ...patch }),
    approve: slug => approveVideo(slug, { from: 'Kronos Digital', auto: true }),
    busy: slug => !!sessions.get(slug)?.busy, log: logNote, ffEnv: () => tools.env(),
  });
});
app.on('window-all-closed', () => { for (const e of sessions.values()) e.s.stop(); app.quit(); });
