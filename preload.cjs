// The only bridge between the window and the app: named calls, no raw Node access.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = async (ch, ...a) => { const r = await ipcRenderer.invoke(ch, ...a); if (!r.ok) throw new Error(r.error); return r.value; };
const on = ch => fn => { const h = (_e, v) => fn(v); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };

contextBridge.exposeInMainWorld('studio', {
  info: () => call('app:info'),
  settings: { get: () => call('settings:get'), set: patch => call('settings:set', patch) },
  claude: {
    status: () => call('claude:status'), install: () => call('claude:install'), signIn: () => call('claude:signin'),
    send: (slug, text) => call('claude:send', slug, text), stop: slug => call('claude:stop', slug), busy: slug => call('claude:busy', slug),
    onEvent: on('claude:event'),
  },
  formats: () => call('formats:list'),
  clients: { list: () => call('clients:list'), create: o => call('clients:create', o), open: c => call('clients:open', c), reveal: (c, sub) => call('clients:reveal', c, sub) },
  brand: { list: c => call('brand:list', c), add: (c, paths) => call('brand:add', c, paths), pick: c => call('brand:pick', c) },
  refs: { list: slug => call('refs:list', slug), add: (slug, paths) => call('refs:add', slug, paths), pick: slug => call('refs:pick', slug),
    item: (slug, item) => call('refs:item', slug, item), remove: (slug, which) => call('refs:remove', slug, which) },
  // Where a file dropped on the window lives on disk (Electron no longer puts it on File.path).
  pathOf: file => webUtils.getPathForFile(file),
  projects: {
    create: o => call('videos:create', o), open: slug => call('projects:open', slug),
    approve: slug => call('projects:approve', slug), outputs: slug => call('projects:outputs', slug),
    reveal: (slug, sub) => call('projects:reveal', slug, sub), onOutputs: on('outputs:changed'), onStep: on('project:step'),
  },
  revealData: () => call('data:reveal'),
  update: { check: o => call('update:check', o), download: () => call('update:download'), apply: file => call('update:apply', file), onProgress: on('update:progress') },
  kronos: { view: () => call('kronos:view'), save: patch => call('kronos:save', patch), check: () => call('kronos:check'), onChange: on('kronos:changed'), onUpload: on('kronos:upload') },
  connect: { info: () => call('connect:info'), reveal: () => call('connect:reveal'), onActivity: on('connect:activity') },
  tools: { list: () => call('tools:list'), install: id => call('tools:install', id), cancel: id => call('tools:cancel', id), onProgress: on('tools:progress') },
});
