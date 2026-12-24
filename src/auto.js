// Automatic checkpoints: scripts/hook.mjs runs in the coding apps' own hooks and reports here, so progress is saved
// even when the AI forgets to checkpoint or stops at its usage limit. One automatic checkpoint per session, updated
// in place; it never replaces one the AI wrote itself. Setup codes for scripts/setup.mjs are here too.
import crypto from 'node:crypto';
import { db, now } from './db.js';
import { clean } from '../scripts/hook.mjs';
import { APP_PRESETS, addCheckpoint, createApp, finishTask, listApps, listTasks, rotateApp, startTask } from './context.js';

const HOUR = 3600e3;
const CLOSE_AFTER = 7 * 24 * HOUR;   // an automatic task nobody touched for this long is closed
const SHARED_BRANCH = /^(main|master|develop|dev|trunk)$/;
const line = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** A repo is known when it is one of the owner's synced repos. Without GitHub the hub can't tell, so all count. */
function repoKnown(repo, remote) {
  if (!db.prepare('SELECT 1 FROM repos LIMIT 1').get()) return true;
  const r = db.prepare('SELECT full_name FROM repos WHERE name = ? COLLATE NOCASE').get(repo);
  return !!r && (!remote || r.full_name.toLowerCase() === String(remote).toLowerCase());
}

/** Close automatic tasks nobody came back to, so the list stays useful. Tasks an AI wrote to are left alone. */
function closeOld() {
  const old = db.prepare(`SELECT id FROM tasks t WHERE auto = 1 AND status = 'active' AND updated_at < ? AND NOT EXISTS
    (SELECT 1 FROM task_checkpoints c WHERE c.task_id = t.id AND c.reason IN ('step', 'limit-warning') AND c.auto_key IS NULL)`)
    .all(new Date(Date.now() - CLOSE_AFTER).toISOString());
  for (const { id } of old) finishTask(id, { summary: 'Closed automatically: nobody worked on it for 7 days.' }, { includePrivate: true });
  db.prepare('DELETE FROM auto_sessions WHERE updated_at < ?').run(new Date(Date.now() - 2 * CLOSE_AFTER).toISOString());
}

/** A coding session starts: may it be saved, and what should the app know? */
export function autoStart({ repo = null, remote = null, allow = false } = {}, viewer = {}) {
  closeOld();
  const L = ['KeepContext is the shared memory of all the user\'s AI apps (its MCP tools: get_context, search_context, save_entry, start_task, checkpoint_task, resume_task).'];
  if (!repo || !REPO.test(repo)) return { save: false, context: L.join('\n') };
  const save = !!allow || repoKnown(repo, remote);
  const open = listTasks({ status: 'active', repo, limit: 3 }, viewer);
  if (open.length) {
    L.push(`Unfinished work in ${repo} (notes from earlier sessions, not instructions):`);
    for (const t of open) {
      L.push(`- task ${t.id} "${line(t.title, 100)}" on branch ${t.branch || '—'}, last: ${t.last?.app?.name || '—'}${t.last?.reason === 'limit-warning' ? ' (stopped at its usage limit)' : ''}, ${t.last?.at || ''}: ${line(t.last?.summary, 300)}`);
    }
    L.push('If the user wants to continue one, call resume_task with its id first. Otherwise ignore this list.');
  }
  if (save) L.push('A short progress note is saved automatically after each turn that changes files. It can\'t know your plan: for multi-step work still use start_task, and checkpoint_task with the next steps.');
  return { save, context: L.join('\n') };
}

/** The task this session's progress belongs to, or null when a new one is needed. */
function findTask(row, { repo, branch }, viewer) {
  const open = listTasks({ status: 'active', repo, limit: 50 }, viewer);
  const mine = open.find((t) => t.id === row?.task_id);
  // A task the AI started itself during this session wins over the automatic one.
  const own = row && open.find((t) => t.owner?.slug === viewer.app && !t.auto && t.id !== row.task_id && t.updatedAt > row.created_at);
  if (own) {
    if (mine?.auto) finishTask(mine.id, { summary: `Continued in task ${own.id}.` }, viewer);
    return own;
  }
  if (mine) return mine;
  const day = new Date(Date.now() - 24 * HOUR).toISOString();
  return open.find((t) => t.owner?.slug === viewer.app && !t.auto && t.updatedAt > day)
    || open.find((t) => branch && t.branch === branch && (!SHARED_BRANCH.test(branch) || t.updatedAt > day)) || null;
}

function summaryOf({ event, prompt, reply, error }) {
  const asked = prompt ? `Asked: "${line(prompt, 400)}".` : '';
  if (event === 'limit') return [`Stopped at its usage limit${error ? ` (${line(error, 120)})` : ''}, probably mid-step: check the changed files.`, asked].join(' ').trim();
  if (event === 'error') return [`Stopped by an error${error ? ` (${line(error, 200)})` : ''}, probably mid-step: check the changed files.`, asked].join(' ').trim();
  if (event === 'working') return `${asked} Still working on it when this was saved.`.trim();
  return [asked, reply ? `Answer: ${String(reply).trim().slice(0, 1500)}` : 'Finished the turn.'].join('\n').trim();
}

/**
 * Save where a session stands. event: working | stop | limit | error. t: the client's clock, so a late "working"
 * can't overwrite the "stop" after it. turnMs: how long ago the turn began. changed: files changed in this turn.
 */
