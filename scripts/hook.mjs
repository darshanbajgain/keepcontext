#!/usr/bin/env node
// KeepContext automatic checkpoints. Coding apps run this from their own hooks (set up by setup.mjs):
//   node hook.mjs <app>            the app sends the event as JSON on stdin
//   node hook.mjs on|off|status    in a project folder: always / never save it, or show what happens
// It saves where the work stands in git terms plus the last question and answer, to your own hub only. Code blocks
// and anything that looks like a secret are removed first. It never blocks the app: any problem means it does nothing.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(os.homedir(), '.config', 'keepcontext');
const SESSIONS = path.join(DIR, 'sessions');
const EVERY = Number(process.env.KEEPCONTEXT_EVERY_MS || 60e3); // during a long turn, save at most this often
const read = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, j) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(`${f}.${process.pid}`, JSON.stringify(j), { mode: 0o600 }); fs.renameSync(`${f}.${process.pid}`, f); };

/* ---------- what leaves this computer ---------- */
export function clean(s, max) {
  s = String(s || '');
  if (s.length > 12000) { s = s.slice(0, 12000); s = s.slice(0, Math.max(s.lastIndexOf(' '), s.lastIndexOf('\n'), 0)); } // keeps it fast; never ends inside a code
  return s
    .replace(/<pasted_content\b[^<>]{0,80}>[\s\S]*?(<\/pasted_content[^<>]{0,80}>|$)/gi, '[pasted text]')
    .replace(/```[\s\S]*?(```|$)/g, '[code]')
    .replace(/-----BEGIN [\s\S]*?(-----END [^-]*-----|$)/g, '[secret]')
    .replace(/\b(chub_|gh[pousr]_|github_pat_|sk-|sk_live_|sk_test_|pk_live_|rk_live_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|glpat-|npm_|hf_)[\w.-]{8,}/g, '[secret]')
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]*)?/g, '[secret]')
    .replace(/(\/mcp\/k\/)\S+/g, '$1[secret]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@]+@/gi, '$1[secret]@')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]')
    .replace(/((?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)["'`]?\s*(?:[:=]|\bis\b)\s*["'`]?)[^\s"'`,;]{4,}/gi, '$1[secret]')
    .replace(/\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g, (m) => (/^[0-9a-f]{40}$/.test(m) || m.includes('/') && m.split('/').length > 3 || /^([a-z]+|\d+)([/_-]+([a-z]+|\d+))*$/i.test(m) ? m : '[secret]')) // paths and names made of words stay
    // Codes on their own: long hex (not a 40-character commit) and long runs mixing capitals, small letters and digits.
    .replace(/\b[0-9a-f]{32,}\b/gi, (m) => (m.length === 40 ? m : '[secret]'))
    .replace(/\b(?=(?:[A-Za-z]*\d){3})(?=\w*[A-Z])(?=\w*[a-z])[A-Za-z0-9]{28,}\b/g, '[secret]')
    .trim().slice(0, max);
}

/* ---------- each app's own event names and fields → ours ---------- */
const EVENTS = {
  SessionStart: 'start', sessionStart: 'start',
  UserPromptSubmit: 'prompt', userPromptSubmitted: 'prompt', BeforeAgent: 'prompt', beforeSubmitPrompt: 'prompt',
  PostToolUse: 'working', postToolUse: 'working', AfterTool: 'working', afterFileEdit: 'working',
  Stop: 'stop', agentStop: 'stop', AfterAgent: 'stop', stop: 'stop', afterAgentResponse: 'reply',
  StopFailure: 'error', errorOccurred: 'error', ErrorOccurred: 'error',
};
const LIMIT = /rate.?limit|usage.?limit|quota|billing|too many requests|\b429\b|limit reached|out of credits/i;

export function normalise(app, j, eventArg = '') {
  const name = j.hook_event_name || j.hookEventName || eventArg;
  let event = EVENTS[name] || EVENTS[eventArg] || null;
  // Cursor also runs Claude Code's hooks; it has its own, so don't record its work as Claude's.
  if (app === 'claude-code' && j.cursor_version) event = null;
  const err = typeof j.error === 'string' ? `${j.error} ${j.error_details || ''}` : j.error?.message ? `${j.error.name || ''} ${j.error.message}` : '';
  const broken = app === 'antigravity' && event === 'stop' ? err.trim() : event === 'error' ? err.trim() || 'error' : '';
  if (app === 'cursor' && event === 'stop' && j.status === 'error') event = 'error';
  if (broken) event = LIMIT.test(broken) ? 'limit' : 'error';
  // Copilot reports errors it recovers from as well: those aren't the end of the turn.
  if (app === 'copilot' && event === 'error' && j.recoverable) event = null;
  return {
    event,
    session: String(j.session_id || j.sessionId || j.conversationId || j.conversation_id || ''),
    cwd: j.workspacePaths?.[0] || j.workspace_roots?.[0] || j.cwd || process.cwd(),
    prompt: String(j.prompt || j.userPrompt || j.lastUserInput || '').slice(0, 4000),
    reply: event === 'stop' || event === 'reply' ? String(j.last_assistant_message || j.prompt_response || j.text || '').slice(0, 8000) : '',
    transcript: j.transcript_path || j.transcriptPath || '',
    error: broken.slice(0, 300),
  };
}

/** Copilot and Antigravity don't pass the answer: take the last assistant text from the end of their transcript, if recognisable. */
export function lastReply(file) {
  try {
    const f = file.replace(/^~(?=\/)/, os.homedir());
    const size = fs.statSync(f).size, len = Math.min(size, 400e3), buf = Buffer.alloc(len);
    const fd = fs.openSync(f, 'r'); fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
    const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => typeof x === 'string' || (x?.text && (!x.type || /text/.test(x.type)))).map((x) => x.text || x).join('\n') : c?.text || '');
    for (const l of buf.toString('utf8').split('\n').reverse()) {
      let j; try { j = JSON.parse(l); } catch { continue; }
      const who = [j.type, j.role, j.source, j.message?.role, j.data?.role].filter((x) => typeof x === 'string').join(' ');
      if (/user/i.test(who) && !/assistant|model/i.test(who)) return '';
      if (!/assistant|model/i.test(who) || /tool|reasoning|thinking/i.test(who)) continue;
      const t = text(j.content ?? j.text ?? j.message?.content ?? j.data?.content);
      if (t.trim()) return t;
    }
  } catch { /* unknown format or no file: the note works without it */ }
  return '';
}

/* ---------- git ---------- */
const git = (cwd, ...a) => { try { return execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', timeout: 5000, maxBuffer: 8e6, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trimEnd(); } catch { return null; } };
export function gitState(cwd) {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  if (!root) return null;
  const url = git(root, 'config', '--get', 'remote.origin.url') || '';
  const remote = url.replace(/\.git\/?$/, '').match(/([^/:\s]+\/[^/:\s]+)$/)?.[1] || null;
  const files = (git(root, 'status', '--porcelain', '-z', '--untracked-files=normal') || '').split('\0').filter((x) => /^[ MADRCUT?!]{2} /.test(x)).map((x) => x.slice(3));
  const commit = git(root, 'rev-parse', '--short', 'HEAD');
  const print = crypto.createHash('sha256').update(`${commit}`);
  for (const f of files.slice(0, 300)) { let s; try { s = fs.statSync(path.join(root, f)); } catch { /* deleted */ } print.update(`\0${f}:${s?.mtimeMs}:${s?.size}`); }
  return { root, remote, repo: (remote ? remote.split('/')[1] : path.basename(root)).slice(0, 100), branch: git(root, 'symbolic-ref', '--short', '-q', 'HEAD'), commit, files, print: print.digest('hex') };
}
const choice = (root) => read(path.join(DIR, 'folders.json'), {})[root]; // 'on' | 'off' | undefined

/* ---------- the hub ---------- */
async function post(app, p, body, ms) {
  const c = read(path.join(DIR, 'hooks', `${app}.json`));
  if (!c?.url || !c.token) throw new Error('not set up');
  const r = await fetch(`${c.url}/api/auto/${p}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`the hub answered ${r.status}`);
  return r.json();
}
const stateFile = (app, session) => path.join(SESSIONS, `${crypto.createHash('sha256').update(`${app}:${session}`).digest('hex')}.json`);
const report = (app, r) => { try { write(path.join(DIR, 'last', `${app}.json`), { at: new Date().toISOString(), ...r }); } catch { /* only for "status" */ } };

function answer(app, context) {
  if (!context) return app === 'antigravity' ? { decision: 'stop' } : {};
  if (app === 'antigravity') return { injectSteps: [{ systemMessage: { systemMessage: context } }] };
  if (app === 'cursor') return { additional_context: context };
  const h = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } };
  return app === 'copilot' ? { additionalContext: context, ...h } : h;
}

