// Claude connection. The app never handles a password or token: it runs the Claude Code installed on
// this PC, which the user signs in to themselves with their Claude account (studio PCs only).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const tools = require('./tools.cjs');
const { P } = require('./paths.cjs');

function locate() {
  const known = [path.join(os.homedir(), '.local', 'bin', 'claude.exe')];
  for (const p of known) if (fs.existsSync(p)) return p;
  const r = spawnSync('where.exe', ['claude'], { encoding: 'utf8', windowsHide: true });
  const hits = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const exe = hits.find(h => /\.exe$/i.test(h)); if (exe) return exe;
  // npm installs a .cmd shim; the real program sits next to it, so run that directly (no shell needed).
  for (const h of hits.filter(h => /\.cmd$/i.test(h))) {
    const real = path.join(path.dirname(h), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (fs.existsSync(real)) return real;
  }
  return hits.find(h => /\.cmd$/i.test(h)) || null;
}

function spawnClaude(exe, args, opts) {
  // npm-installed Claude Code is a .cmd shim, which Windows only runs through the shell.
  const shell = /\.cmd$/i.test(exe);
  return spawn(shell ? `"${exe}"` : exe, shell ? args.map(a => /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a) : args, { ...opts, shell, windowsHide: true });
}

/** { installed, signedIn, email, plan, version, error } */
function status() {
  const exe = locate();
  if (!exe) return { installed: false, signedIn: false };
  return new Promise(resolve => {
    let out = '';
    const p = spawnClaude(exe, ['auth', 'status'], { env: tools.env() });
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('error', e => resolve({ installed: true, signedIn: false, error: e.message }));
    p.on('close', () => {
      try {
        const j = JSON.parse(out.slice(out.indexOf('{')));
        resolve({ installed: true, signedIn: !!j.loggedIn, method: j.authMethod, email: j.email || null, plan: j.subscriptionType || null, expires: j.loginExpiresAt || null });
      } catch { resolve({ installed: true, signedIn: false, error: out.trim().slice(0, 300) || 'Claude Code did not answer' }); }
    });
  });
}

/** Opens a visible PowerShell window so the user sees and controls the official installer / sign-in. */
function openTerminal(command) {
  spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-Command', command], { detached: true, windowsHide: false }).unref();
}
function installClaudeCode() { openTerminal('irm https://claude.ai/install.ps1 | iex'); }
function signIn() { const exe = locate(); if (exe) openTerminal(`& '${exe}' auth login`); }

// Claude Code permission rules name an absolute folder as //c/Users/...: drive letter in lower case, forward slashes.
const ruleDir = d => '//' + d.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, l) => l.toLowerCase());

// Commands Claude may run without asking. Everything else is refused (print mode cannot prompt).
const ALLOWED = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Skill', 'TodoWrite',
  ...['node', 'npm', 'npx', 'python', 'pip', 'ffmpeg', 'ffprobe', 'rhubarb', 'piper', 'realesrgan-ncnn-vulkan', 'rife-ncnn-vulkan', 'blender', 'ls', 'mkdir', 'cp', 'mv', 'cat', 'head', 'tail', 'wc', 'cd', 'pwd', 'which', 'where', 'unzip', 'tar'].map(c => `Bash(${c} *)`),
  // The bundled skills' own setup and render scripts (reviewed when bundled); not bash in general.
  'Bash(bash .claude/skills/*)', 'Bash(sh .claude/skills/*)'];

/**
 * One live Claude Code conversation for one project. Messages go in as stream-json lines on stdin;
 * events come back as stream-json lines on stdout and are forwarded to the window as they arrive.
 */
class Session {
  constructor({ cwd, promptFile, resumeId, model, readOnly = [], onEvent, onExit }) {
    Object.assign(this, { cwd, promptFile, resumeId, model, readOnly, onEvent, onExit });
    this.proc = null; this.busy = false; this.buf = '';
  }
  start() {
    const exe = locate(); if (!exe) throw new Error('Claude Code is not installed');
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--append-system-prompt-file', this.promptFile, '--permission-mode', 'acceptEdits', '--allowedTools', ...ALLOWED,
      // Only the project's own settings and skills: the PC owner's personal skills, settings and CLAUDE.md stay out.
      '--setting-sources', 'project,local',
      // The project's .claude/skills, packages and node_modules are links into these folders.
      // plus any folder the session only reads (the client's brand kit)...
      ...[P.skills, P.engine, ...this.readOnly].flatMap(d => ['--add-dir', d]),
      // ...all read-only: a skill's template or a brand file is copied into the video before it is changed.
      '--disallowedTools', ...[P.skills, P.engine, ...this.readOnly].map(d => `Edit(${ruleDir(d)}/**)`)];
    if (this.model) args.push('--model', this.model);
    if (this.resumeId) args.push('--resume', this.resumeId);
    this.proc = spawnClaude(exe, args, { cwd: this.cwd, env: tools.env() });
    this.proc.stdout.on('data', d => this.feed(d));
    let err = '';
    this.proc.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    this.proc.on('error', e => this.onEvent({ type: 'app_error', message: e.message }));
    this.proc.on('close', code => { this.proc = null; this.busy = false; this.onExit?.(code, err.trim()); });
  }
  feed(d) {
    this.buf += d; let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'result') this.busy = false;
      this.onEvent(ev);
    }
  }
  send(text) {
    if (!this.proc) this.start();
    this.busy = true;
    this.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n');
  }
  interrupt() { if (this.proc) { this.proc.kill(); } }
  stop() { if (this.proc) { this.proc.stdin.end(); this.proc.kill(); this.proc = null; } }
}

module.exports = { locate, status, installClaudeCode, signIn, Session };
