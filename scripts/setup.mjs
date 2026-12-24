// KeepContext setup for the coding apps on this computer (started by setup.sh). For each app it finds:
//   1. connects it to your hub (MCP), keeping a connection that already works
//   2. adds the "use KeepContext" instruction to the app's personal instructions
//   3. turns on automatic checkpoints: hook.mjs in the app's own hooks
// Only files in your home folder change. Each one is copied to <file>.before-keepcontext the first time.
// Running it again is safe. --undo takes out 2 and 3. Tokens are never printed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HUB = '__HUB_URL__';
const H = os.homedir();
const DIR = path.join(H, '.config', 'keepcontext');
const RUNNER = path.join(DIR, 'hook.sh');
const args = process.argv.slice(2);
const undo = args.includes('--undo');
const code = args.find((a) => /^[0-9a-f]{32}$/.test(a));
const only = args.find((a) => a.startsWith('--apps='))?.slice(7).split(',');
const mac = process.platform === 'darwin';
const at = (...p) => path.join(H, ...p);
const has = (p) => fs.existsSync(p);
const vscode = mac ? at('Library', 'Application Support', 'Code', 'User') : at('.config', 'Code', 'User');

/* ---------- files ---------- */
class Skip extends Error {}
const home = (f) => f.replace(H, '~');
const text = (f) => (has(f) ? fs.readFileSync(f, 'utf8') : '');
function save(file, content, mode) {
  const f = has(file) ? fs.realpathSync(file) : file; // keep a symlinked dotfile a symlink
  if (text(f) === content) return;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const old = has(f) ? fs.statSync(f).mode & 0o777 : null;
  if (old !== null && !f.startsWith(DIR) && !has(`${f}.before-keepcontext`)) { fs.copyFileSync(f, `${f}.before-keepcontext`); fs.chmodSync(`${f}.before-keepcontext`, 0o600); }
  const m = mode ?? old ?? 0o644;
  fs.writeFileSync(`${f}.keepcontext-tmp`, content, { mode: m });
  fs.chmodSync(`${f}.keepcontext-tmp`, m);
  fs.renameSync(`${f}.keepcontext-tmp`, f);
}
function json(f) {
  const t = text(f);
  if (!t.trim()) return {};
  let j; try { j = JSON.parse(t); } catch { /* below */ }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Skip(`${home(f)} has comments or isn't plain JSON, so I left it alone`);
  return j;
}
const saveJson = (f, j, mode) => save(f, `${JSON.stringify(j, null, 2)}\n`, mode);
const onPath = (c) => { try { return execFileSync(mac || process.platform === 'linux' ? 'which' : 'where', [c], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0].trim() || null; } catch { return null; } };
const extension = (re) => ['.vscode', '.vscode-insiders', '.cursor', '.antigravity', '.antigravity-ide', '.vscode-server'].flatMap((d) => { const e = at(d, 'extensions'); return has(e) ? fs.readdirSync(e).filter((n) => re.test(n)).sort().map((n) => path.join(e, n)) : []; }).at(-1);

