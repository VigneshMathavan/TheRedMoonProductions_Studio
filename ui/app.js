// Redmoon Motion Studio, window logic.
const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k === 'html') n.innerHTML = v;
    else if (k === 'bg') { if (v) n.style.backgroundImage = `url("${v}")`; }
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(c));
  return n;
};
const icon = name => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + name); s.append(u); return s; };
const fmtMB = mb => mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
const fmtBytes = b => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
const vthumb = o => el('video', { src: `${o.url}?v=${o.mtime}#t=0.5`, preload: 'metadata', muted: true, tabindex: '-1', 'aria-hidden': 'true' });
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const ago = t => { if (!t) return ''; const ms = typeof t === 'number' ? t : Date.parse(t), m = (Date.now() - ms) / 60000;
  return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); };

const S = { info: null, settings: null, claude: null, formats: [], clients: [], client: null, clientMeta: null, videos: [], brand: [], refs: { files: [], items: [] },
  sheetMode: 'video', screen: null, page: null, slug: null, meta: null,
  outputs: [], selected: null, busy: false, draft: null, family: null, formatId: null, tools: [], progress: {}, lastFocus: null };
const allFormats = () => S.formats.flatMap(f => f.formats);
const lastStep = () => S.info.steps.length - 1;
const stepShort = i => i === 0 ? 'Setup' : `Step ${i} of ${lastStep()}`;
const stepLabel = i => i === 0 ? S.info.steps[0] : `Step ${i}: ${S.info.steps[i]}`;

function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 6000); }
function screen(id) { S.screen = id; document.body.dataset.screen = id; for (const s of ['picker', 'connect', 'shell']) $(s).hidden = s !== id; }
const ready = () => S.claude && S.claude.installed && S.claude.signedIn;
function guard() { if (ready()) return true; renderConnect(); screen('connect'); return false; }

// ------------------------------------------------------------------ theme
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  for (const b of document.querySelectorAll('.theme-btn')) { b.querySelector('use').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon'); b.setAttribute('aria-label', t === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'); b.title = b.getAttribute('aria-label'); }
  for (const b of $('themeSeg').querySelectorAll('button')) { b.setAttribute('aria-checked', String(b.dataset.theme === t)); b.tabIndex = b.dataset.theme === t ? 0 : -1; }
}
async function setTheme(t) { S.settings = await studio.settings.set({ theme: t }); applyTheme(t); }
for (const b of document.querySelectorAll('.theme-btn')) b.addEventListener('click', () => setTheme(S.settings.theme === 'dark' ? 'light' : 'dark'));
$('themeSeg').addEventListener('click', e => { const t = e.target.closest('button')?.dataset.theme; if (t) setTheme(t); });
$('themeSeg').addEventListener('keydown', e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); const t = S.settings.theme === 'dark' ? 'light' : 'dark'; setTheme(t).then(() => $('themeSeg').querySelector(`[data-theme="${t}"]`).focus()); } });

// ------------------------------------------------------------------ Claude connection
async function refreshClaude() {
  try { S.claude = await studio.claude.status(); } catch (e) { S.claude = { installed: false, signedIn: false, error: e.message }; }
  const c = S.claude;
  return c;
}
let pollTimer = null;
function renderConnect() {
  const c = S.claude || {};
  $('connectLede').textContent = c.installed
    ? 'Claude Code is on this PC. Sign in with your Claude account once and every video here can use it.'
    : 'The studio works through Claude Code, Anthropic’s app for working with Claude on your PC. Install it, then sign in with your Claude account.';
  const box = $('connectSteps'); box.replaceChildren();
  const row = (t, d, done, action) => el('div', { class: 'row' }, el('div', { class: 'row-text' }, el('b', { text: t }), el('small', { text: d })),
    done ? el('span', { class: 'ok' }, icon('check'), 'Done') : action);
  box.append(row('Install Claude Code', 'Runs Anthropic’s official installer in a PowerShell window.', c.installed,
    el('button', { class: 'btn btn-primary', type: 'button', text: 'Install', onclick: () => { studio.claude.install(); waitForClaude(); } })));
  box.append(row('Sign in with your Claude account', 'Opens Claude Code’s own sign-in, which continues in your browser.', c.signedIn,
    el('button', { class: c.installed ? 'btn btn-primary' : 'btn', type: 'button', text: 'Sign in', disabled: !c.installed, onclick: () => { studio.claude.signIn(); waitForClaude(); } })));
  if (c.error) box.append(el('div', { class: 'row' }, el('div', { class: 'row-text' }, el('b', { text: 'Claude Code reported a problem' }), el('small', { text: c.error })),
    el('button', { class: 'btn', type: 'button', text: 'Check again', onclick: () => boot() })));
}
function waitForClaude() {   // the installer and sign-in run in their own window; check every few seconds until they finish
  clearInterval(pollTimer); let n = 0;
  pollTimer = setInterval(async () => { await refreshClaude(); if (S.screen === 'connect') renderConnect(); if (ready() || ++n > 200) { clearInterval(pollTimer); if (ready()) boot(); } }, 3000);
}

// ------------------------------------------------------------------ opening page: one card per client
async function loadClients() {
  S.clients = await studio.clients.list();
  if (S.screen === 'picker') renderPicker();
  else if (S.screen === 'shell' && S.client) await refreshClient();
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function renderPicker() {
  const h = new Date().getHours();
  $('greeting').textContent = `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}. ${new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}.`;
  const n = S.clients.length;
  $('pickerSub').textContent = n ? `${plural(n, 'client', 'clients')}. Each keeps its brand kit and its videos together; every video has its own references, conversation with Claude and Motion Design steps.` : 'Add a client, then make videos for them. Claude takes each video through the Motion Design steps with you, one approval at a time.';
  const box = $('cards'); box.replaceChildren();
  S.clients.forEach((c, i) => {
    const card = el('button', { class: 'card', type: 'button', onclick: () => openClient(c.slug), 'aria-label': `${c.name}, ${plural(c.videos, 'video', 'videos')}` },
      el('span', { class: c.poster ? 'poster' : 'poster empty', bg: c.poster }),
      el('h3', { text: c.name }), el('span', { class: 'sub', text: plural(c.videos, 'video', 'videos') }),
      el('span', { class: 'chips' }, c.files ? el('span', { class: 'chip', text: plural(c.files, 'file', 'files') }) : null, c.updated ? el('span', { class: 'chip', text: ago(c.updated) }) : null));
    card.style.animationDelay = `${Math.min(i, 8) * 60}ms`;
    box.append(card);
  });
  const add = el('button', { class: 'card card-new', type: 'button', onclick: () => openSheet('client') },
    el('span', { class: 'plus' }, icon('plus')), el('h3', { text: 'New client' }),
    el('p', { text: 'A client holds its brand kit and every video you make for them.' }));
  add.style.animationDelay = `${Math.min(n, 8) * 60}ms`;
  box.append(add);
}
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => openStudioPage(b.dataset.go));

