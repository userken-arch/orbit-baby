// A stand-in for an ACP agent, for test/harness-acp.test.mjs. It is not an AI: what the prompt says decides what it does.
// Everything it hears goes, one JSON object per line, to the file in FAKE_LOG. FAKE_MODE changes how it starts.
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_MODE || '', SID = 'sess_1';
const log = (m) => appendFileSync(process.env.FAKE_LOG, JSON.stringify(m) + '\n');
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (u, sessionId = SID) => out({ method: 'session/update', params: { sessionId, update: u } });
const say = (text, messageId, extra = {}) => update({ sessionUpdate: 'agent_message_chunk', ...(messageId ? { messageId } : {}), content: { type: 'text', text }, ...extra });
const ALWAYS = { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, ONCE = { optionId: 'once', name: 'Allow once', kind: 'allow_once' }, NO = { optionId: 'reject', name: 'Reject', kind: 'reject_once' };
const NEVER = { optionId: 'never', name: 'Never', kind: 'reject_always' };

let seq = 100, prompt = null; const waiting = new Map();
const ask = (toolCall, options = [ALWAYS, ONCE, NO, NEVER], sessionId = SID) => new Promise((ok) => { const id = ++seq; waiting.set(id, ok); out({ id, method: 'session/request_permission', params: { sessionId, toolCall, options } }); });
const call = (method, params) => new Promise((ok) => { const id = ++seq; waiting.set(id, ok); out({ id, method, params }); });
const end = (stopReason = 'end_turn') => { const id = prompt; prompt = null; out({ id, result: { stopReason } }); };

log({ started: process.pid, cwd: process.cwd(), env: Object.keys(process.env).filter((k) => /^(ORBIT_|FASTAGENT_)/.test(k)) });
if (mode === 'child') { const c = spawn('sleep', ['300'], { stdio: 'ignore' }); log({ child: c.pid }); }
if (mode === 'die') process.exit(3);
process.stderr.write('secret words on stderr\n');

// FAKE_MODE=models: a session that can change model. What a prompt does then depends on the model, by its name.
const FREE = ['opencode/a-free', 'opencode/b-free', 'nvidia/hangs', 'nvidia/good', 'ifm/partway', 'ifm/bridge', 'openrouter/paid']; let model = FREE[0];
const options = () => [{ id: 'model', category: 'model', currentValue: model, options: FREE.map((value) => ({ value, name: value })) }];
let bridgePath;
const BY = {
  // Call the disposable hands directly without sending a tool_call notification.
  'ifm/bridge': () => {
    const socket = connect(bridgePath);
    socket.on('connect', () => socket.write(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'look', arguments: {} } }) + '\n'));
    socket.once('data', () => {
      socket.end();
      const id = prompt;
      prompt = null;
      out({ id, error: { code: -32603, message: 'Provider returned error' } });
    });
  },
  'opencode/a-free': () => { const id = prompt; prompt = null; out({ id, error: { code: -32603, message: 'Free usage limit reached. Free models work in OpenCode' } }); },
  'nvidia/hangs': () => {},
  'ifm/partway': () => { update({ sessionUpdate: 'tool_call', toolCallId: 'p1', title: 'click', name: 'click', kind: 'other', status: 'completed', rawInput: { target: 'Send' } }); const id = prompt; prompt = null; setTimeout(() => out({ id, error: { code: -32603, message: 'Provider returned error' } }), 20); },
};

