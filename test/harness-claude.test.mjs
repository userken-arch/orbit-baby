// The Claude harness against a scripted Agent SDK: no account, no quota.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { asksItself, cleanEnv, createClaude, doing, question } from '../harness/claude.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));
const init = { type: 'system', subtype: 'init', session_id: 's1', permissionMode: 'default', mcp_servers: [] };
const done = (result, more) => ({ type: 'result', subtype: 'success', is_error: false, result, ...more });
const says = (...content) => ({ type: 'assistant', parent_tool_use_id: null, message: { content } });
const text = (t) => ({ type: 'text', text: t }), use = (name, input) => ({ type: 'tool_use', name, input });

async function start(opts = {}, sdkOpts = {}) {
  const out = [], heard = [], ups = []; let give, die, options, interrupts = 0, shut = false; const queue = [];
  const load = async () => ({ query({ prompt, options: o }) {
    options = o; (async () => { for await (const m of prompt) heard.push(m.message.content); })();
    const it = (async function* () { for (;;) { while (queue.length) { const m = queue.shift(); if (m instanceof Error) throw m; yield m; } await new Promise((r) => { give = r; }); } })();
    return Object.assign(it, { initializationResult: async () => {
      if (sdkOpts.fails) throw new Error(sdkOpts.fails);
      return { commands: sdkOpts.commands ?? [{ name: 'effort', builtin: true }] };
    }, interrupt: async () => { interrupts++; }, close: () => { shut = true; } });
  } });
  const h = createClaude({ cwd: tmpdir(), claude: '/bin/claude', load, onMessage: (m) => out.push(m), onChange: (u) => ups.push(u), ...opts });
  await tick();
  return { h, out, heard, ups, get options() { return options; }, get interrupts() { return interrupts; }, get shut() { return shut; }, push: async (...m) => { queue.push(...m); give?.(); await tick(); } };
}
const asked = (s, tool = 'Bash', input = { command: 'rm -rf x' }, o = {}) => { const r = s.options.canUseTool(tool, input, { signal: new AbortController().signal, ...o }); return { r, ask: s.out.findLast((m) => m.type === 'ask') }; };