// ------------------------------------------------------------------ command center
function openStudioPage(page) {   // tools and settings, reached without a client
  if (S.screen !== 'shell') { leaveVideo(); S.client = null; S.clientMeta = null; screen('shell'); renderSide(); }
  show(page);
}
async function refreshClient() {
  if (!S.client) return;
  const { client, videos } = await studio.clients.open(S.client);
  S.clientMeta = client; S.videos = videos;
  try { S.brand = await studio.brand.list(S.client); } catch { S.brand = []; }
  renderSide();
  if (S.page === 'videos') { head(); renderVideos(); }
  if (S.page === 'brand') renderBrand();
}
async function openClient(client, page = 'videos') {
  try {
    if (S.client !== client) leaveVideo();
    S.client = client; await refreshClient();
    screen('shell'); show(page);
  } catch (e) { toast(e.message); }
}
function leaveVideo() { if (V) V.pause(); S.slug = null; S.meta = null; S.outputs = []; S.refs = { files: [], items: [] }; }
async function openVideo(slug) {
  try {
    const client = slug.split('/')[0];
    if (S.client !== client) { S.client = client; await refreshClient(); }
    const { meta, log, busy } = await studio.projects.open(slug);
    S.slug = slug; S.meta = meta; S.busy = busy; S.draft = null; S.selected = null; S.outputs = [];
    screen('shell'); renderLog(log); setBusy(busy); await loadRefs(); show('studio');
    $('log').scrollTop = $('log').scrollHeight;
    await loadOutputs(true);
  } catch (e) { toast(e.message); }
}
function backToClients() { leaveVideo(); S.client = null; S.clientMeta = null; screen('picker'); renderPicker(); loadClients(); }
$('switchBtn').addEventListener('click', backToClients);

function renderSide() {
  const c = S.clientMeta, m = S.meta, thumb = $('switchThumb'), poster = S.clients.find(x => x.slug === S.client)?.poster;
  thumb.className = poster ? 'mono' : 'mono empty'; thumb.style.backgroundImage = poster ? `url("${poster}")` : '';
  $('switchName').textContent = c ? c.name : 'Clients';
  for (const b of document.querySelectorAll('.needs-client')) b.hidden = !c;
  for (const b of document.querySelectorAll('.needs-video')) b.hidden = !m;
  $('navVideoLabel').textContent = m ? m.name : 'Video';
  const count = (id, n) => { $(id).hidden = !n; $(id).textContent = String(n || ''); };
  count('videosCount', S.videos.length); count('brandCount', S.brand.length); count('refsCount', S.refs.files.length + S.refs.items.length);
  const foot = $('sideFoot'); foot.replaceChildren();
  if (m) {
    const bar = el('i'); bar.style.width = `${Math.round(m.step / lastStep() * 100)}%`;
    foot.append(el('p', {}, el('span', { text: 'Motion Design' }), el('b', { text: m.step ? `${m.step} of ${lastStep()}` : 'Setup' })), el('div', { class: 'track', role: 'img', 'aria-label': `${m.step} of ${lastStep()} steps approved` }, bar),
      el('p', {}, el('span', { text: `Now: ${S.info.steps[m.step]}` }), el('span', { text: m.step < lastStep() ? `Next: ${S.info.steps[m.step + 1]}` : 'Last step' })));
  } else {
    const cl = S.claude || {};
    foot.append(el('p', {}, el('span', { text: 'Claude' }), el('b', { text: ready() ? cap(cl.plan || 'connected') : 'Not connected' })), el('p', {}, el('span', { text: cl.email || '' })));
  }
  const missing = S.tools.filter(t => !t.installed).length;
  $('toolsNav').hidden = !missing; $('toolsNav').textContent = String(missing);
}
for (const b of document.querySelectorAll('.nav button')) b.addEventListener('click', () => show(b.dataset.page));

const PAGES = ['videos', 'brand', 'studio', 'refs', 'files', 'brief', 'tools', 'settings'];
function show(page) {
  S.page = page;
  for (const p of PAGES) $('pg-' + p).hidden = p !== page;
  for (const b of document.querySelectorAll('.nav button')) { if (b.dataset.page === page) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  if (page !== 'studio' && V) V.pause();
  renderSide(); head();
  if (page === 'videos') renderVideos();
  if (page === 'brand') renderBrand();
  if (page === 'refs') renderRefs();
  if (page === 'files') renderFiles();
  if (page === 'brief') renderBrief();
  if (page === 'tools') loadTools();
  if (page === 'settings') renderSettings();
}
function head() {
  const m = S.meta, c = S.clientMeta, acts = $('pageActions'); acts.replaceChildren();
  const T = { videos: c?.name, brand: 'Brand kit', studio: m?.name, refs: 'References', files: 'Files', brief: 'Brief', tools: 'Tools', settings: 'Settings' }[S.page];
  $('pageTitle').textContent = T || '';
  const folder = (label, fn) => el('button', { class: 'btn', type: 'button', onclick: fn }, icon('folder'), label);
  if (S.page === 'videos' && c) {
    $('pageSub').textContent = S.videos.length ? `${plural(S.videos.length, 'video', 'videos')}. Each has its own format, references and conversation with Claude, and they all share the brand kit.` : 'No videos yet. Each video gets its own format, references and conversation with Claude, and they all share the brand kit.';
    acts.append(folder('Open folder', () => studio.clients.reveal(S.client)),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => openSheet('video') }, icon('plus'), 'New video'));
  } else if (S.page === 'brand' && c) {
    $('pageSub').textContent = `Logo, fonts, colours and guidelines for ${c.name}. Every video for this client shares them, and Claude checks them in each video's Assets step.`;
    acts.append(folder('Open folder', () => studio.clients.reveal(S.client, 'brand')),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: pickBrand }, icon('plus'), 'Add files'));
  } else if (S.page === 'studio' && m) {
    $('pageSub').textContent = `${c?.name || ''} · ${m.format} · ${stepLabel(m.step)}`;
    acts.append(folder('Open folder', () => studio.projects.reveal(S.slug)));
    if (m.step < lastStep()) acts.append(el('button', { class: 'btn btn-primary', type: 'button', id: 'approveBtn', disabled: S.busy, onclick: approve,
      title: `Tells Claude the ${S.info.steps[m.step].toLowerCase()} step is approved` }, icon('check'), `Approve ${S.info.steps[m.step].toLowerCase()}`));
  } else if (S.page === 'refs' && m) {
    $('pageSub').textContent = `Only for ${m.name}. Claude reads them for the brief and again for the storyboard. They guide the look, pacing and tone; nothing in them is copied into the video.`;
    acts.append(folder('Open folder', () => studio.projects.reveal(S.slug, 'references')),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: pickRefs }, icon('plus'), 'Add files'));
  } else if (S.page === 'files') {
    $('pageSub').textContent = 'Everything Claude saved to this video’s out folder, newest first. Click one to look at it in the Studio.';
    acts.append(folder('Open out folder', () => studio.projects.reveal(S.slug, 'out')));
  } else if (S.page === 'brief') {
    $('pageSub').textContent = 'Where the video is, and what it was set up as.';
  } else if (S.page === 'tools') {
    const missing = S.tools.filter(t => !t.installed);
    $('pageSub').textContent = 'The core tools come with the app. Anything missing downloads from its official source into your Redmoon Motion Studio folder.';
    if (missing.length) acts.append(el('button', { class: 'btn btn-primary', type: 'button', disabled: S.tools.some(t => S.progress[t.id] && !S.progress[t.id].done), onclick: getAll },
      `Get all missing (${fmtMB(missing.reduce((a, t) => a + t.sizeMB, 0))})`));
  } else if (S.page === 'settings') {
    $('pageSub').textContent = 'For this PC.';
  } else $('pageSub').textContent = '';
}
async function approve() {
  try { S.meta = await studio.projects.approve(S.slug); renderSide(); head(); } catch (e) { appendEntry({ role: 'error', text: e.message }); }
}