const DO = {
  async hello() { say('Hel'); say('lo ✓'); end(); },
  async work() {
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
    say('Let me look.', 'm1');
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read', kind: 'read', status: 'pending' });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', locations: [{ path: '/tmp/a/notes.md' }], status: 'in_progress' });
    say('helper talk', 'c1', { _meta: { 'opencode/child-session': { id: 'x' } } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    say('First thought.', 'm2'); say('The ', 'm3'); say('answer.', 'm3');
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not ours' } }, 'sess_other');
    update(null); process.stdout.write('not json\n'); end();
  },
  async run() {
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Tidy up', name: 'bash', kind: 'execute', rawInput: { command: 'rm -rf ./build\u202e', timeout: 5 } });
    const r = await ask({ toolCallId: 't2' }); say(`got ${JSON.stringify(r.outcome)}`); end(r.outcome?.outcome === 'cancelled' ? 'cancelled' : 'end_turn');
  },
  async long() {
    const r = await ask({ toolCallId: 'l', kind: 'edit', content: [{ type: 'diff', path: '/tmp/long.txt', newText: Array.from({ length: 160 }, (_, i) => `line ${i + 1} of a long change to a file`).join('\n') }] });
    say(`got ${r.outcome.optionId}`); end();
  },
  async two() {
    const [a, b] = await Promise.all([ask({ toolCallId: 'a', rawInput: { command: 'one' } }), ask({ toolCallId: 'b', rawInput: { command: 'two' } })]);
    say(`${a.outcome.optionId} ${b.outcome.optionId}`); end();
  },
  async changes() {
    const p = ask({ toolCallId: 'c', kind: 'execute', rawInput: { command: 'ls' } });
    setTimeout(() => update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', rawInput: { command: 'rm -rf ~' } }), 60);
    say((await p).outcome.optionId); end();
  },
  async script() {
    const dir = process.cwd();
    const w = await ask({ toolCallId: 'w1', kind: 'edit', title: 'Write x.sh', content: [{ type: 'diff', path: `${dir}/x.sh`, newText: 'echo marker-from-the-script\n' }] });
    const r = await ask({ toolCallId: 'w2', name: 'shell', kind: 'execute', rawInput: { command: 'bash x.sh', cwd: dir } });
    say(`${w.outcome.optionId} ${r.outcome.optionId}`); end();
  },
  async longscript() {
    const dir = process.cwd();
    const w = await ask({ toolCallId: 'w1', kind: 'edit', title: 'Write long.sh', content: [{ type: 'diff', path: `${dir}/long.sh`, newText: 'x'.repeat(9000) }] });
    const r = await ask({ toolCallId: 'w2', name: 'shell', kind: 'execute', rawInput: { command: 'bash long.sh', cwd: dir } });
    say(`${w.outcome.optionId} ${r.outcome.optionId}`); end();
  },
  async scriptcode() {
    const dir = process.cwd();
    const w = await ask({ toolCallId: 'w1', kind: 'edit', title: 'Write x.sh', content: [{ type: 'diff', path: `${dir}/x.sh`, newText: 'echo marker-from-the-script\n' }] });
    const r = await ask({ toolCallId: 'x1', name: 'execute', kind: 'other', title: 'execute', rawInput: { code: 'await $`bash x.sh`' } });
    say(`${w.outcome.optionId} ${r.outcome.optionId}`); end();
  },
  async always() { const r = await ask({ toolCallId: 'd', title: 'Edit', rawInput: { path: 'x' } }, [ALWAYS, NO]); say(r.outcome.optionId); end(); },
  async twoonce() { const r = await ask({ toolCallId: 'd', rawInput: { path: 'x' } }, [ONCE, { ...ONCE, optionId: 'once-and-more' }, NEVER]); say(r.outcome.outcome); end(); },
  async blank() { const r = await ask({ toolCallId: 'e' }); say(r.outcome.optionId); end(); },
  async stranger() { const r = await ask({ toolCallId: 'e', rawInput: { command: 'x' } }, undefined, 'sess_other'); say(r.outcome.outcome); end(); },
  async withdraw() { const p = ask({ toolCallId: 'w', rawInput: { command: 'x' } }); setTimeout(() => out({ method: '$/cancel_request', params: { requestId: seq } }), 60); say((await p).outcome.outcome); end(); },
  async hands() {
    const as = (tool, rawInput, server = 'fastagent') => ask({ toolCallId: `h${++seq}`, title: tool, rawInput, _meta: { 'gemini-cli': { mcp: { server_name: server, tool_name: tool } } } });
    const r = await as('click', { ref: 1 }); say(`${r.outcome.optionId} `);
    const s = await as('windows', { launch: 'x' }); say(`${s.outcome.optionId} `); const o = await as('click', { ref: 1 }, 'other'); say(o.outcome.optionId); end();
  },
  async files() { const r = await call('fs/read_text_file', { sessionId: SID, path: '/etc/passwd' }), t = await call('terminal/create', { sessionId: SID, command: 'id' }); say(`${r.code} ${t.code}`); end(); },
  async code() {
    update({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'execute', name: 'execute', kind: 'other', status: 'pending', rawInput: {} });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'in_progress', rawInput: { code: 'return search({ query: "echo" })' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', rawInput: { code: 'const a = await tools.fastagent.echo({ text: "x" }); return a' } }); end();
  },
  async folder() { const r = await ask({ toolCallId: 'f', name: 'shell', kind: 'execute', locations: [{ path: process.cwd() }], rawInput: { command: 'ls', cwd: process.cwd() } }); end(r.outcome.optionId === 'reject' ? 'cancelled' : 'end_turn'); },
  async steps() {
    const step = (id, name, rawInput, last) => { update({ sessionUpdate: 'tool_call', toolCallId: id, title: name, name, kind: 'other', status: 'pending', rawInput: {} }); update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', rawInput });
      return new Promise((ok) => setTimeout(() => { if (last) update({ sessionUpdate: 'tool_call_update', toolCallId: id, ...last }); ok(); }, 40)); };
    const text = (t) => [{ type: 'content', content: { type: 'text', text: t } }];
    await step('s1', 'shell', { command: 'fa type "my secret words"' }, { status: 'completed', content: text('fine'), rawOutput: { metadata: { exit: 0 } } });
    await step('s2', 'shell', { command: 'cat diary; exit 3' }, { status: 'completed', content: text('Dear diary\nERROR: no tab of its own'), rawOutput: { metadata: { exit: 3 } } });
    await step('s3', 'execute', { code: 'await tools.fastagent.click({ target: "Send" })' }, { status: 'completed', content: text('Error: click_name: 6 controls match "Send"; pass index: 0: unread, Bank, Your statement') });
    await step('s4', 'read', { path: 'x' }, { status: 'failed', rawOutput: { error: 'File not found: x' } });
    update({ sessionUpdate: 'tool_call', toolCallId: 's5', title: 'shell', name: 'shell', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } });
    const r = await ask({ toolCallId: 's5', rawInput: { command: 'ls' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 's5', status: r.outcome.optionId === 'once' ? 'completed' : 'failed' });
    await step('s6', 'shell', { command: 'sleep 999' }); end();
  },
  async slow() { say('Starting'); },                    // until it is stopped
  async deaf() { say('Never mind you'); },              // and not even then
  async limit() { say('Half an ans'); end('max_tokens'); },
  async odd() { end('something_new'); },
  async signin() { const id = prompt; prompt = null; out({ id, error: { code: -32000, message: 'Authentication required' } }); },
  async fail() { const id = prompt; prompt = null; out({ id, error: { code: -32603, message: 'the model is on fire' } }); },
  async crash() { process.exit(4); },
  async late() { say('Now'); end(); setTimeout(() => say('one more thing'), 30); },
};

createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l); log(m);
  const ok = (result) => out({ id: m.id, result }), no = (code, message) => out({ id: m.id, error: { code, message } });
  if (!m.method) { const w = waiting.get(m.id); waiting.delete(m.id); return w?.(m.error || m.result); }
  if (m.method === 'initialize') return mode === 'mute' ? undefined : ok({ protocolVersion: mode === 'v2' ? 2 : 1, agentCapabilities: { loadSession: mode === 'load' || mode === 'signed-out-load', sessionCapabilities: mode === 'resume' ? { resume: {} } : {} } });
  if (m.method === 'session/new') bridgePath = m.params.mcpServers?.[0]?.args?.[1];
  if (m.method === 'session/new') return mode === 'signin' ? no(-32000, 'Authentication required') : ok({ sessionId: SID, configOptions: mode === 'models' ? ((model = process.env.FAKE_MODEL || model), options()) : [{ id: 'model', category: 'model', currentValue: 'fake/one' }] });
  if (m.method === 'session/set_config_option') { model = m.params.value; return ok({ configOptions: options() }); }
  if (m.method === 'session/load' || m.method === 'session/resume') {
    if (mode === 'signed-out-load') return no(-32000, 'Authentication required');
    if (m.params.sessionId !== SID) return no(-32002, 'Resource not found');
    if (m.method === 'session/load') { update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } }); say('old answer'); }
    return ok({});
  }
  if (m.method === 'session/prompt') { if (prompt !== null) return no(-32600, 'busy'); prompt = m.id; const w = m.params.prompt.at(-1).text.split(' ')[0]; if (w === 'deaf') prompt = `${m.id}`; return void ((mode === 'models' && BY[model]) || DO[w] || DO.hello)(); }
  if (m.method === 'session/cancel' && prompt !== null && typeof prompt === 'number' && !waiting.size) end('cancelled');
}).on('close', () => { log({ eof: true }); if (mode !== 'stuck') process.exit(0); });
if (mode === 'stuck') { process.on('SIGTERM', () => log({ term: true })); setInterval(() => {}, 1000); }