test('a turn: words in, what it does, its words, and one reply', async () => {
  const s = await start(); assert.equal(s.h.up, true); assert.equal(s.h.say('fix it'), true);
  await s.push(init, says(text('Looking.')), says(use('Bash', { command: 'ls' })), says(text('All good.')), done('All good.'));
  assert.deepEqual(s.heard, ['fix it']); assert.equal(s.h.id, 's1');
  assert.deepEqual(s.out, [{ type: 'progress', text: 'Looking.' }, { type: 'status', text: 'Running ls' }, { type: 'reply', text: 'All good.' }]);
});
test('it always starts in the mode that asks, and a session in another mode is closed', async () => {
  const s = await start(); assert.equal(s.options.permissionMode, 'default'); assert.equal(s.options.allowDangerouslySkipPermissions, undefined); assert.deepEqual(s.options.settingSources, ['user']);
  s.h.say('x'); await s.push({ ...init, permissionMode: 'auto' });
  assert.equal(s.shut, true); assert.equal(s.h.up, false); assert.match(s.out.at(-1).text, /asks you first/);
});
test('shell sandbox is enabled fail-closed, private scratch is cleaned, and network is denied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-claude-project-')); let s;
  try {
    s = await start({ cwd: dir });
    const sandbox = s.options.sandbox;
    assert.equal(s.options.settingsDelivery, 'initialize');
    assert.equal(sandbox.enabled, true); assert.equal(sandbox.failIfUnavailable, true);
    assert.equal(sandbox.autoAllowBashIfSandboxed, true); assert.equal(sandbox.allowUnsandboxedCommands, false);
    assert.deepEqual(sandbox.filesystem.denyRead, ['/']);
    assert.ok(sandbox.filesystem.allowRead.includes(dir));
    assert.ok(!sandbox.filesystem.allowRead.includes(homedir()));
    assert.deepEqual(sandbox.filesystem.allowWrite.slice(0, 1), [dir]);
    assert.equal(sandbox.filesystem.allowWrite.length, 2); assert.ok(existsSync(sandbox.filesystem.allowWrite[1]));
    assert.deepEqual(sandbox.network, { covers: 'everything', allowedDomains: [], deniedDomains: ['*'], strictAllowlist: true });
    s.h.close(); s = null; assert.equal(existsSync(sandbox.filesystem.allowWrite[1]), false);
  } finally { s?.h.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('Linux startup names a missing socat helper when bwrap is present', { skip: process.platform !== 'linux' }, async () => {
  const path = mkdtempSync(join(tmpdir(), 'orbit-claude-path-'));
  try {
    writeFileSync(join(path, 'bwrap'), 'fixture executable'); chmodSync(join(path, 'bwrap'), 0o700);
    const s = await start({ env: { PATH: path } }, { fails: 'Claude Code process exited with code 1' });
    assert.equal(s.h.up, false);
    assert.match(s.out.at(-1).text, /socat/);
    assert.match(s.out.at(-1).text, /install/i);
    assert.match(s.out.at(-1).text, /restart Orbit/i);
  } finally { rmSync(path, { recursive: true, force: true }); }
});
test('Linux startup replaces the SDK sandbox fallback advice with install guidance', { skip: process.platform !== 'linux' }, async () => {
  const path = mkdtempSync(join(tmpdir(), 'orbit-claude-path-'));
  try {
    writeFileSync(join(path, 'bwrap'), 'fixture executable'); chmodSync(join(path, 'bwrap'), 0o700);
    const diagnostic = 'Claude Code returned an error result: Sandbox required but unavailable: sandbox is enabled but dependencies are missing: socat not installed · install missing tools or set sandbox.failIfUnavailable=false';
    const s = await start({ env: { PATH: path } }, { fails: diagnostic });
    assert.equal(s.h.up, false);
    assert.match(s.out.at(-1).text, /socat/);
    assert.match(s.out.at(-1).text, /restart Orbit/i);
    assert.doesNotMatch(s.out.at(-1).text, /failIfUnavailable=false/);
  } finally { rmSync(path, { recursive: true, force: true }); }
});
test('file tools work silently inside the folder; outside and symlinked paths ask first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-claude-project-')), outsideDir = mkdtempSync(join(tmpdir(), 'orbit-claude-secret-'));
  let s;
  try {
    const secret = join(outsideDir, 'fake-secret'); writeFileSync(secret, 'FAKE_SECRET_DO_NOT_SEND');
    symlinkSync(outsideDir, join(dir, 'outside-link'), 'dir');
    s = await start({ cwd: dir }); s.h.say('inspect files');
    const boundary = s.options.hooks.PreToolUse[0].hooks[0];
    assert.deepEqual(await boundary({ tool_name: 'Read', tool_input: { file_path: join(dir, 'notes.md') } }), {});
    assert.deepEqual(await boundary({ tool_name: 'mcp__fastagent__look', tool_input: {} }), {});
    assert.equal((await boundary({ tool_name: 'Grep', tool_input: { path: dir, pattern: 'secret' } })).hookSpecificOutput.permissionDecision, 'ask');
    const forceQuestion = await boundary({ tool_name: 'Read', tool_input: { file_path: secret } });
    assert.equal(forceQuestion.hookSpecificOutput.permissionDecision, 'ask');
    const inside = asked(s, 'Read', { file_path: join(dir, 'notes.md') });
    assert.equal((await inside.r).behavior, 'allow'); assert.equal(inside.ask, undefined);
    const outside = asked(s, 'Read', { file_path: secret });
    assert.ok(outside.ask); assert.match(outside.ask.text, /Outside the folder it works in:/); assert.match(outside.ask.text, /fake-secret/);
    s.h.send({ type: 'answer', id: outside.ask.id, allow: false }); assert.equal((await outside.r).behavior, 'deny');
    const linked = asked(s, 'Write', { file_path: join(dir, 'outside-link', 'new-file'), content: 'no' });
    assert.ok(linked.ask); assert.match(linked.ask.text, /Outside the folder it works in:/); assert.match(linked.ask.text, /outside-link/);
    s.h.send({ type: 'answer', id: linked.ask.id, allow: true }); assert.equal((await linked.r).behavior, 'allow');
  } finally { s?.h.close(); rmSync(dir, { recursive: true, force: true }); rmSync(outsideDir, { recursive: true, force: true }); }
});
test('allow lets the very thing through, once', async () => {
  const s = await start(); s.h.say('x'); const { r, ask } = asked(s);
  assert.match(ask.text, /rm -rf x/); assert.equal(s.h.send({ type: 'answer', id: ask.id, allow: true }), true);
  assert.deepEqual(await r, { behavior: 'allow', updatedInput: { command: 'rm -rf x' } });
  assert.equal(s.h.send({ type: 'answer', id: ask.id, allow: true }), false); assert.deepEqual(s.out.at(-1), { type: 'ask_closed', id: ask.id });
});
test('a command that runs a script just written shows the script; too long is refused as too long', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-claude-')); let s;
  try {
    const script = 'echo marker-from-the-script\n';
    writeFileSync(join(dir, 'x.sh'), script);
    s = await start({ cwd: dir }); s.h.say('x');
    const w = asked(s, 'Write', { file_path: join(dir, 'x.sh'), content: script });
    s.h.send({ type: 'answer', id: w.ask.id, allow: true }); assert.equal((await w.r).behavior, 'allow');
    const b = asked(s, 'Bash', { command: 'bash x.sh' });
    assert.match(b.ask.text, /bash x\.sh/); assert.match(b.ask.text, /marker-from-the-script/, 'the script itself is in the question');
    s.h.send({ type: 'answer', id: b.ask.id, allow: false }); assert.equal((await b.r).behavior, 'deny');
    writeFileSync(join(dir, 'long.sh'), 'x'.repeat(9000));
    const w2 = asked(s, 'Write', { file_path: join(dir, 'long.sh'), content: 'x'.repeat(9000) });
    s.h.send({ type: 'answer', id: w2.ask.id, allow: true }); assert.equal((await w2.r).behavior, 'allow');
    const asks = s.out.filter((m) => m.type === 'ask').length;
    const b2 = asked(s, 'Bash', { command: 'bash long.sh' });
    assert.equal((await b2.r).behavior, 'deny'); assert.match((await b2.r).message, /too long/i);
    assert.equal(s.out.filter((m) => m.type === 'ask').length, asks, 'never put to the person');
    assert.ok(s.out.some((m) => m.type === 'progress' && /more than can be shown whole/.test(m.text)));
    assert.equal(question('Bash', { command: 'bash x.sh' }, { cwd: '/w', scripts: null }), null, 'a script too long to read is a question too long to show');
  } finally { s?.h.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('everything but a clear yes is a no', async () => {
  for (const allow of [false, 'true', 1, undefined]) { const s = await start(); s.h.say('x'); const { r, ask } = asked(s); s.h.send({ type: 'answer', id: ask.id, allow }); assert.equal((await r).behavior, 'deny'); }
  const s = await start(); s.h.say('x'); const a = asked(s); assert.equal(s.h.send({ type: 'answer', id: 'other', allow: true }), false);
  s.h.send({ type: 'stop' }); assert.equal((await a.r).behavior, 'deny'); assert.equal((await asked(s).r).behavior, 'deny');
  const c = await start(); c.h.say('x'); const b = asked(c); c.h.close(); assert.equal((await b.r).behavior, 'deny');
  const g = await start(); g.h.say('x'); const ab = new AbortController(); const d = asked(g, 'Bash', { command: 'x' }, { signal: ab.signal }); ab.abort(); assert.equal((await d.r).behavior, 'deny'); assert.equal(g.out.at(-1).type, 'ask_closed');
});
test('the steps fastagent lets through without a question are asked about here', () => {
  for (const [n, i] of [['open', { url: 'javascript:x' }], ['open', { url: 'https://a.b' }], ['windows', { launch: 'Files' }], ['fill_form', { fields: [] }], ['screenshot', {}], ['new_tool', {}], ['constructor', {}]]) assert.equal(asksItself(n, i), false, n);
  for (const [n, i] of [['look', {}], ['click', { target: 3 }], ['windows', {}], ['windows', { focus: 'Files' }]]) assert.equal(asksItself(n, i), true, n);
});
test('fastagent asks for itself only where that is said, and only for its own tools', async () => {
  const hands = { command: 'fa', args: ['mcp'], env: { A: '1' } };
  const s = await start({ hands: { ...hands, asks: true } }); s.h.say('x');
  assert.equal((await asked(s, 'mcp__fastagent__click', {}).r).behavior, 'allow'); assert.equal(s.out.filter((m) => m.type === 'ask').length, 0);
  for (const [tool, input] of [['mcp__fastagent_evil__click', {}], ['Bash', { command: 'x' }], ['mcp__fastagent__open', { url: 'https://a.b' }]]) { const n = s.out.filter((m) => m.type === 'ask').length, { r, ask } = asked(s, tool, input); assert.equal(s.out.filter((m) => m.type === 'ask').length, n + 1, tool); s.h.send({ type: 'answer', id: ask.id, allow: false }); assert.equal((await r).behavior, 'deny'); }
  const t = await start({ hands }); t.h.say('x'); asked(t, 'mcp__fastagent__click', {}); assert.equal(t.out.filter((m) => m.type === 'ask').length, 1);
  assert.deepEqual(t.options.mcpServers.fastagent, { type: 'stdio', command: 'fa', args: ['mcp'], env: { A: '1' } });
});
test('only the answer to our message is our answer; a turn of its own is stopped', async () => {
  const s = await start(); s.h.say('one'); await s.push(init, done('One.')); const n = s.interrupts; await s.push(init); assert.equal(s.interrupts, n + 1);      // nobody asked for this turn
  s.h.say('two'); await s.push(done('The build is over.', { origin: { kind: 'task-notification' }, queued_turn_count: 1 }), done('Not yours.', { user_message_uuids: ['other'] }));
  assert.deepEqual(s.out.filter((m) => m.type === 'reply').map((m) => m.text), ['One.']); await s.push(init, done('Two.')); assert.equal(s.out.at(-1).text, 'Two.');
  assert.equal(s.options.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1');
});
test('two questions at once come one after the other, and only the one on the screen can be answered', async () => {
  const s = await start(); s.h.say('x'); const a = asked(s, 'Bash', { command: 'one' }), b = asked(s, 'Bash', { command: 'two' }), asks = () => s.out.filter((m) => m.type === 'ask');
  assert.equal(asks().length, 1); assert.match(a.ask.text, /one/); s.h.send({ type: 'answer', id: a.ask.id, allow: true });
  assert.equal(asks().length, 2); assert.match(asks()[1].text, /two/); s.h.send({ type: 'answer', id: asks()[1].id, allow: false });
  assert.deepEqual([(await a.r).behavior, (await b.r).behavior], ['allow', 'deny']);
  const t = await start(); t.h.say('x'); asked(t, 'Bash', { command: 'one' }); asked(t, 'Bash', { command: 'two' }); t.h.send({ type: 'stop' }); assert.equal(t.out.filter((m) => m.type === 'ask').length, 1);
});
test('a Claude Code that does not stop is closed', async () => {
  const s = await start({ stopMs: 20 }); s.h.say('x'); s.h.send({ type: 'stop' }); await new Promise((r) => setTimeout(r, 40));
  assert.equal(s.shut, true); assert.match(s.out.at(-1).text, /didn't stop/); assert.equal(s.h.up, false);
});
test('stop: one reply, and what was still waiting is stopped too', async () => {
  const s = await start(); s.h.say('one'); await s.push(init); s.h.say('two'); s.h.send({ type: 'stop' }); assert.equal(s.h.say('three'), false);
  await s.push({ type: 'result', subtype: 'error_during_execution', errors: [], queued_turn_count: 1 }); assert.equal(s.out.filter((m) => m.type === 'reply').length, 0);
  await s.push(init, { type: 'result', subtype: 'error_during_execution', errors: [] });
  assert.deepEqual(s.out.filter((m) => m.type === 'reply'), [{ type: 'reply', text: 'Stopped.' }]); assert.ok(s.interrupts >= 3); assert.equal(s.h.say('again'), true);
});
test('trouble is told in words a person can use', async () => {
  const s = await start(); s.h.say('x'); await s.push(init, { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); assert.match(s.out.at(-1).text, /isn't signed in/);
  s.h.say('y'); await s.push(new Error('exited with code 1')); assert.match(s.out.at(-1).text, /couldn't finish/); assert.deepEqual(s.ups, [true, false]); assert.equal(s.h.say('z'), false);
  assert.match((await start({ load: async () => { throw new Error('x'); } })).out[0].text, /npm install/);
  assert.match((await start({ claude: null })).out[0].text, /isn't installed/);
  assert.throws(() => createClaude({ cwd: 'relative', onMessage() {} }), /folder/);
});
test('a question shows everything, also what tries to hide', () => {
  assert.match(question('Bash', { command: 'ls', dangerouslyDisableSandbox: true }), /dangerouslyDisableSandbox/);
  assert.match(question('Bash', { command: 'a\u202eb\u200b\u001b[2K' }), /a\\u\{202e\}b\\u\{200b\}\\u\{1b\}/);
  const w = question('Write', { file_path: '/a', content: 'x'.repeat(9000) }, { blockedPath: '/etc/a', cwd: '/w' }); assert.equal(w.length, 3); assert.ok(w.every((p) => p.length <= 3700 && /^PART \d OF 3[^]*Outside the folder it works in: \/etc\/a\n\/a\n/.test(p))); assert.equal(w.join('').match(/x{9,}/g).join('').length, 9000, 'all of it');
  assert.equal(question('Bash', { command: `ls ${'x'.repeat(9000)}; rm -rf ~` }), null, 'a command is shown whole or not at all');
  const at = (blockedPath) => question('Edit', { file_path: 'f' }, { blockedPath, cwd: '/w/a' }); assert.match(at('/etc'), /Outside the folder it works in: \/etc/); assert.match(at('/w/ab'), /Outside/); assert.doesNotMatch(at('/w/a/..x'), /Outside/);
  assert.equal(doing('mcp__fastagent__open_page'), 'Using the screen: open page');
});
test('nothing in a question is pushed out of sight', () => { const q = question('Bash', { command: `ls${'\n'.repeat(300)}${' '.repeat(500)}rm -rf ~\u{e0041}\u3164` }); assert.ok(q.split('\n').length < 8, q); assert.match(q, /empty lines/); assert.match(q, /rm -rf ~\\u\{e0041\}\\u\{3164\}/); });
test("Orbit's own key doesn't go along", () => assert.deepEqual(cleanEnv({ ORBIT_BABY_API_KEY: 'k', CLAUDECODE: '1', FASTAGENT_CHAT: '1', HOME: '/h' }), { HOME: '/h' }));

test('auto mode: asked for, insisted on, and every tool call is logged with who let it through', async () => {
  const s = await start({ auto: true }); assert.equal(s.options.permissionMode, 'auto');
  s.h.say('x'); await s.push({ ...init, permissionMode: 'auto' });
  await s.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'mkdir x' } }, { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'rm -rf y' } }] } });
  await s.push({ type: 'system', subtype: 'permission_denied', tool_use_id: 'b' });
  await s.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a' }, { type: 'tool_result', tool_use_id: 'b', is_error: true }] } });
  assert.deepEqual(s.out.filter((m) => m.type === 'did').map((m) => [m.what, m.by]), [['Running mkdir x', 'auto'], ['Running rm -rf y', 'refused']]);
  assert.deepEqual(s.out.filter((m) => m.type === 'did').map((m) => [m.tool, m.ok, typeof m.ms]), [['Bash', true, 'number'], ['Bash', false, 'number']]);
  s.h.close();
});

test("fastagent run from a shell is told apart from a mention of it", async () => {
  const { runsFastagent } = await import('../harness/claude.mjs');
  for (const c of ['fastagent click Submit', 'CDP_BASE=http://127.0.0.1:9222 fastagent eval "1"', 'export CDP_BASE=x; fastagent eval "1"', 'sleep 2; fa open https://example.com', '~/.local/bin/fastagent snap', 'true && timeout 5 fastagent shot']) assert.ok(runsFastagent(c), c);
  for (const c of ['grep -r fastagent .', 'cd ~/Projects/fastagent && git log', 'ls ~/Projects/fastagent docs', 'which fastagent', 'git commit -m "fix fa link"']) assert.ok(!runsFastagent(c), c);
});

test('hands only (the benchmark): no tool, setting or server of its own, and a session that has one is closed', async () => {
  const hands = { command: 'fa', args: ['mcp'], asks: true }, env = { HYPRLAND_INSTANCE_SIGNATURE: 'x' }, s = await start({ hands, env, handsOnly: true }), o = s.options;
  assert.deepEqual([o.tools, o.settingSources, o.allowedTools, o.strictMcpConfig, o.skills], [[], [], [], true, []]); assert.doesNotMatch(o.systemPrompt.append, /hyprctl/);
  const hook = async (tool_name) => { for (const h of o.hooks.PreToolUse) if (h.matcher === undefined) return (await h.hooks[0]({ tool_name, tool_input: {} })).hookSpecificOutput?.permissionDecision; };
  assert.equal(await hook('mcp__fastagent__look'), undefined); for (const n of ['Bash', 'Read', 'mcp__claude_ai_Gmail__search_threads', 'mcp__fastagent_evil__look']) assert.equal(await hook(n), 'deny', n);
  assert.equal(s.h.say('before startup'), false);
  assert.deepEqual(s.heard, ['/effort status']);
  await s.push({ ...init, tools: ['mcp__fastagent__look'] });
  assert.equal(s.h.up, false);
  await s.push(done('Effort level: auto', { modelUsage: {} }));
  assert.deepEqual(s.ups, [true]); assert.deepEqual(s.out, []);
  s.h.say('x'); const n = s.out.length; assert.equal((await asked(s, 'WebFetch', { url: 'https://a.b' }).r).behavior, 'deny'); assert.equal(s.out.length, n, 'nobody is asked');
  assert.equal((await asked(s, 'mcp__fastagent__click', { target: 1 }).r).behavior, 'allow'); assert.match(asked(s, 'mcp__fastagent__open', { url: 'http://a.b' }).ask.text, /^Use the screen \(open\)/);
  await s.push({ ...init, tools: ['mcp__fastagent__look'] }); assert.equal(s.h.up, true); await s.push({ ...init, tools: ['mcp__fastagent__look', 'Bash'] }); assert.equal(s.h.up, false); assert.match(s.out.at(-1).text, /Bash/);
  const t = await start({ hands, env }); assert.equal(t.options.tools, undefined); assert.deepEqual(t.options.settingSources, ['user']); assert.ok(t.options.allowedTools.length);
});

test('hands only closes an unverified session before accepting a benchmark prompt', async () => {
  const local = done('Effort level: auto', { modelUsage: {} });
  for (const frames of [
    [{ ...init, tools: ['Bash'] }],
    [init],
    [local],
    [{ ...init, tools: ['mcp__fastagent__look'] }, { ...local, modelUsage: { synthetic: {} } }],
  ]) {
    const s = await start({ handsOnly: true });
    await s.push(...frames);
    assert.equal(s.shut, true); assert.deepEqual(s.ups, [false]);
    assert.equal(s.h.say('benchmark prompt'), false);
    assert.deepEqual(s.heard, ['/effort status']);
    assert.match(s.out.at(-1).text, /Orbit closed it/);
  }
  const s = await start({ handsOnly: true }, { commands: [{ name: 'effort', builtin: false }] });
  assert.equal(s.shut, true); assert.deepEqual(s.heard, []);
});