async function onStart(app, e) {
  const g = gitState(e.cwd);
  const pick = g && choice(g.root);
  if (pick === 'off') return '';
  const r = await post(app, 'start', { repo: g?.repo, remote: g?.remote, allow: pick === 'on' }, 4000);
  if (e.session) write(stateFile(app, e.session), { print: g?.print, save: r.save });
  report(app, { ok: true, event: 'start', repo: g?.repo || null, saving: !!r.save });
  return r.context;
}

/** Everything after the start runs in a detached copy of this script, so the app never waits. */
async function background(app, e) {
  const f = stateFile(app, e.session);
  const s = read(f, {});
  const g = gitState(e.cwd);
  if (!g || choice(g.root) === 'off') return;
  if (e.event === 'prompt' && !fs.existsSync(path.join(DIR, 'last', `${app}.json`))) report(app, { ok: true, event: 'prompt', repo: g.repo, reason: 'no files changed yet' });
  if (e.event === 'prompt') return write(f, { ...s, prompt: clean(e.prompt, 2000), turn: e.t, print: g.print, sent: e.t, reply: '' });
  if (e.event === 'reply') return write(f, { ...s, reply: clean(e.reply, 3000) });
  const prompt = clean(e.prompt, 2000) || s.prompt || '';
  const changed = s.print ? s.print !== g.print : g.files.length > 0;
  if (!changed && !s.saved) return;
  if (e.event === 'working') write(f, { ...s, sent: e.t });
  const reply = e.event === 'stop' ? clean(e.reply || s.reply || (e.transcript && lastReply(e.transcript)), 3000) : '';
  const r = await post(app, 'save', {
    session: e.session.replace(/[^\w.:-]/g, '_').slice(0, 120), event: e.event, t: e.t, turnMs: s.turn ? e.t - s.turn : 0, changed, prompt, reply,
    error: clean(e.error, 300), repo: g.repo, remote: g.remote, branch: g.branch, commit: g.commit, files: g.files.slice(0, 30), allow: choice(g.root) === 'on',
  }, 20e3);
  // The turn is over: what is on disk now is the starting point for the next one.
  const now = read(f, s);
  write(f, { ...now, saved: s.saved || r.saved, sent: e.t, ...(e.event === 'working' ? {} : { print: g.print }) });
  report(app, { ok: true, event: e.event, repo: g.repo, saved: r.saved, reason: r.reason || null, task: r.task || null });
}