// ------------------------------------------------------------------ client: videos and brand kit
const KRO_CHIP = { making: 'making', delivering: 'sending', delivered: 'delivered', failed: 'could not make', stopped: 'stopped', changed: 'restarting' };
function renderVideos() {
  const box = $('videoCards'); box.replaceChildren();
  S.videos.forEach((v, i) => {
    const card = el('button', { class: 'card', type: 'button', onclick: () => openVideo(v.slug), 'aria-label': `${v.name}, ${v.format}, ${S.info.steps[v.step]}` },
      el('span', { class: v.poster ? 'poster' : 'poster empty', bg: v.poster }),
      el('h3', { text: v.name }), el('span', { class: 'sub', text: `${v.format} · ${v.family}` }),
      el('span', { class: 'chips' }, el('span', { class: 'chip', text: stepLabel(v.step) }),
        v.kronos ? el('span', { class: 'chip', text: `Kronos${v.kronos.round > 1 ? `, round ${v.kronos.round}` : ''}: ${KRO_CHIP[v.kronos.status] || v.kronos.status}` }) : null,
        v.refs ? el('span', { class: 'chip', text: plural(v.refs, 'reference', 'references') }) : null,
        v.files ? el('span', { class: 'chip', text: plural(v.files, 'file', 'files') }) : null, el('span', { class: 'chip', text: ago(v.updated) })));
    card.style.animationDelay = `${Math.min(i, 8) * 60}ms`;
    box.append(card);
  });
  const add = el('button', { class: 'card card-new', type: 'button', onclick: () => openSheet('video') },
    el('span', { class: 'plus' }, icon('plus')), el('h3', { text: 'New video' }),
    el('p', { text: 'Any format: logo sting, explainer, character episode, music video, 3D, captions.' }));
  add.style.animationDelay = `${Math.min(S.videos.length, 8) * 60}ms`;
  box.append(add);
}