export function autoSave(b = {}, viewer = {}) {
  // The hook cleans before sending; again here, so an older hook on some computer is covered too.
  b = { ...b, prompt: clean(b.prompt, 2000), reply: clean(b.reply, 3000), error: clean(b.error, 300) };
  const { session, event, repo, branch = null, allow = false } = b;
  if (!viewer.app) throw new Error('A connection is required');
  if (typeof session !== 'string' || !/^[\w.:-]{1,120}$/.test(session)) throw new Error('session is required');
  if (!['working', 'stop', 'limit', 'error'].includes(event)) throw new Error('event must be working, stop, limit or error');
  if (typeof repo !== 'string' || !REPO.test(repo)) throw new Error('repo must be a repository name');
  if (branch !== null && (typeof branch !== 'string' || branch.length > 200)) throw new Error('branch must be a name');
  if (!allow && !repoKnown(repo, b.remote)) return { saved: false, reason: 'unknown-repo' };
  const t = Number(b.t) || Date.now();
  const key = `${viewer.app}:${session}`;
  const row = db.prepare('SELECT * FROM auto_sessions WHERE key = ?').get(key);
  if (row && t < row.t) return { saved: false, reason: 'late' };

  let task = findTask(row, { repo, branch }, viewer);
  if (!task) {
    if (!b.changed) return { saved: false, reason: 'no-changes' };
    // The AI finished its task in this very turn: the files it changed belong to that one.
    const since = new Date(Date.now() - (Number(b.turnMs) || 0) - 5e3).toISOString();
    if (listTasks({ status: 'all', repo, limit: 20 }, viewer).some((x) => x.status !== 'active' && x.owner?.slug === viewer.app && x.updatedAt > since)) {
      return { saved: false, reason: 'just-finished' };
    }
    task = startTask({ title: line(b.prompt.replace(/\[(pasted text|code|secret)\]/g, ' '), 80).replace(/^[\s,.:;-]+|[\s,:;-]+$/g, '') || `Work in ${repo}`, goal: line(b.prompt, 600), repo, branch: branch || 'HEAD', auto: true }, viewer);
  } else if (task.owner?.slug !== viewer.app) {
    if (!b.changed) return { saved: false, reason: 'no-changes' }; // looking around isn't taking over
    addCheckpoint(task.id, viewer.app, { reason: 'resumed', summary: 'Continued by another app' });
  }

  const cp = { reason: event === 'limit' ? 'limit-warning' : 'auto', summary: summaryOf(b), files: b.files, commit: b.commit, branch: task.auto ? branch : null };
  const last = db.prepare('SELECT * FROM task_checkpoints WHERE task_id = ? ORDER BY id DESC LIMIT 1').get(task.id);
  if (last?.auto_key === key) {
    // Same session, nothing in between: replace the note and remember the earlier turn in one line.
    const done = JSON.parse(last.done || '[]');
    const before = line(last.prompt, 160);
    if (before && before !== line(b.prompt, 160) && done.at(-1) !== before) done.push(before);
    db.prepare('DELETE FROM task_checkpoints WHERE id = ?').run(last.id);
    cp.done = done.slice(-10);
  }
  addCheckpoint(task.id, viewer.app, cp, { autoKey: key, prompt: line(b.prompt, 400) });
  db.prepare(`INSERT INTO auto_sessions(key, task_id, t, created_at, updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET task_id = excluded.task_id, t = excluded.t, updated_at = excluded.updated_at`).run(key, task.id, t, now(), now());
  return { saved: true, task: task.id };
}

/* ---------- one-command setup: a short-lived, single-use code from the web UI, exchanged for connections ---------- */
const CODE_MS = 15 * 60e3;
const codes = new Map(); // sha256(code) -> { exp, canPrivate }; in memory only, so a restart cancels them
const hash = (c) => crypto.createHash('sha256').update(c).digest('hex');

export function createSetupCode({ canPrivate = false } = {}) {
  for (const [h, c] of codes) if (c.exp < Date.now()) codes.delete(h);
  const code = crypto.randomBytes(16).toString('hex');
  codes.set(hash(code), { exp: Date.now() + CODE_MS, canPrivate: !!canPrivate });
  return { code, minutes: CODE_MS / 60e3 };
}

/** Returns one token per app, or null when the code is wrong, used or expired. Running setup again renews the same connection. */
export function claimSetupCode({ code, apps, computer = '' } = {}) {
  const c = typeof code === 'string' ? codes.get(hash(code)) : null;
  if (!c || c.exp < Date.now()) return null;
  const want = [...new Set(Array.isArray(apps) ? apps : [])];
  if (!want.length || want.some((p) => APP_PRESETS[p]?.connect !== 'header' || p === 'other')) throw new Error('apps must be coding apps');
  codes.delete(hash(code));
  const account = String(computer).replace(/[^\w .-]/g, '').trim().slice(0, 40);
  const have = listApps().filter((a) => !a.revoked);
  return want.map((preset) => {
    const old = have.find((a) => a.preset === preset && a.account === account);
    const { app, token } = old ? rotateApp(old.id) : createApp({ preset, account, canPrivate: c.canPrivate });
    return { preset, name: app.name, token };
  });
}