/* ---------- the hub entry in each app's MCP settings ---------- */
const token = (s) => String(s || '').match(/chub_[0-9a-f]{64}/)?.[0] || null;
const isHub = (name, url) => name === 'keepcontext' || name === 'context-hub' || String(url || '').startsWith(`${HUB}/mcp`);
function jsonServer(file, key, entry) {
  const find = () => Object.entries(json(file)[key] || {}).find(([n, v]) => isHub(n, v?.url || v?.serverUrl || v?.httpUrl));
  return {
    get: () => { const e = find(); return e ? token(JSON.stringify(e[1])) : null; },
    set: (tok) => { const j = json(file), name = find()?.[0] || 'keepcontext'; j[key] = { ...(j[key] || {}), [name]: entry(tok) }; saveJson(file, j, 0o600); },
  };
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const claudeBin = () => { const e = extension(/^anthropic\.claude-code-/); const b = e && path.join(e, 'resources', 'native-binary', 'claude'); return onPath('claude') || (b && has(b) ? b : null); };
const claude = {
  get: () => { const s = Object.entries(json(at('.claude.json')).mcpServers || {}).find(([n, v]) => isHub(n, v?.url)); return s ? token(JSON.stringify(s[1])) : null; },
  set: (tok) => {
    const name = Object.entries(json(at('.claude.json')).mcpServers || {}).find(([n, v]) => isHub(n, v?.url))?.[0] || 'keepcontext';
    const run = (...a) => execFileSync(claudeBin(), a, { stdio: 'ignore', timeout: 60e3 });
    try { run('mcp', 'remove', name, '-s', 'user'); } catch { /* not there yet */ }
    // execFile errors repeat the command line, which has the token: never show them.
    try { run('mcp', 'add', '--transport', 'http', '--scope', 'user', name, `${HUB}/mcp`, '--header', `Authorization: Bearer ${tok}`); } catch { throw new Error('"claude mcp add" failed'); }
  },
};
const codexToml = at('.codex', 'config.toml');
const codex = {
  // One [mcp_servers.x] table: from its header to the next one.
  tables: () => [...text(codexToml).matchAll(/^\[mcp_servers\.("?)([\w-]+)\1\][^\n]*\n(?:(?!\s*\[)[^\n]*(?:\n|$))*/gm)],
  find: () => codex.tables().find((m) => isHub(m[2], m[0].match(/url\s*=\s*"([^"]*)"/)?.[1])),
  get: () => token(codex.find()?.[0]),
  set: (tok) => {
    const m = codex.find(), t = text(codexToml);
    const block = `[mcp_servers.${m?.[2] || 'keepcontext'}]\nurl = "${HUB}/mcp"\nhttp_headers = { "Authorization" = "Bearer ${tok}" }\n\n`;
    save(codexToml, m ? t.slice(0, m.index) + block + t.slice(m.index + m[0].length) : `${t && `${t.trimEnd()}\n\n`}${block}`, 0o600);
  },
};

/* ---------- hooks: one entry per event, all pointing at hook.sh ---------- */
const cmd = (app, ev = '') => `"${RUNNER}" ${app}${ev && ` ${ev}`}`;
const ours = (x) => JSON.stringify(x).includes('/keepcontext/hook.sh');
/** Claude Code, Codex and Gemini CLI: { hooks: { Event: [{ matcher, hooks: [{ command }] }] } }. ms: Gemini counts timeouts in milliseconds. */
function groupHooks(file, app, events, { ms = 1 } = {}) {
  const j = json(file), hooks = { ...(j.hooks || {}) };
  for (const ev of Object.keys(hooks)) { if (Array.isArray(hooks[ev])) { hooks[ev] = hooks[ev].filter((g) => !ours(g)); if (!hooks[ev].length) delete hooks[ev]; } }
  if (!undo) for (const [ev, matcher] of Object.entries(events)) hooks[ev] = [...(hooks[ev] || []), { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd(app), timeout: 10 * ms }] }];
  if (Object.keys(hooks).length) j.hooks = hooks; else delete j.hooks;
  if (undo && !has(file)) return;
  saveJson(file, j);
}
const remove = (f) => { if (has(f)) fs.unlinkSync(f); };

const APPS = {
  'claude-code': {
    label: 'Claude Code', found: () => !!claudeBin(), mcp: claude, notes: at('.claude', 'CLAUDE.md'), then: 'start a new session',
    hooks: () => groupHooks(at('.claude', 'settings.json'), 'claude-code', { SessionStart: '', UserPromptSubmit: '', PostToolUse: 'Edit|Write|MultiEdit|NotebookEdit|Bash', Stop: '', StopFailure: '' }),
  },
  codex: {
    label: 'Codex', found: () => !!onPath('codex') || has(at('.codex')) || !!extension(/^openai\.chatgpt-/), mcp: codex, notes: at('.codex', 'AGENTS.md'),
    then: 'restart it. Codex asks you once to trust the new hooks: open /hooks (in VS Code: Codex Settings → Hooks) and approve the 4 KeepContext ones, or nothing is saved',
    hooks: () => groupHooks(at('.codex', 'hooks.json'), 'codex', { SessionStart: '', UserPromptSubmit: '', PostToolUse: '', Stop: '' }),
  },
  copilot: {
    label: 'Copilot (VS Code)', found: () => has(vscode), notes: path.join(vscode, 'prompts', 'keepcontext.instructions.md'), then: 'reload VS Code (Ctrl+Shift+P → Reload Window)',
    mcp: jsonServer(path.join(vscode, 'mcp.json'), 'servers', (t) => ({ type: 'http', url: `${HUB}/mcp`, headers: auth(t) })),
    hooks: () => {
      const f = path.join(process.env.COPILOT_HOME || at('.copilot'), 'hooks', 'keepcontext.json');
      if (undo) return remove(f);
      saveJson(f, { version: 1, hooks: Object.fromEntries(['sessionStart', 'userPromptSubmitted', 'postToolUse', 'agentStop', 'errorOccurred'].map((ev) => [ev, [{ type: 'command', command: cmd('copilot', ev), timeoutSec: 10 }]])) });
    },
  },
  antigravity: {
    label: 'Antigravity', found: () => has(at('.gemini', 'antigravity')) || has(at('.gemini', 'antigravity-ide')) || !!onPath('agy'), notes: at('.gemini', 'GEMINI.md'), then: 'restart it',
    mcp: jsonServer(at('.gemini', 'config', 'mcp_config.json'), 'mcpServers', (t) => ({ serverUrl: `${HUB}/mcp`, headers: auth(t) })),
    hooks: () => {
      const f = at('.gemini', 'config', 'hooks.json'), j = json(f);
      delete j.keepcontext;
      const h = (ev) => ({ type: 'command', command: cmd('antigravity', ev), timeout: 10 });
      if (!undo) j.keepcontext = { SessionStart: [h('SessionStart')], PostToolUse: [{ matcher: '*', hooks: [h('PostToolUse')] }], Stop: [h('Stop')] };
      if (!undo || has(f)) saveJson(f, j);
    },
  },
  cursor: {
    label: 'Cursor', found: () => has(at('.cursor')), then: 'restart it',
    mcp: jsonServer(at('.cursor', 'mcp.json'), 'mcpServers', (t) => ({ url: `${HUB}/mcp`, headers: auth(t) })),
    hooks: () => {
      const f = at('.cursor', 'hooks.json'), j = json(f), hooks = { ...(j.hooks || {}) };
      for (const ev of Object.keys(hooks)) { hooks[ev] = hooks[ev].filter((x) => !ours(x)); if (!hooks[ev].length) delete hooks[ev]; }
      if (!undo) for (const ev of ['sessionStart', 'beforeSubmitPrompt', 'afterFileEdit', 'afterAgentResponse', 'stop']) hooks[ev] = [...(hooks[ev] || []), { command: cmd('cursor', ev), timeout: 10 }];
      if (!undo || has(f)) saveJson(f, { version: 1, ...j, hooks });
    },
  },
  'gemini-cli': {
    label: 'Gemini CLI', found: () => !!onPath('gemini'), notes: at('.gemini', 'GEMINI.md'), then: 'start a new session',
    mcp: jsonServer(at('.gemini', 'settings.json'), 'mcpServers', (t) => ({ httpUrl: `${HUB}/mcp`, headers: auth(t), timeout: 30000 })),
    hooks: () => groupHooks(at('.gemini', 'settings.json'), 'gemini-cli', { SessionStart: '', BeforeAgent: '', AfterTool: '*', AfterAgent: '' }, { ms: 1000 }),
  },
};

/* ---------- the "use KeepContext" instruction ---------- */
const A = '<!-- keepcontext:start -->', Z = '<!-- keepcontext:end -->';
const RULES = `${A}
## KeepContext: my shared memory across AI apps
- At the start of a task, call \`get_context\` from the KeepContext MCP server (pass \`repo\` = the repository name) and follow its standing instructions.
- Before asking me for background, use \`search_context\`.
- Save new ideas, decisions, todos and notes with \`save_entry\`.
- For multi-step work, \`start_task\`, then \`checkpoint_task\` after each step, so another app can continue with \`resume_task\` if you stop. At the start, check \`list_open_tasks\`.
- When I say "continue", first look for an open task for this repository and resume it.
- Work or company repos: save only high-level summaries with \`private: true\`. Never save code, secrets or customer data.
- Never print tokens or the secret \`/mcp/k/…\` URL.
${Z}`;
function notes(app, file) {
  if (!file) return 'its instructions come with each session';
  const t = text(file), i = t.indexOf(A), j = t.indexOf(Z);
  const rest = i >= 0 && j > i ? `${t.slice(0, i).trimEnd()}\n\n${t.slice(j + Z.length).trimStart()}`.trim() : t.trim();
  const own = app === 'copilot';
  if (undo) {
    if (i < 0) return '';
    if (own) remove(file); else save(file, rest ? `${rest}\n` : '');
    return '';
  }
  // Someone who already wrote their own instruction keeps it.
  const siblings = own && has(path.dirname(file)) ? fs.readdirSync(path.dirname(file)).filter((f) => f !== path.basename(file) && f.endsWith('.instructions.md')).map((f) => text(path.join(path.dirname(file), f))).join('\n') : '';
  if (/get_context/.test((own ? '' : rest) + siblings)) return 'kept your own instruction';
  save(file, own ? `---\napplyTo: '**'\n---\n\n${RULES}\n` : `${rest && `${rest}\n\n`}${RULES}\n`);
  return 'instruction added';
}

/* ---------- run ---------- */
async function hub(p, body, headers = {}) {
  const r = await fetch(`${HUB}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(20e3) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const works = async (t) => !!t && (await hub('/api/auto/start', {}, auth(t))).status === 200;

async function main() {
  const wrong = only?.filter((a) => !APPS[a]);
  if (wrong?.length) throw new Error(`Unknown app: ${wrong.join(', ')}. Use ${Object.keys(APPS).join(', ')}.`);
  const found = Object.entries(APPS).filter(([id, a]) => (only ? only.includes(id) : a.found()));
  if (!found.length) { console.log('I found none of the supported apps on this computer (Claude Code, Codex, Copilot in VS Code, Antigravity, Cursor, Gemini CLI). Nothing changed.'); process.exitCode = 1; return; }
  if (undo) {
    for (const [id, a] of found) {
      try { a.hooks(); notes(id, a.notes); remove(path.join(DIR, 'hooks', `${id}.json`)); console.log(`  ok   ${a.label}: automatic saving and the instruction are out`); } catch (e) { console.log(`  !    ${a.label}: ${e.message}`); }
    }
    console.log('\nThe apps can still reach your hub. To cut one off: Apps tab → Revoke.');
    return;
  }

  console.log(`KeepContext setup for ${HUB}\nFound: ${found.map(([, a]) => a.label).join(', ')}\n`);
  const tokens = {}, problems = {}, need = [];
  for (const [id, a] of found) {
    try { const t = a.mcp.get(); if (await works(t)) tokens[id] = t; else need.push(id); } catch (e) { if (!(e instanceof Skip)) throw e; problems[id] = e.message; }
  }
  if (need.length) {
    if (!code) throw new Error('This needs a setup code. Copy the full command from your hub: Apps tab → Connect this computer. Nothing changed.');
    const r = await hub('/setup-claim', { code, apps: need, computer: os.hostname() });
    if (r.status !== 200) throw new Error(`${r.data.error || `The hub answered ${r.status}.`} Nothing changed.`);
    for (const x of r.data.apps) tokens[x.preset] = x.token;
  }

  // The script the hooks run, and a small starter: apps opened from the menu often don't know where Node is.
  const src = await fetch(`${HUB}/hook.mjs`, { signal: AbortSignal.timeout(20e3) });
  if (!src.ok) throw new Error(`Couldn't download hook.mjs (${src.status}).`);
  save(path.join(DIR, 'hook.mjs'), await src.text(), 0o600);
  save(RUNNER, `#!/bin/sh\n# KeepContext automatic checkpoints, run by the AI apps' hooks. See hook.mjs.\nd="$(dirname "$0")"\nfor n in "${process.execPath}" "$(command -v node 2>/dev/null)" "$HOME"/.nvm/versions/node/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do\n  if [ -x "$n" ]; then exec "$n" "$d/hook.mjs" "$@"; fi\ndone\necho '{}'\n`, 0o700);

  const next = [];
  for (const [id, a] of found) {
    if (problems[id]) { console.log(`  !    ${a.label}: ${problems[id]}`); continue; }
    try {
      if (need.includes(id)) a.mcp.set(tokens[id]);
      save(path.join(DIR, 'hooks', `${id}.json`), JSON.stringify({ url: HUB, token: tokens[id] }), 0o600);
      a.hooks();
      const n = notes(id, a.notes);
      console.log(`  ok   ${a.label}: ${need.includes(id) ? 'connected' : 'already connected'}, ${n}, automatic saving on`);
      next.push(`  - ${a.label}: ${a.then}.`);
    } catch (e) { process.exitCode = 1; console.log(`  !    ${a.label}: ${e.message}`); }
  }
  if (next.length) console.log(`\nLast step:\n${next.join('\n')}`);
  console.log(`\nThen just work. When one app stops, open the same folder in another and say "continue".
Check it any time, inside a project: ~/.config/keepcontext/hook.sh status
Never save a project: ~/.config/keepcontext/hook.sh off (or "on" for one the hub doesn't know)`);
}
main().catch((e) => { console.error(e.cause ? `Couldn't reach ${HUB}. Is your hub running? Nothing changed.` : e.message); process.exit(1); });