const KIND = { image: 'Image', video: 'Clip', audio: 'Audio', pdf: 'PDF', document: 'Document', font: 'Font', design: 'Design file', file: 'File' };
/** A tile for one file: a picture for images and clips, the file type for everything else. */
function fileTile(f, onRemove) {
  const art = f.kind === 'image' ? el('span', { class: 'poster', bg: f.url }) : f.kind === 'video' ? el('span', { class: 'poster' }, vthumb(f), icon('play'))
    : el('span', { class: 'poster kind' }, el('b', { text: (f.rel.split('.').pop() || '').toUpperCase().slice(0, 5) }));
  return el('div', { class: 'panel file tile' }, art, el('b', { text: f.rel, title: f.rel }), el('small', { text: `${KIND[f.kind] || 'File'} · ${fmtBytes(f.size)} · ${ago(f.mtime)}` }),
    onRemove ? el('button', { class: 'icon-btn remove', type: 'button', 'aria-label': `Remove ${f.rel}`, title: 'Remove', onclick: onRemove }, icon('x')) : null);
}
/** A drop area that copies the dropped files in; the button opens the system file picker. */
function dropZone(title, text, onPaths, onPick) {
  const z = el('div', { class: 'panel drop' }, el('div', {}, el('h2', { text: title }), el('p', { class: 'quiet', text })),
    el('button', { class: 'btn', type: 'button', onclick: onPick }, icon('plus'), 'Choose files'));
  z.addEventListener('dragover', e => { e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', e => { if (!z.contains(e.relatedTarget)) z.classList.remove('over'); });
  z.addEventListener('drop', async e => {
    e.preventDefault(); z.classList.remove('over');
    const paths = [...e.dataTransfer.files].map(f => studio.pathOf(f)).filter(Boolean);
    if (paths.length) await onPaths(paths); else toast('Those were not files on this PC. Save them first, then drop them here.');
  });
  return z;
}
function renderBrand() {
  const box = $('pg-brand'); box.replaceChildren();
  if (!S.clientMeta) return;
  box.append(dropZone('Drop brand files here', 'A high-resolution logo (SVG or a large PNG), the brand fonts, a colour list or brand guidelines. They are copied into this client’s brand folder; the originals stay where they are.', addBrand, pickBrand));
  if (!S.brand.length) box.append(el('div', { class: 'panel empty-panel' }, el('h2', { text: 'No brand files yet' }),
    el('p', { class: 'quiet', text: 'Claude asks for these in each video’s Assets step. Anything added here is offered to every video for this client, so you only add it once.' })));
  else box.append(el('div', { class: 'files' }, S.brand.map(f => fileTile(f))));
}
async function brandAdded(a) { if (a.length) toast(`Added ${plural(a.length, 'file', 'files')} to the brand kit.`); S.clients = await studio.clients.list(); await refreshClient(); }
async function addBrand(paths) { try { await brandAdded(await studio.brand.add(S.client, paths)); } catch (e) { toast(e.message); } }
async function pickBrand() { try { await brandAdded(await studio.brand.pick(S.client)); } catch (e) { toast(e.message); } }

// ------------------------------------------------------------------ video: references
async function loadRefs() { try { S.refs = S.slug ? await studio.refs.list(S.slug) : { files: [], items: [] }; } catch { S.refs = { files: [], items: [] }; } renderSide(); }
function renderRefs() {
  const box = $('pg-refs'); box.replaceChildren();
  if (!S.meta) return;
  const r = S.refs;
  box.append(dropZone('Drop references here', 'Images, clips, audio, PDFs or design files. They are copied into this video’s references folder; the originals stay where they are. Claude looks at pictures and frames pulled from clips, but cannot watch a clip or listen to audio, and says what it could not check.', addRefs, pickRefs));

  const url = el('input', { id: 'refUrl', type: 'url', placeholder: 'https://', 'aria-label': 'Link' });
  const note = el('textarea', { id: 'refNote', rows: '2', maxlength: '2000', placeholder: 'What to take from it: the pacing, the colour, the way the logo lands', 'aria-label': 'Note' });
  const err = el('p', { class: 'form-error', role: 'alert', hidden: true });
  const form = el('form', { class: 'panel ref-form', autocomplete: 'off', novalidate: true }, el('h2', { text: 'Add a link or a note' }),
    el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Link ', el('span', { class: 'quiet', text: 'optional' })), url),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: 'Note' }), note), err,
    el('div', { class: 'form-actions' }, el('span', { class: 'quiet', text: 'Claude cannot open links, so say what to take from it or add a screenshot.' }),
      el('button', { class: 'btn btn-primary', type: 'submit' }, 'Add to references')));
  form.addEventListener('submit', async e => {
    e.preventDefault(); err.hidden = true;
    try { await studio.refs.item(S.slug, { url: url.value, text: note.value }); await loadRefs(); renderRefs(); $('refUrl')?.focus(); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
  });
  box.append(form);

  if (!r.files.length && !r.items.length) box.append(el('div', { class: 'panel empty-panel' }, el('h2', { text: 'No references yet' }),
    el('p', { class: 'quiet', text: 'References are optional. Add a video you like the pacing of, a style frame, a competitor ad to stay away from, or a note. Claude reads them before it writes the brief.' })));
  if (r.files.length) box.append(el('div', { class: 'files' }, r.files.map(f => fileTile(f, () => removeRef({ file: f.rel }, f.rel)))));
  if (r.items.length) box.append(el('section', { class: 'panel' }, el('h2', { text: 'Links and notes' }),
    r.items.map(i => el('div', { class: 'row ref-item' }, el('span', { class: 'ref-ic' }, icon(i.type === 'link' ? 'link' : 'note')),
      el('div', { class: 'row-text' }, i.url ? el('a', { href: i.url, target: '_blank', rel: 'noreferrer', class: 'path', text: i.url }) : null, i.text ? el('span', { class: 'ref-text', text: i.text }) : null,
        el('small', { text: ago(i.added) })),
      el('button', { class: 'icon-btn remove', type: 'button', 'aria-label': `Remove this ${i.type}`, title: 'Remove', onclick: () => removeRef({ id: i.id }, i.type === 'link' ? 'the link' : 'the note') }, icon('x'))))));

  const n = S.brand.length;
  box.append(el('section', { class: 'panel' }, el('div', { class: 'row' },
    el('div', { class: 'row-text' }, el('b', { text: `Brand kit for ${S.clientMeta?.name || 'this client'}` }),
      el('small', { text: n ? `${plural(n, 'file', 'files')}, shared by every video for this client. Claude reads them in the Assets step.` : 'Empty. Add the logo, fonts and colours once and every video for this client can use them.' })),
    el('button', { class: 'btn', type: 'button', onclick: () => show('brand') }, icon('swatch'), 'Open brand kit'))));
}
const refsChanged = () => { toast('Claude sees this the next time you send a message or approve a step.'); return loadRefs().then(() => { if (S.page === 'refs') renderRefs(); }); };
async function addRefs(paths) { try { const a = await studio.refs.add(S.slug, paths); if (a.length) await refsChanged(); } catch (e) { toast(e.message); } }
async function pickRefs() { try { const a = await studio.refs.pick(S.slug); if (a.length) await refsChanged(); } catch (e) { toast(e.message); } }
async function removeRef(which, label) {
  try { await studio.refs.remove(S.slug, which); await loadRefs(); renderRefs(); toast(`Removed ${label}. A copy stays in the video’s .studio folder.`); } catch (e) { toast(e.message); }
}
// Files dropped anywhere else would make the window try to open them.
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => e.preventDefault());

// ------------------------------------------------------------------ studio: preview + conversation
async function loadOutputs(pickNewest) {
  if (!S.slug) return;
  try { S.outputs = await studio.projects.outputs(S.slug); } catch { S.outputs = []; }
  if (pickNewest || !S.outputs.some(o => o.path === S.selected)) S.selected = S.outputs[0]?.path || null;
  $('filesCount').hidden = !S.outputs.length; $('filesCount').textContent = String(S.outputs.length);
  renderPreview(); if (S.page === 'files') renderFiles();
}
let V = null;
function renderPreview() {
  const frame = $('frame'), strip = $('strip'), cur = S.outputs.find(o => o.path === S.selected);
  if (V) { V.pause(); V = null; }
  frame.replaceChildren(); strip.replaceChildren();
  if (!cur) {
    frame.append(el('div', { class: 'frame-empty' }, el('img', { src: 'img/opener-mark.png', alt: '' }), el('h2', { text: 'Nothing to show yet' }),
      el('p', { text: 'Storyboards, review stills and renders appear here as soon as Claude saves them to the video’s out folder.' })));
  } else if (cur.kind === 'video') {
    V = el('video', { src: `${cur.url}?v=${cur.mtime}`, controls: true, preload: 'metadata', 'aria-label': cur.rel }); frame.append(V);
  } else frame.append(el('img', { src: `${cur.url}?v=${cur.mtime}`, alt: cur.rel }));
  for (const o of S.outputs.slice(0, 40)) {
    const sel = o.path === S.selected;
    strip.append(el('button', { class: 'thumb', type: 'button', role: 'option', 'aria-selected': String(sel), tabindex: sel ? '0' : '-1', title: `${o.rel} · ${fmtBytes(o.size)} · ${ago(o.mtime)}`, 'aria-label': o.rel,
      bg: o.kind === 'image' ? `${o.url}?v=${o.mtime}` : null, onclick: () => pick(o.path) }, o.kind === 'video' ? [vthumb(o), icon('play')] : null));
  }
}
function pick(path) { S.selected = path; renderPreview(); $('strip').querySelector('[aria-selected="true"]')?.focus(); }
$('strip').addEventListener('keydown', e => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || !S.outputs.length) return; e.preventDefault();
  const n = Math.min(S.outputs.length, 40), i = S.outputs.findIndex(o => o.path === S.selected);
  pick(S.outputs[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n].path);
});

