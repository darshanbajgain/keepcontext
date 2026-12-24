// Automatic checkpoints and the one-command setup, end to end: the real setup.sh in a made-up home folder with fake
// apps, then the exact hook commands it wrote, fed with each app's documented events.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clean } from '../scripts/hook.mjs';

const MOCK_PORT = 19921, PORT = 18811, BASE = `http://localhost:${PORT}`;
const TOKEN = randomBytes(24).toString('hex'), PW = randomBytes(12).toString('hex');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-auto-'));
const HOME = path.join(tmp, 'home dir'); // the space is on purpose
const root = path.resolve(import.meta.dirname, '..');
const procs = [];
const inHome = (...p) => path.join(HOME, ...p);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = () => ({ HOME, PATH: `${inHome('bin')}:/usr/bin:/bin`, KEEPCONTEXT_EVERY_MS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' });

let cookie;
const call = async (p, { body, method = body ? 'POST' : 'GET', headers = { Authorization: `Bearer ${TOKEN}` } } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const t = await r.text(); let data = t; try { data = JSON.parse(t); } catch { /* text */ }
  return { status: r.status, data };
};
const web = (p, o = {}) => call(p, { ...o, headers: { Cookie: cookie } });
const tasks = async (repo = 'notes-app', status = 'active') => (await call(`/api/tasks?status=${status}&repo=${repo}`)).data;
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { const v = await fn(); if (v) return v; await sleep(50); } assert.fail(`timeout: ${what}`); };

before(async () => {
  fs.mkdirSync(inHome('bin'), { recursive: true });
  fs.symlinkSync(process.execPath, inHome('bin/node')); // only this Node: its folder may hold real AI apps
  const start = (f, e) => { const p = spawn(process.execPath, ['--no-warnings', f], { cwd: root, env: { ...process.env, ...e }, stdio: ['ignore', 'ignore', 'inherit'] }); procs.push(p); };
  start('test/mock-github.mjs', { MOCK_PORT: String(MOCK_PORT) });
  start('src/server.js', { HUB_TOKEN: TOKEN, ADMIN_PASSWORD: PW, DATA_DIR: path.join(tmp, 'data'), PORT: String(PORT), PUBLIC_URL: '', AUTO_SYNC_MINUTES: '0', AUTO_SYNC_HOURS: '0', GOOGLE_DOC_ID: '',
    GITHUB_TOKEN: 'ghtest', GITHUB_OWNER: 'alexdev', GITHUB_API_URL: `http://localhost:${MOCK_PORT}` });
  await until(() => fetch(`${BASE}/healthz`).then((r) => r.ok, () => false), 'hub');
  await until(() => fetch(`http://localhost:${MOCK_PORT}/user/repos`).then(() => true, () => false), 'fake GitHub');
  cookie = (await fetch(`${BASE}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PW }) })).headers.get('set-cookie').split(';')[0];
  await call('/api/sync', { method: 'POST' });
});
after(() => { for (const p of procs) p.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

const setup = (...args) => spawnSync('bash', ['-s', '--', ...args], { env: env(), encoding: 'utf8', input: execFileSync('curl', ['-fsS', `${BASE}/setup.sh`], { encoding: 'utf8' }) });
const newCode = async () => (await web('/api/setup-code', { body: { canPrivate: true } })).data.code;
const repoDir = (name, remote) => {
  const d = path.join(tmp, name);
  const g = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { env: env() });
  fs.mkdirSync(d, { recursive: true }); g('init', '-q', '-b', 'main'); if (remote) g('remote', 'add', 'origin', remote);
  put(path.join(d, 'a.txt'), 'one'); g('add', '.'); g('commit', '-qm', 'first');
  return d;
};
/** Run the command an app has in its own hook settings, as the app would. */
function fire(command, cwd, event) {
  const r = spawnSync('sh', ['-c', command], { cwd, env: { ...env(), PATH: '/usr/bin:/bin' }, encoding: 'utf8', input: JSON.stringify(event) });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const last = (app) => { try { return readJson(inHome('.config/keepcontext/last', `${app}.json`)); } catch { return null; } };
const claudeHook = (ev) => readJson(inHome('.claude/settings.json')).hooks[ev].at(-1).hooks[0].command;
const codexHook = (ev) => readJson(inHome('.codex/hooks.json')).hooks[ev][0].hooks[0].command;

test('setup: one command connects every app found, keeps what was there, never shows a token', async () => {
  // Fake apps with settings of their own.
  put(inHome('bin/claude'), `#!/bin/sh\necho "$@" >> "$HOME/claude-calls"\nif [ "$2" = add ]; then printf '{"mcpServers":{"%s":{"url":"%s","headers":{"a":"%s"}}}}' "$7" "$8" "\${10}" > "$HOME/.claude.json"; fi\n`);
  fs.chmodSync(inHome('bin/claude'), 0o755);
  put(inHome('.claude/settings.json'), JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own' }] }] } }));
  put(inHome('.claude/CLAUDE.md'), '# Mine\nBe brief.\n');
  put(inHome('.codex/config.toml'), 'model = "m"\n\n[mcp_servers.keepcontext]\nurl = "http://old/mcp"\nargs = ["a", "b"]\n\n[mcp_servers.other]\ncommand = "x"\n');
  put(inHome('.codex/AGENTS.md'), 'Always call get_context from my hub.\n');
  fs.mkdirSync(inHome('.gemini/antigravity'), { recursive: true });
  put(inHome('.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { other: { serverUrl: 'https://x' } } }));
  fs.mkdirSync(inHome('.config/Code/User'), { recursive: true });
  put(inHome('.cursor/mcp.json'), '{ // a comment\n}');

  assert.match(setup().stderr, /needs a setup code/);
  assert.match(setup('0'.repeat(32)).stderr, /wrong, already used or older/);
  assert.ok(!fs.existsSync(inHome('.config/keepcontext/hook.mjs')), 'nothing changed without a valid code');

  const code = await newCode();
  const r = setup(code);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const a of ['Claude Code', 'Codex', 'Copilot (VS Code)', 'Antigravity']) assert.ok(r.stdout.includes(`ok   ${a}: connected`), r.stdout);
  assert.match(r.stdout, /Cursor: ~\/\.cursor\/mcp\.json has comments/);
  assert.ok(!/chub_/.test(r.stdout + r.stderr), 'no token on screen');
  assert.equal(fs.readFileSync(inHome('.cursor/mcp.json'), 'utf8'), '{ // a comment\n}');

  const s = readJson(inHome('.claude/settings.json'));
  assert.equal(s.model, 'x');
  assert.equal(s.hooks.Stop[0].hooks[0].command, 'my-own');
  assert.ok(s.hooks.StopFailure);
  assert.match(fs.readFileSync(inHome('.claude/CLAUDE.md'), 'utf8'), /^# Mine\nBe brief\.\n\n<!-- keepcontext:start -->/);
  assert.equal(fs.readFileSync(inHome('.codex/AGENTS.md'), 'utf8'), 'Always call get_context from my hub.\n', 'own instruction kept');
  const toml = fs.readFileSync(inHome('.codex/config.toml'), 'utf8');
  assert.ok(toml.startsWith('model = "m"\n') && toml.includes(`url = "${BASE}/mcp"`) && !toml.includes('http://old') && !toml.includes('args =') && toml.includes('[mcp_servers.other]\ncommand = "x"'), toml.replace(/chub_\w+/, '…'));
  assert.equal(fs.statSync(inHome('.codex/config.toml')).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(readJson(inHome('.gemini/config/mcp_config.json')).mcpServers), ['other', 'keepcontext']);
  assert.ok(fs.existsSync(inHome('.claude/settings.json.before-keepcontext')));

  // The code works once; running it again keeps the connections and adds nothing twice.
  assert.equal((await call('/setup-claim', { body: { code, apps: ['codex'] }, headers: {} })).status, 401);
  const before = fs.readFileSync(inHome('.claude/settings.json'), 'utf8') + fs.readFileSync(inHome('.claude/CLAUDE.md'), 'utf8');
  const again = setup();
  assert.ok(again.stdout.includes('Claude Code: already connected') && again.stdout.includes('Codex: already connected'), again.stdout + again.stderr);
  assert.equal(fs.readFileSync(inHome('.claude/settings.json'), 'utf8') + fs.readFileSync(inHome('.claude/CLAUDE.md'), 'utf8'), before);
  assert.equal((await call('/api/apps')).data.apps.length, 4);

  // Only the signed-in owner can make a code, and never for web apps.
  assert.equal((await call('/api/setup-code', { body: {} })).status, 403);
  assert.equal((await call('/setup-claim', { body: { code: await newCode(), apps: ['chatgpt'] }, headers: {} })).status, 400);
});

test('handoff: Claude Code stops at its limit without a checkpoint, Codex sees it and continues', async () => {
  const dir = repoDir('notes-app', 'git@github.com:alexdev/notes-app.git');
  const cl = (ev, x = {}) => fire(claudeHook(ev), dir, { session_id: 's1', cwd: dir, hook_event_name: ev, ...x });
  assert.match(cl('SessionStart', { source: 'startup' }).hookSpecificOutput.additionalContext, /saved automatically/);

  // A question that changes nothing leaves no trace.
  cl('UserPromptSubmit', { prompt: 'What does this project do?' });
  await until(() => fs.readdirSync(inHome('.config/keepcontext/sessions')).some((f) => /What does/.test(fs.readFileSync(inHome('.config/keepcontext/sessions', f), 'utf8'))), 'prompt noted');
  cl('Stop', { last_assistant_message: 'It keeps notes.' });
  await sleep(500);
  assert.equal((await tasks()).length, 0);

  // Work, then an answer.
  cl('UserPromptSubmit', { prompt: 'Add a search box. password: hunter2222' });
  await sleep(400);
  fs.writeFileSync(path.join(dir, 'search.js'), 'x');
  cl('Stop', { last_assistant_message: 'Added search.js.\n```js\nconst secretCode = 1;\n```\nNext I would style it.' });
  const [t] = await until(async () => { const l = await tasks(); return l.length && l; }, 'first automatic task');
  assert.match(t.title, /^Add a search box\./);
  assert.equal(t.auto, true);
  assert.equal(t.branch, 'main');
  assert.deepEqual(t.last.files, ['search.js']);
  assert.match(t.last.summary, /Next I would style it/);
  assert.ok(!/secretCode|hunter2222/.test(JSON.stringify(t)), 'no code, no password');

  // The next turn hits the limit mid-way.
  cl('UserPromptSubmit', { prompt: 'Now style it' });
  await sleep(400);
  fs.writeFileSync(path.join(dir, 'style.css'), 'x');
  cl('PostToolUse', { tool_name: 'Write' });
  await until(async () => /Now style it.*Still working/.test((await tasks())[0].last.summary), 'saved during the turn');
  cl('StopFailure', { error: 'rate_limit', error_details: '429 Too Many Requests', last_assistant_message: 'API Error: Rate limit reached' });
  const lim = await until(async () => { const x = (await tasks())[0]; return x.last.reason === 'limit-warning' && x; }, 'limit saved');
  assert.match(lim.last.summary, /usage limit.*Now style it/s);
  assert.deepEqual(lim.last.done, ['Add a search box. password: [secret]']);
  assert.equal(lim.checkpointCount, 2, 'start plus one automatic note, updated in place');

  // Codex opens the same folder: it's told about it, and takes over when it changes something.
  const cx = (ev, x = {}) => fire(codexHook(ev), dir, { session_id: 'c1', cwd: dir, hook_event_name: ev, ...x });
  const ctx = cx('SessionStart').hookSpecificOutput.additionalContext;
  assert.match(ctx, new RegExp(`task ${t.id} .*Claude Code.*stopped at its usage limit`));
  cx('UserPromptSubmit', { prompt: 'continue' });
  await sleep(400);
  fs.writeFileSync(path.join(dir, 'style.css'), 'more');
  cx('Stop', { last_assistant_message: 'Styled the search box.' });
  const over = await until(async () => { const x = (await tasks())[0]; return x.owner.preset === 'codex' && x.last.reason === 'auto' && x; }, 'Codex took over');
  assert.equal(over.id, t.id);
  assert.equal(over.chain.length, 2);
});

test('an AI\'s own checkpoint is never replaced or hidden by an automatic one', async () => {
  const tok = readJson(inHome('.config/keepcontext/hooks/codex.json')).token;
  const headers = { Authorization: `Bearer ${tok}`, Accept: 'application/json, text/event-stream' };
  const mcp = async (name, args) => (await call('/mcp', { headers, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).data.result.content[0].text;
  const id = (await tasks())[0].id;
  await mcp('checkpoint_task', { task_id: id, summary: 'Search works, dark mode missing', next: ['Dark mode colours'] });
  const save = (b) => call('/api/auto/save', { headers, body: { session: 'c1', event: 'stop', repo: 'notes-app', remote: 'alexdev/notes-app', branch: 'main', t: Date.now(), changed: true, files: ['x.js'], ...b } });
  assert.equal((await save({ prompt: 'go on', reply: 'Did a bit.' })).data.saved, true);
  const brief = await mcp('resume_task', { task_id: id });
  assert.match(brief, /Pick up here.*\nSearch works, dark mode missing[\s\S]*Dark mode colours[\s\S]*After that \(saved automatically[\s\S]*Did a bit/);
  assert.match(brief, /uncommitted changes from the previous app/);

  // A late "still working" can't undo the end of the turn, and finishing a task doesn't start a new one.
  assert.equal((await save({ event: 'working', t: Date.now() - 60e3 })).data.reason, 'late');
  await mcp('finish_task', { task_id: id, summary: 'Done' });
  assert.equal((await save({ turnMs: 60e3 })).data.reason, 'just-finished');
  assert.equal((await tasks()).length, 0);

  // A task the AI starts itself takes over from the automatic one.
  await sleep(20);
  const auto = (await save({ session: 'c2', turnMs: 0, prompt: 'Big job' })).data;
  if (auto.saved) assert.fail('still within the just-finished window');
});

test('repos the hub doesn\'t know are skipped until switched on; off always wins', async () => {
  const work = repoDir('notes-app-work', 'https://github.com/some-company/notes-app.git');
  const cl = (ev, x = {}) => fire(claudeHook(ev), work, { session_id: 'w1', cwd: work, hook_event_name: ev, ...x });
  assert.ok(!/saved automatically/.test(cl('SessionStart').hookSpecificOutput.additionalContext));
  fs.writeFileSync(path.join(work, 'secret-plan.md'), 'x');
  const n = (await tasks('notes-app', 'all')).length;
  cl('Stop', { last_assistant_message: 'done' });
  await until(() => last('claude-code')?.reason === 'unknown-repo', 'refused');
  assert.equal((await tasks('notes-app', 'all')).length, n);

  const sw = (c) => execFileSync(inHome('.config/keepcontext/hook.sh'), [c], { cwd: work, env: env(), encoding: 'utf8' });
  assert.match(sw('off'), /off/);
  const at = last('claude-code').at;
  assert.deepEqual(cl('SessionStart'), {});
  cl('Stop'); await sleep(400);
  assert.equal(last('claude-code').at, at, 'off: the hub is not even asked');
  assert.match(sw('status'), /never saved/);
});

test('Copilot, Antigravity, Cursor and Gemini CLI events are understood', async () => {
  const dir = repoDir('weather-cli', 'https://github.com/alexdev/weather-cli.git');
  put(inHome('.cursor/mcp.json'), '{}'); put(inHome('bin/gemini'), '#!/bin/sh\n'); fs.chmodSync(inHome('bin/gemini'), 0o755);
  const r = setup(await newCode());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cop = (ev) => readJson(inHome('.copilot/hooks/keepcontext.json')).hooks[ev][0].command;
  const agy = (ev) => { const h = readJson(inHome('.gemini/config/hooks.json')).keepcontext[ev][0]; return (h.hooks?.[0] || h).command; };
  const cur = (ev) => readJson(inHome('.cursor/hooks.json')).hooks[ev][0].command;
  const gem = (ev) => readJson(inHome('.gemini/settings.json')).hooks[ev][0].hooks[0].command;
  assert.equal(readJson(inHome('.gemini/settings.json')).hooks.AfterAgent[0].hooks[0].timeout, 10000, 'milliseconds');
  const tr = path.join(tmp, 't.jsonl');
  put(tr, `${JSON.stringify({ type: 'user.message', data: { content: 'q' } })}\n${JSON.stringify({ type: 'assistant.message', data: { content: 'Copilot did it' } })}\n`);
  const step = async (app, match, prompt, stop) => {
    prompt?.(); await sleep(350);
    fs.appendFileSync(path.join(dir, 'a.txt'), app); stop();
    await until(async () => { const t = (await tasks('weather-cli'))[0]; return t?.last.app.preset === app && match.test(t.last.summary); }, app);
  };
  assert.match(fire(cop('sessionStart'), dir, { sessionId: 'p', cwd: dir }).additionalContext, /KeepContext/);
  await step('copilot', /Fix wind[\s\S]*Copilot did it/, () => fire(cop('userPromptSubmitted'), dir, { sessionId: 'p', cwd: dir, prompt: 'Fix wind' }),
    () => fire(cop('agentStop'), dir, { sessionId: 'p', cwd: dir, transcriptPath: tr, stopReason: 'end_turn' }));
  const A = { conversationId: 'g', workspacePaths: [dir], cwd: '/' };
  assert.match(fire(agy('SessionStart'), '/', A).injectSteps[0].systemMessage.systemMessage, /Unfinished work in weather-cli/);
  await step('antigravity', /usage limit[\s\S]*Rain too/, null, () => assert.deepEqual(fire(agy('Stop'), '/', { ...A, lastUserInput: 'Rain too', error: 'quota exceeded' }), { decision: 'stop' }));
  const C = { conversation_id: 'u', workspace_roots: [dir], cursor_version: '3' };
  assert.match(fire(cur('sessionStart'), '/', C).additional_context, /KeepContext/);
  await step('cursor', /Snow[\s\S]*Snow done/, () => { fire(cur('beforeSubmitPrompt'), '/', { ...C, prompt: 'Snow' }); },
    () => { fire(cur('afterAgentResponse'), '/', { ...C, text: 'Snow done' }); spawnSync('sleep', ['0.4']); fire(cur('stop'), '/', { ...C, status: 'completed' }); });
  await step('gemini-cli', /Hail[\s\S]*Hail done/, () => fire(gem('BeforeAgent'), dir, { session_id: 'm', cwd: dir, hook_event_name: 'BeforeAgent', prompt: 'Hail' }),
    () => fire(gem('AfterAgent'), dir, { session_id: 'm', cwd: dir, hook_event_name: 'AfterAgent', prompt: 'Hail', prompt_response: 'Hail done' }));
  assert.equal((await tasks('weather-cli')).length, 1, 'one task handed along');
  // Cursor also runs Claude Code's hooks: that must not count as Claude.
  assert.deepEqual(fire(claudeHook('Stop'), dir, { ...C, hook_event_name: 'Stop', session_id: 'u' }), {});
});

test('text is cleaned before it leaves the computer', () => {
  const hex = randomBytes(32).toString('hex'), b64 = `a1${randomBytes(40).toString('base64url')}`;
  for (const s of [`chub_${hex}`, `ghp_${hex.slice(0, 36)}`, `key sk-${hex}`, `API_KEY=${hex.slice(0, 12)}`, `my password is ${hex.slice(0, 9)}`, `{"token": "${hex.slice(0, 20)}"}`,
    `postgres://me:${hex.slice(0, 10)}@db/x`, `https://h/mcp/k/${hex}`, `Authorization: Bearer ${hex.slice(0, 20)}`, `eyJhbGciOiJI.${hex}.x`, `-----BEGIN KEY-----\n${hex}\n-----END KEY-----`, b64, `\`\`\`\n${hex}\n\`\`\``, `\`\`\`\n${hex}`,
    `run it with -- ${hex.slice(0, 32)}`, hex.slice(0, 48), hex, `x <pasted_content id="a1">\n${hex.slice(0, 12)}\n</pasted_content> y`, `<pasted_content id="a1">${hex.slice(0, 12)} cut off`]) {
    const out = clean(s, 5000);
    assert.ok(!out.includes(hex.slice(0, 9)) && !out.includes(b64.slice(5, 20)), `${s.slice(0, 14)}… → cleaned`);
  }
  const t0 = performance.now();
  for (const x of ['a1-', 'aB1', '<pasted_content ', 'a/', 'a1 ', 'token ']) clean(x.repeat(50000), 2000);
  assert.ok(performance.now() - t0 < 3000, 'fast on huge input');
  assert.ok(!clean(`${'```x``` '.repeat(1499)}\n${hex}`, 90000).includes(hex.slice(0, 6)), 'a code at the cut is dropped, not halved');
  const mixed = 'aB3dE6gH9jK2mN5pQ8sT1vW4xY7z';
  assert.equal(clean(`use ${mixed} here`, 500), 'use [secret] here');
  assert.equal(clean('see <pasted_content id="a">log</pasted_content id="a"> and fix it', 500), 'see [pasted text] and fix it');
  for (const s of ['SearchBoxWithSuggestionsAndFilters2', 'wip/16-keep-the-long-branch-name-as-it-is-2026-12-24', '01a2a88f-b562-7e42-b4ec-7ea372fc14fb']) assert.equal(clean(s, 500), s);
  const plain = 'Fixed src/components/forms/inputs/SearchBoxWithSuggestions2.tsx in commit 960824ba3bddb4222656002bd86fec558db7c87c';
  assert.equal(clean(plain, 500), plain);
});

test('an old hook that sends a paste or a bare code: the hub cleans it, and the task gets a readable name', async () => {
  const code = randomBytes(16).toString('hex');
  const save = async (session, prompt, repo) => (await call('/api/auto/save', { headers: { Authorization: `Bearer ${readJson(inHome('.config/keepcontext/hooks/claude-code.json')).token}` },
    body: { session, event: 'stop', repo, allow: true, branch: 'main', changed: true, prompt, reply: `Done with ${code}` } })).data;
  await save('p1', `it finished, \n<pasted_content id="1">\n$ curl x | bash -s -- ${code}\n</pasted_content>`, 'paste-a');
  await save('p2', '<pasted_content id="1">only a log</pasted_content>', 'paste-b');
  const [a] = await tasks('paste-a'), [b] = await tasks('paste-b');
  assert.equal(a.title, 'it finished');
  assert.equal(b.title, 'Work in paste-b');
  assert.ok(!JSON.stringify([a, b]).includes(code));
  assert.match(a.last.summary, /pasted text[\s\S]*Done with \[secret\]/);
});

test('hooks never get in the way: hub down, bad input, and --undo takes everything out', async () => {
  const f = inHome('.config/keepcontext/hooks/codex.json'), good = fs.readFileSync(f);
  put(f, JSON.stringify({ url: 'http://localhost:9', token: 'x' }));
  assert.deepEqual(fire(codexHook('SessionStart'), tmp, { session_id: 'z', cwd: tmp, hook_event_name: 'SessionStart' }), {});
  assert.equal(last('codex').ok, false);
  fs.writeFileSync(f, good);
  const r = spawnSync('sh', ['-c', codexHook('Stop')], { env: env(), input: 'not json', encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [0, '{}']);

  const u = setup('--undo');
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(readJson(inHome('.claude/settings.json')), { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own' }] }] } });
  assert.equal(fs.readFileSync(inHome('.claude/CLAUDE.md'), 'utf8'), '# Mine\nBe brief.\n');
  assert.ok(!fs.existsSync(inHome('.copilot/hooks/keepcontext.json')));
});