function tidy() {
  try { for (const f of fs.readdirSync(SESSIONS)) { const p = path.join(SESSIONS, f); if (Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) fs.unlinkSync(p); } } catch { /* nothing yet */ }
}

function command(cmd) {
  const g = gitState(process.cwd());
  if (!g) return console.log('Run this inside a git project.');
  const f = path.join(DIR, 'folders.json');
  if (cmd !== 'status') { write(f, { ...read(f, {}), [g.root]: cmd }); console.log(`Automatic saving is ${cmd} for ${g.root}`); return; }
  console.log(`${g.repo}: ${{ on: 'always saved', off: 'never saved' }[choice(g.root)] || 'saved if the hub knows this repo'}`);
  for (const a of fs.existsSync(path.join(DIR, 'hooks')) ? fs.readdirSync(path.join(DIR, 'hooks')) : []) {
    const l = read(path.join(DIR, 'last', a));
    console.log(`  ${a.replace('.json', '')}: ${l ? `${l.at} ${l.ok ? `${l.event}${l.task ? `, saved in task ${l.task}` : l.reason ? `, not saved (${l.reason})` : ''}` : `problem: ${l.error}`}` : `has not run yet${a === 'codex.json' ? ' (approve its hooks: /hooks in the terminal, Settings → Hooks in VS Code)' : ''}`}`);
  }
}

async function main() {
  const [app, eventArg] = process.argv.slice(2);
  if (['on', 'off', 'status'].includes(app)) return command(app);
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch { /* no input */ }
  if (eventArg === '--background') {
    const e = JSON.parse(input);
    try { await background(app, e); } catch (x) { report(app, { ok: false, event: e.event, error: String(x.message).slice(0, 200) }); }
    return;
  }
  let context = '';
  try {
    const e = normalise(app, JSON.parse(input || '{}'), eventArg);
    if (e.event === 'start') { tidy(); context = await onStart(app, e); }
    else if (e.event && e.session && !(e.event === 'working' && Date.now() - (read(stateFile(app, e.session))?.sent || 0) < EVERY)) {
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), app, '--background'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      p.stdin.on('error', () => {});
      await new Promise((r) => p.stdin.end(JSON.stringify({ ...e, t: Date.now() }), r));
      p.unref();
    }
  } catch (x) { report(app, { ok: false, event: 'start', error: String(x.message).slice(0, 200) }); }
  process.stdout.write(JSON.stringify(answer(app, context)));
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