function entryNode(e) {
  if (e.role === 'user') return el('div', { class: 'msg-user', text: e.text });
  if (e.role === 'assistant') return el('div', { class: 'msg-assistant md', html: renderMarkdown(e.text) });
  if (e.role === 'tool') return el('div', { class: 'msg-tool', text: e.text });
  if (e.role === 'note') return el('div', { class: 'msg-note', text: e.text });
  return el('div', { class: 'msg-error', role: 'alert', text: e.text });
}
function renderLog(log) {
  const box = $('log'); box.replaceChildren();
  if (!log.length) box.append(el('p', { class: 'log-empty', text: 'Claude’s messages for this video appear here.' }));
  for (const e of log) box.append(entryNode(e));
}
const nearBottom = b => b.scrollHeight - b.scrollTop - b.clientHeight < 80;
function appendEntry(e) {
  const box = $('log'); box.querySelector('.log-empty')?.remove(); const stick = nearBottom(box);
  if (e.role === 'assistant' && S.draft) { S.draft.remove(); S.draft = null; }
  box.append(entryNode(e)); if (stick) box.scrollTop = box.scrollHeight;
}
function appendDelta(text) {
  const box = $('log'); box.querySelector('.log-empty')?.remove(); const stick = nearBottom(box);
  if (!S.draft) { S.draft = el('div', { class: 'msg-assistant md' }); S.draft._t = ''; box.append(S.draft); }
  S.draft._t += text; S.draft.innerHTML = renderMarkdown(S.draft._t); if (stick) box.scrollTop = box.scrollHeight;
}
function setBusy(b) {
  S.busy = b; $('working').hidden = !b; $('stopBtn').hidden = !b; $('sendBtn').hidden = b;
  const ab = $('approveBtn'); if (ab) ab.disabled = b; syncSend();
}
const syncSend = () => { $('sendBtn').disabled = S.busy || !$('input').value.trim(); };
studio.claude.onEvent(ev => {
  if (ev.slug !== S.slug) { if (ev.kind === 'busy' && !ev.busy) loadClients(); return; }
  if (ev.kind === 'delta') appendDelta(ev.text);
  else if (ev.kind === 'message') appendEntry(ev.entry);
  else if (ev.kind === 'error') appendEntry({ role: 'error', text: ev.text });
  else if (ev.kind === 'busy') { setBusy(ev.busy); if (!ev.busy) S.draft = null; }
});
function growInput() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, 180) + 'px'; }
$('composer').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('input').value.trim(); if (!text || S.busy) return;
  $('input').value = ''; growInput(); syncSend();
  try { await studio.claude.send(S.slug, text); } catch (x) { appendEntry({ role: 'error', text: x.message }); }
});
$('input').addEventListener('input', () => { growInput(); syncSend(); });
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
$('stopBtn').addEventListener('click', async () => { await studio.claude.stop(S.slug); setBusy(false); appendEntry({ role: 'note', text: 'Stopped. Send a message to carry on; Claude keeps the conversation.' }); });

studio.projects.onStep(({ slug, step }) => { if (slug === S.slug && S.meta) { S.meta.step = step; renderSide(); head(); if (S.page === 'brief') renderBrief(); } loadClients(); });
studio.projects.onOutputs(({ slug }) => { if (slug === S.slug) loadOutputs(!(V && !V.paused)); else loadClients(); });

// ------------------------------------------------------------------ files + brief
function renderFiles() {
  const box = $('files'); box.replaceChildren();
  if (!S.outputs.length) {
    box.append(el('div', { class: 'panel empty-panel' }, el('h2', { text: 'No files yet' }), el('p', { class: 'quiet', text: 'Claude saves storyboards, stills and renders to the out folder as the video moves through its steps. They show up here by themselves.' })));
    return;
  }
  for (const o of S.outputs) box.append(el('button', { class: 'panel file', type: 'button', onclick: () => { S.selected = o.path; show('studio'); renderPreview(); } },
    el('span', { class: 'poster', bg: o.kind === 'image' ? `${o.url}?v=${o.mtime}` : null }, o.kind === 'video' ? [vthumb(o), icon('play')] : null),
    el('b', { text: o.rel }), el('small', { text: `${o.kind === 'video' ? 'Video' : 'Image'} · ${fmtBytes(o.size)} · ${ago(o.mtime)}` })));
}
function renderBrief() {
  const m = S.meta, f = allFormats().find(x => x.id === m.formatId) || {}, box = $('pg-brief'); box.replaceChildren();
  const ol = el('ol', { class: 'steps-list' });
  S.info.steps.forEach((name, i) => ol.append(el('li', { class: i < m.step ? 'done' : i === m.step ? 'current' : '', 'aria-current': i === m.step ? 'step' : null },
    el('span', { class: 'n' }, i < m.step ? icon('check') : String(i)), el('span', { text: name }), el('span', { class: 'quiet', text: i < m.step ? 'Approved' : i === m.step ? 'Now' : '' }))));
  for (const n of ol.querySelectorAll('.n .ic')) { n.style.width = '14px'; n.style.height = '14px'; }
  const refs = S.refs.files.length + S.refs.items.length;
  const facts = [['Client', S.clientMeta?.name], ['Format', m.format], ['Kind', m.family], ['Aspect', f.aspect], ['Length', f.length], ['Frame rate', f.fps ? `${f.fps} fps` : null],
    ['References', refs ? plural(refs, 'reference', 'references') : 'None yet'], ['Brand kit', S.brand.length ? plural(S.brand.length, 'file', 'files') : 'Empty'],
    ['Started', m.created ? new Date(m.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null], ['Last change', ago(m.updated)]];
  box.append(el('section', { class: 'panel' }, el('h2', { text: 'Motion Design steps' }), ol),
    el('div', { class: 'stack' },
      el('section', { class: 'panel' }, el('h2', { text: 'Video' }), el('dl', { class: 'facts' }, facts.filter(x => x[1]).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]))),
      el('section', { class: 'panel' }, el('h2', { text: 'Brief as you wrote it' }), el('p', { class: m.brief ? 'brief-text' : 'quiet', text: m.brief || 'No brief yet. Claude asks for it in step 1 and keeps the agreed brief in the conversation.' }))));
}

// ------------------------------------------------------------------ new client / new video
function openSheet(mode) {
  if (!guard()) return;
  if (mode === 'video' && !S.client) mode = 'client';
  S.sheetMode = mode; S.lastFocus = document.activeElement;
  S.formatId = null; $('projName').value = ''; $('projBrief').value = ''; $('createError').hidden = true;
  const video = mode === 'video';
  $('sheetTitle').textContent = video ? `New video for ${S.clientMeta.name}` : 'New client';
  $('sheetSub').textContent = video ? 'Pick the format. Claude starts with the Motion Design setup, then the brief, reading this video’s references and the client’s brand kit as it goes.' : 'A client holds its brand kit and every video you make for them. You add the first video next.';
  $('nameLabel').textContent = video ? 'Video name' : 'Client name';
  $('projName').placeholder = video ? 'Launch film, episode 2, holiday reel' : 'Company or brand';
  for (const id of ['familyTabs', 'formatList', 'briefField']) $(id).hidden = !video;
  renderNew(); $('sheetScrim').hidden = false;
  (video ? $('familyTabs').querySelector('[aria-selected="true"]') : $('projName'))?.focus();
}
function closeSheet() { $('sheetScrim').hidden = true; S.lastFocus?.focus?.(); }
function renderNew() {
  if (S.sheetMode === 'client') { $('formatHint').textContent = ''; $('createBtn').disabled = false; $('createBtn').textContent = 'Create client'; return; }
  $('createBtn').textContent = 'Create video';
  const tabs = $('familyTabs'); tabs.replaceChildren();
  S.family ??= S.formats[0]?.id;
  for (const f of S.formats) tabs.append(el('button', { type: 'button', role: 'tab', 'aria-selected': String(f.id === S.family), tabindex: f.id === S.family ? '0' : '-1', text: f.name,
    onclick: () => { S.family = f.id; renderNew(); tabs.querySelector('[aria-selected="true"]').focus(); } }));
  const fam = S.formats.find(f => f.id === S.family), list = $('formatList'); list.replaceChildren();
  for (const x of fam?.formats || []) list.append(el('button', { class: 'fmt', type: 'button', role: 'radio', 'aria-checked': String(x.id === S.formatId),
    onclick: () => { S.formatId = x.id; renderNew(); $('projName').focus(); } },
    el('b', { text: x.name }), el('span', { text: x.summary }), el('small', { text: `${x.aspect} · ${x.length}${x.fps ? ` · ${x.fps} fps` : ''}` })));
  const chosen = allFormats().find(x => x.id === S.formatId);
  $('formatHint').textContent = chosen ? `${chosen.name}, ${chosen.aspect}, ${chosen.length}.` : 'Pick a format.';
  $('createBtn').disabled = !chosen;
}
$('familyTabs').addEventListener('keydown', e => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault();
  const i = S.formats.findIndex(f => f.id === S.family), j = Math.max(0, Math.min(S.formats.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)));
  S.family = S.formats[j].id; renderNew(); $('familyTabs').querySelector('[aria-selected="true"]').focus();
});
$('newForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('createError'); err.hidden = true;
  const video = S.sheetMode === 'video';
  if (!$('projName').value.trim()) { err.textContent = video ? 'Give the video a name.' : 'Give the client a name.'; err.hidden = false; $('projName').focus(); return; }
  $('createBtn').disabled = true; $('createBtn').textContent = 'Creating';
  try {
    if (video) {
      const meta = await studio.projects.create({ client: S.client, name: $('projName').value, formatId: S.formatId, brief: $('projBrief').value.trim() });
      $('sheetScrim').hidden = true; await refreshClient(); await openVideo(meta.slug);
    } else {
      const c = await studio.clients.create({ name: $('projName').value });
      $('sheetScrim').hidden = true; S.clients = await studio.clients.list(); await openClient(c.slug, 'videos');
    }
  } catch (x) { err.textContent = x.message; err.hidden = false; }
  finally { renderNew(); }
});
$('cancelNewBtn').addEventListener('click', closeSheet);
$('sheetScrim').addEventListener('mousedown', e => { if (e.target === $('sheetScrim')) closeSheet(); });
document.addEventListener('keydown', e => {
  const open = !$('sheetScrim').hidden;
  if (e.key === 'Escape' && open) { e.preventDefault(); closeSheet(); return; }
  if (e.key === 'Tab' && open) {   // keep focus inside the dialog while it is open
    const f = [...$('newForm').querySelectorAll('button:not(:disabled), input')].filter(x => x.offsetParent && x.tabIndex >= 0), first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    return;
  }
  if (!open && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openSheet(S.client ? 'video' : 'client'); }
});

// ------------------------------------------------------------------ tools
async function loadTools() {
  try { S.tools = await studio.tools.list(); renderTools(); }
  catch (e) { $('toolTable').replaceChildren(el('p', { class: 'msg-error', role: 'alert', text: 'Could not read the tool list: ' + e.message })); }
}
function renderTools() {
  const missing = S.tools.filter(t => !t.installed).length;
  $('toolsCount').hidden = !missing; $('toolsCount').textContent = String(missing);
  $('toolsNav').hidden = !missing; $('toolsNav').textContent = String(missing);
  if (S.page !== 'tools' || S.screen !== 'shell') return;
  head();
  const box = $('toolTable'); box.replaceChildren();
  for (const g of [...new Set(S.tools.map(t => t.group))]) {
    const panel = el('section', { class: 'panel' }, el('h2', { text: g }));
    for (const t of S.tools.filter(x => x.group === g)) {
      const pr = S.progress[t.id], active = pr && !pr.done, side = el('div', { class: 'row-side' });
      if (active) {
        const pct = Math.round((pr.progress || 0) * 100), bar = el('i'); bar.style.width = pct + '%';
        side.append(el('div', { class: 'progress' }, el('small', { text: `${pr.phase} ${pct}%` }),
          el('div', { class: 'track', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${t.name} progress` }, bar)),
          el('button', { class: 'btn btn-small', type: 'button', text: 'Cancel', onclick: () => studio.tools.cancel(t.id) }));
      } else if (t.installed) side.append(el('span', { class: 'size', text: fmtMB(t.sizeMB) }), el('span', { class: 'ok' }, icon('check'), 'Installed'));
      else {
        if (pr?.error) side.append(el('span', { class: 'err', text: pr.error }));
        side.append(el('span', { class: 'size', text: fmtMB(t.sizeMB) }), el('button', { class: 'btn btn-small', type: 'button', text: pr?.error ? 'Retry' : 'Get', 'aria-label': `Get ${t.name}`, onclick: () => getTool(t.id) }));
      }
      panel.append(el('div', { class: 'row' }, el('div', { class: 'row-text' }, el('b', { text: t.name }), el('small', { text: `${t.purpose} From ${t.source}.` })), side));
    }
    box.append(panel);
  }
}
function getTool(id) { S.progress[id] = { phase: 'Starting', progress: 0 }; renderTools(); studio.tools.install(id); }
async function getAll() {   // one at a time keeps the connection and the disk steady
  const queue = S.tools.filter(t => !t.installed && !(S.progress[t.id] && !S.progress[t.id].done)).map(t => t.id);
  for (const id of queue) { getTool(id); await new Promise(r => { const off = studio.tools.onProgress(p => { if (p.id === id && p.done) { off(); r(); } }); }); }
}
studio.tools.onProgress(p => { S.progress[p.id] = { ...S.progress[p.id], ...p }; if (p.done) loadTools(); else renderTools(); });

// ------------------------------------------------------------------ settings
function renderSettings() {
  applyTheme(S.settings.theme); $('modelSel').value = S.settings.model || '';
  const c = S.claude || {};
  $('acctText').textContent = !c.installed ? 'Claude Code is not installed on this PC.' : c.signedIn ? `${c.email || 'Your Claude account'}${c.plan ? `, ${cap(c.plan)} plan` : ''}` : 'Signed out';
  $('resignBtn').textContent = c.signedIn ? 'Sign in again' : 'Sign in';
  $('dataPath').textContent = S.info.data;
  $('skillsText').textContent = `${S.info.skills.length} skills ship with the app`;
  $('skillNames').textContent = S.info.skills.join(', ');
  renderUpdates();
  renderConnectApps();
  renderKronos();
}
async function renderConnectApps() {
  const box = $('connectLog'); box.replaceChildren();
  try {
    const { inbox, activity } = await studio.connect.info();
    $('connectPath').textContent = inbox;
    if (!activity.length) { box.append(el('div', { class: 'row' }, el('div', { class: 'row-text' }, el('b', { text: 'Nothing received yet' }), el('small', { text: 'Messages from other apps are listed here with what the studio did with them.' })))); return; }
    for (const a of activity.slice(0, 8)) box.append(el('div', { class: 'row' }, el('div', { class: 'row-text' },
      el('b', { text: `${cap(a.type || 'Message')} from ${a.from || 'an app'}${a.by ? ` (${a.by})` : ''}${a.video ? ` for ${a.client} / ${a.video}` : ''}` }),
      el('small', { class: a.ok ? '' : 'err', text: a.ok ? a.summary : `Not done: ${a.error}` })), el('span', { class: 'size', text: ago(a.at) })));
  } catch (e) { box.append(el('p', { class: 'msg-error', role: 'alert', text: 'Could not read the connected apps folder: ' + e.message })); }
}
$('connectBtn').addEventListener('click', () => studio.connect.reveal());

// ------------------------------------------------------------------ Kronos Digital
const KRO_STATE = {
  making: 'Making', delivering: 'Sending to Kronos', delivered: 'Delivered, Kronos is checking it', failed: 'Kronos was told it could not be made',
  stopped: 'Stopped', changed: 'Script changed, taking it again',
};
let KRO = null;
function kronosStatusText(k) {
  const s = k.status || {};
  if (!k.on) return 'Off. Kronos keeps its scripts until this is on.';
  if (s.state === 'ok') return `Connected. ${s.waiting ? plural(s.waiting, 'piece', 'pieces') + ' waiting in Kronos.' : 'Nothing waiting in Kronos.'}`;
  if (s.state === 'checking') return 'Checking Kronos.';
  return s.error || 'Not connected yet.';
}
function renderKronos(k = KRO) {
  if (!k) { studio.kronos.view().then(v => { KRO = v; if (v) renderKronos(v); }).catch(() => {}); return; }
  $('kroOn').value = k.on ? 'on' : 'off';
  if (document.activeElement !== $('kroUrl')) $('kroUrl').value = k.url;
  $('kroKey').placeholder = k.hasKey ? 'A key is saved. Paste a new one to replace it' : 'Paste the key from Kronos';
  const st = $('kroStatus'); st.textContent = kronosStatusText(k); st.classList.toggle('err', k.on && !['ok', 'checking'].includes(k.status?.state));
  $('kroHook').textContent = k.hook; $('kroHookFw').hidden = !k.remote;
  const box = $('kroJobs'); box.replaceChildren();
  if (!k.jobs.length) { box.append(el('div', { class: 'row' }, el('div', { class: 'row-text' }, el('b', { text: 'No Kronos work yet' }), el('small', { text: k.on ? 'Pieces appear here when Redmoon takes them, with each step until Kronos has the video.' : 'Turn this on and add the key to start taking work.' })))); return; }
  for (const j of k.jobs) {
    const step = j.status === 'making' && j.step != null ? `, Step ${j.step} of 7: ${S.info.steps[j.step]}` : '';
    box.append(el('div', { class: 'row' }, el('div', { class: 'row-text' },
      el('b', { text: `${j.title || 'A piece'} for ${j.company || 'a company'}${j.round > 1 ? `, round ${j.round}` : ''}` }),
      el('small', { class: j.status === 'failed' ? 'err' : '', text: `${KRO_STATE[j.status] || j.status}${step}${j.error && j.status !== 'delivered' ? `. ${j.error}` : ''}` })),
      el('span', { class: 'size', text: ago(j.at) })));
  }
}
$('kroOn').addEventListener('change', async e => { try { KRO = await studio.kronos.save({ on: e.target.value === 'on' }); renderKronos(); } catch (err) { toast(err.message); } });
$('kroForm').addEventListener('submit', async e => {
  e.preventDefault();
  const patch = { url: $('kroUrl').value };
  if ($('kroKey').value.trim()) patch.key = $('kroKey').value;
  try { KRO = await studio.kronos.save(patch); $('kroKey').value = ''; renderKronos(); toast(patch.key ? 'Saved. Redmoon is checking Kronos with the new key.' : 'Saved.'); } catch (err) { toast(err.message); }
});
$('kroCheck').addEventListener('click', async () => {
  const b = $('kroCheck'); b.disabled = true; $('kroStatus').textContent = 'Checking Kronos.';
  try { KRO = await studio.kronos.check(); renderKronos(); } catch (err) { toast(err.message); } finally { b.disabled = false; }
});
studio.kronos.onChange(v => {
  const before = KRO; KRO = v;
  if (S.page === 'settings') renderKronos();
  const taken = v?.jobs.find(j => j.active && !before?.jobs.find(b => b.key === j.key && b.round === j.round && b.status === j.status));
  if (taken && taken.status === 'making') { toast(`Kronos: started "${taken.title}" for ${taken.company}${taken.round > 1 ? `, round ${taken.round}` : ''}.`); loadClients(); }
  const sent = v?.jobs.find(j => j.status === 'delivered' && before?.jobs.find(b => b.key === j.key && b.status !== 'delivered'));
  if (sent) toast(`Kronos: "${sent.title}" was delivered. Kronos is checking it.`);
});
studio.kronos.onUpload(u => { if (u.slug === S.slug) $('pageSub').textContent = `Sending to Kronos: ${u.pct}%`; });
studio.connect.onActivity(e => {
  toast(e.ok ? `${cap(e.type)} from ${e.from}: ${e.summary}.` : `${cap(e.type || 'A message')} from ${e.from || 'an app'} was not applied: ${e.error}.`);
  if (S.page === 'settings') renderConnectApps();
  loadClients(); if (S.slug) loadRefs().then(() => { if (S.page === 'refs') renderRefs(); });
});
$('modelSel').addEventListener('change', async e => { S.settings = await studio.settings.set({ model: e.target.value }); });
$('resignBtn').addEventListener('click', () => { if (!S.claude?.installed) { renderConnect(); screen('connect'); return; } studio.claude.signIn(); waitForClaude(); });
$('dataBtn').addEventListener('click', () => studio.revealData());

// ------------------------------------------------------------------ title sequence
// The check for a newer release starts with the opener. If one is found before the opener clears, the opener holds:
// the moon steps back, the release slides in below it, and the horizon line becomes the download bar.
const UP = { state: null, offer: null, checked: 0, busy: false };
const openerTemplate = $('opener').cloneNode(true);
const updateCheck = studio.settings.get()
  .then(s => s.updates === false ? null : studio.update.check())
  .then(r => { if (r) { UP.state = r; UP.checked = Date.now(); if (r.state === 'available') UP.offer = r; } return r; })
  .catch(e => { UP.state = { state: 'error', error: e.message }; return null; });
const launchedAt = Date.now();

function playOpener() {
  const o = $('opener');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { o.remove(); updateCheck.then(() => { if (UP.offer && Date.now() - launchedAt < 8000) openUpdater(); }); return; }
  o.hidden = false;
  let done = false, held = false;
  const leave = skip => { if (done || held) return; done = true; clearTimeout(t); o.classList.add('leaving'); if (skip) o.classList.add('skip');
    document.body.classList.add('arriving'); setTimeout(() => document.body.classList.remove('arriving'), 1000);
    removeEventListener('keydown', onKey, true); o.addEventListener('animationend', e => { if (e.target === o) o.remove(); });
    // a release that turns up just after the opener cleared still gets its moment, but only right after launch
    updateCheck.then(() => { if (UP.offer && Date.now() - launchedAt < 8000) openUpdater(); else if (UP.offer) toast(`Version ${UP.offer.version} is ready. Install it from Settings.`); }); };
  const onKey = e => { e.preventDefault(); e.stopPropagation(); leave(true); };
  // the opener's own 2.4 s, plus up to 0.9 s more if the check has not answered yet
  const t = setTimeout(() => Promise.race([updateCheck, new Promise(r => setTimeout(r, 900))]).then(() => {
    if (UP.offer && !done) { held = true; removeEventListener('keydown', onKey, true); showUpdate(o, true); } else leave(false);
  }), 2400);
  o.addEventListener('pointerdown', e => { if (!held && !e.target.closest('.op-update')) leave(true); });
  addEventListener('keydown', onKey, true);
}

/** Shows the update over the studio after the opener has gone (from Settings, or a late answer). */
function openUpdater() {
  if (!UP.offer || $('opener')) return;
  const o = openerTemplate.cloneNode(true);
  o.classList.add('still'); o.hidden = false;
  document.body.append(o);
  showUpdate(o, false);
}

function showUpdate(o, fromOpener) {
  const offer = UP.offer;
  const q = sel => o.querySelector(sel);
  const mark = q('.op-mark'), caption = q('.op-caption'), panel = q('.op-update');
  const before = [mark, caption].map(n => n.getBoundingClientRect().top);
  o.classList.add('update'); o.removeAttribute('aria-hidden');
  q('#upTitle').textContent = `Version ${offer.version} is ready`;
  q('#upSub').textContent = `You have version ${offer.current}. ${offer.kind === 'app' ? 'The update' : 'The full installer'} is ${mb(offer.size)}.`;
  const notes = q('#upNotes'); notes.replaceChildren();
  const lines = offer.notes.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 8);
  if (lines.length) {
    const ul = el('ul');
    for (const l of lines) ul.append(el('li', { text: l.replace(/^[-*]\s*/, '') }));
    notes.append(ul);
  } else notes.hidden = true;
  panel.hidden = false;
  // the moon and its caption glide up to make room, from where they were
  if (fromOpener && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    [mark, caption].forEach((n, i) => n.animate([{ transform: `translateY(${before[i] - n.getBoundingClientRect().top}px)` }, { transform: 'none' }], { duration: 900, easing: 'cubic-bezier(.22, 1, .36, 1)' }));
  const go = q('#upGo'), later = q('#upLater'), status = q('#upStatus');
  const close = () => { if (UP.busy) return; removeEventListener('keydown', keys, true); o.classList.add('leaving');
    document.body.classList.add('arriving'); setTimeout(() => document.body.classList.remove('arriving'), 1000);
    o.addEventListener('animationend', e => { if (e.target === o) o.remove(); }); if (S.page === 'settings') renderUpdates(); };
  const keys = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') { const f = [go, later].filter(b => !b.disabled && !b.hidden); const i = f.indexOf(document.activeElement); e.preventDefault(); e.stopPropagation(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length]?.focus(); }
  };
  addEventListener('keydown', keys, true);
  later.addEventListener('click', close);
  go.addEventListener('click', async () => {
    UP.busy = true; go.disabled = later.disabled = true; go.textContent = 'Downloading';
    status.classList.remove('err'); o.classList.add('loading');
    const fill = q('#opFill');
    const off = studio.update.onProgress(p => { const f = p.size ? p.got / p.size : 0; fill.style.setProperty('--p', f.toFixed(4));
      status.textContent = `Downloading ${mb(p.got)} of ${mb(p.size)}`; });
    try {
      const file = await studio.update.download();
      off(); fill.style.setProperty('--p', 1);
      go.textContent = 'Installing';
      status.textContent = 'Download checked against the signed release. Windows will ask for permission to install it.';
      await studio.update.apply(file);
      status.textContent = 'Installing. The studio opens again by itself when it is done.';
    } catch (e) {
      off(); UP.busy = false; o.classList.remove('loading'); fill.style.setProperty('--p', 0);
      status.classList.add('err'); status.textContent = e.message;
      go.textContent = 'Try again'; go.disabled = later.disabled = false; go.focus();
    }
  });
  // The panel appears under wherever the pointer happens to be, so a click meant for something else could land on
  // Update now. The buttons only take clicks once the panel has finished arriving.
  go.disabled = later.disabled = true;
  setTimeout(() => { if (!UP.busy) { go.disabled = later.disabled = false; go.focus(); } }, fromOpener ? 1000 : 600);
}
const mb = b => b >= 1e9 ? (b / 1073741824).toFixed(2) + ' GB' : Math.max(1, Math.round(b / 1048576)) + ' MB';

function renderUpdates() {
  $('verText').textContent = `Version ${S.info.version}`;
  $('updAuto').value = S.settings.updates === false ? 'off' : 'on';
  const r = UP.state, btn = $('updBtn'), t = $('updText');
  t.classList.remove('err');
  btn.textContent = 'Check for updates'; btn.disabled = UP.busy;
  if (UP.offer) { t.textContent = `Version ${UP.offer.version} is ready to install.`; btn.textContent = `Install version ${UP.offer.version}`; }
  else if (!r) t.textContent = 'Not checked yet.';
  else if (r.state === 'checking') { t.textContent = 'Checking GitHub for a newer version.'; btn.disabled = true; }
  else if (r.state === 'unavailable') { t.textContent = 'Updates work in the installed app. This copy runs from the project folder.'; btn.disabled = true; }
  else if (r.state === 'current') t.textContent = `This is the newest version. Checked at ${new Date(UP.checked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  else if (r.state === 'error') { t.textContent = `Could not check: ${r.error}`; t.classList.add('err'); }
}
$('updBtn').addEventListener('click', async () => {
  if (UP.offer) { openUpdater(); return; }
  UP.state = { state: 'checking' }; renderUpdates();
  try { const r = await studio.update.check(); UP.state = r; UP.checked = Date.now(); if (r.state === 'available') { UP.offer = r; openUpdater(); } }
  catch (e) { UP.state = { state: 'error', error: e.message }; }
  renderUpdates();
});
$('updAuto').addEventListener('change', async e => { S.settings = await studio.settings.set({ updates: e.target.value === 'on' }); });

// ------------------------------------------------------------------ boot
async function boot() {
  [S.info, S.settings, S.formats] = await Promise.all([studio.info(), studio.settings.get(), studio.formats()]);
  applyTheme(S.settings.theme);
  loadTools();
  await Promise.all([refreshClaude(), loadClients()]);
  if (!ready()) { renderConnect(); screen('connect'); return; }
  if (!S.screen || S.screen === 'connect') { screen('picker'); renderPicker(); }   // never pull someone away from a screen they already opened
}
playOpener();
boot().catch(e => { document.body.append(el('p', { class: 'msg-error', role: 'alert', text: 'The app could not start: ' + e.message })); });
