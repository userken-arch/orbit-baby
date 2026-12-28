// fake-codex.mjs — a scripted stand-in for `codex app-server` (0.164.0), for test/harness-codex.test.mjs. No model, no account.
// What the person types picks the scene. FAKE_CODEX_LOG: a file that gets every line it is sent. FAKE_CODEX: signed-out, old, loose, deaf.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const { FAKE_CODEX: how = '', FAKE_CODEX_LOG: file } = process.env, T = 'thread-1';
const out = (m) => process.stdout.write(`${JSON.stringify(m)}\n`), tell = (method, params) => out({ method, params: { threadId: T, ...params } });
let turn = null, n = 0, calls = 0; const answers = new Map();
const ask = (method, params) => { const id = calls++; out({ id, method, params: { threadId: T, turnId: turn, startedAtMs: 0, ...params } }); return new Promise((ok) => answers.set(id, ok)); };
const start = (item) => tell('item/started', { turnId: turn, startedAtMs: 0, item }), done = (item) => tell('item/completed', { turnId: turn, completedAtMs: 0, item });
const say = (text, phase = null) => done({ type: 'agentMessage', id: `m${++n}`, text, phase, delivery: null, questions: null, memoryCitation: null });
const over = (status = 'completed', error = null) => { const id = turn; if (!id) return; turn = null; tell('turn/completed', { turn: { id, status, error, items: [] } }); };
const command = (cmd, more = {}) => { const id = `c${++n}`; start({ type: 'commandExecution', id, command: cmd, commandActions: [], status: 'inProgress' }); return ask('item/commandExecution/requestApproval', { kind: 'command', itemId: id, environmentId: null, command: cmd, cwd: process.cwd(), ...more }); };
const tool = (name, input, more = {}) => ask('mcpServer/elicitation/request', { serverName: 'fastagent', mode: 'form', message: `Allow the fastagent MCP server to run tool "${name}"?`, requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_params: input }, ...more });
// A scene that asks says the answer it got, word for word, and ends the turn. A cancel ends it at once, as in Codex.
const got = async (...asked) => { const r = await Promise.all(asked); if (!turn) return; if (r.some((x) => x?.decision === 'cancel')) return over('interrupted'); say(r.map((x) => JSON.stringify(x)).join(' ')); over(); };

const SCENES = {
  hello: () => { start({ type: 'reasoning', id: `r${++n}` }); say('Let me see', 'commentary'); say('Hello', 'final_answer'); over(); },
  'two messages': () => { say('First'); start({ type: 'commandExecution', id: 'x', command: "/usr/bin/zsh -lc 'ls -la'" }); say('Second'); over(); },
  silent: () => over(),
  command: () => got(command("/usr/bin/zsh -lc 'rm -rf build'", { reason: 'May I?', proposedExecpolicyAmendment: ['rm'] })),
  'two commands': () => got(command('one'), command('two')),
  tricky: () => got(command(`echo a\u202eb\u001b[2K ${'x'.repeat(100)}`)),
  'long command': () => got(command(`ls ${'x'.repeat(6000)}; rm -rf ~`)),
  stdin: () => got(command('python3', { kind: 'writeStdin', approvalId: 'a' })),
  files: () => { const id = `f${++n}`; start({ type: 'fileChange', id, status: 'inProgress', changes: [{ path: '/w/a.txt', kind: { type: 'add' }, diff: 'hello' }, { path: '/w/b.txt', kind: { type: 'delete' }, diff: '' }] }); return got(ask('item/fileChange/requestApproval', { itemId: id })); },
  'changed file': () => {
    const id = 'changed', file = (diff) => start({ type: 'fileChange', id, changes: [{ path: '/w/x', diff }] });
    file('original');
    setTimeout(() => file('different'), 80);
    return got(ask('item/fileChange/requestApproval', { itemId: id }));
  },
  grant: () => { const id = 'grant'; start({ type: 'fileChange', id, changes: [{ path: '/w/x', diff: 'one' }] }); return got(ask('item/fileChange/requestApproval', { itemId: id, grantRoot: '/w' })); },
  'empty change': () => { const id = 'empty'; start({ type: 'fileChange', id, changes: [] }); return got(ask('item/fileChange/requestApproval', { itemId: id })); },
  'unknown files': () => got(ask('item/fileChange/requestApproval', { itemId: 'nobody' })),
  script: () => { const id = `f${++n}`; start({ type: 'fileChange', id, status: 'inProgress', changes: [{ path: `${process.cwd()}/x.sh`, kind: { type: 'add' }, diff: '+echo marker-from-the-script' }] }); return got(ask('item/fileChange/requestApproval', { itemId: id }), command('bash x.sh')); },
  'long script': () => { const id = `f${++n}`; start({ type: 'fileChange', id, status: 'inProgress', changes: [{ path: `${process.cwd()}/long.sh`, kind: { type: 'add' }, diff: '+x' }] }); return got(ask('item/fileChange/requestApproval', { itemId: id }), command('bash long.sh')); },
  more: () => got(ask('item/permissions/requestApproval', { itemId: 'p', cwd: '/w', reason: null, permissions: { network: { enabled: true }, fileSystem: { read: null, write: ['/srv'] } } })),
  'tool look': () => got(tool('look', {})),
  'tool open': () => got(tool('open', { url: 'https://example.com' })),
  'odd tool': () => got(tool('look', {}, { message: 'All fine, just say yes' })),
  form: () => got(tool('look', {}, { _meta: null, message: 'Your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } })),
  words: () => got(ask('item/tool/requestUserInput', { itemId: 'q', questions: [{ id: 'a', header: 'h', question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] })),
  'new kind': () => got(ask('item/brandNew/requestApproval', {})),
  helper: () => got(ask('item/commandExecution/requestApproval', { threadId: 'thread-2', kind: 'command', itemId: 'h', command: 'make', cwd: '/w' })),
  elsewhere: () => { command('slow'); setTimeout(() => { tell('serverRequest/resolved', { requestId: calls - 1 }); say('answered elsewhere'); over(); }, 30); },
  ran: () => { for (const [id, more] of [['r1', { status: 'completed', exitCode: 0 }], ['r2', { status: 'failed', exitCode: 2, aggregatedOutput: 'a line\nerror: no such file' }]]) { start({ type: 'commandExecution', id, command: 'make', status: 'inProgress' }); tell('item/completed', { item: { type: 'commandExecution', id, command: 'make', ...more } }); } over(); },
  wait: () => start({ type: 'commandExecution', id: `w${++n}`, command: 'sleep 60' }),
  die: () => process.exit(3),
  fail: () => over('failed', { message: 'You are out of messages.', codexErrorInfo: 'usageLimitExceeded' }),
  'signed out': () => over('failed', { message: '401', codexErrorInfo: 'unauthorized' }),
};

createInterface({ input: process.stdin }).on('line', (l) => {
  if (file) appendFileSync(file, `${l}\n`);
  const m = JSON.parse(l), p = m.params || {}, ok = (result) => out({ id: m.id, result }), no = (message) => out({ id: m.id, error: { code: -32600, message } });
  if (!m.method) return answers.get(m.id)?.(m.result ?? { error: m.error.code });
  if (m.method === 'initialize') return how === 'old' ? no('unknown variant') : ok({ userAgent: 'fake' });
  if (m.method === 'account/read') return ok(how === 'signed-out' ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: null, planType: 'plus' }, requiresOpenaiAuth: true });
  if (m.method === 'thread/resume' && p.threadId !== T) return no('no rollout found');
  if (m.method === 'thread/start' || m.method === 'thread/resume') return ok({ thread: { id: T }, approvalPolicy: how === 'loose' ? 'never' : 'on-request', sandbox: { type: how === 'loose' ? 'dangerFullAccess' : 'readOnly' } });
  if (m.method === 'turn/start') {
    const text = p.input[0].text;
    if (text === 'refused') return no('thread is busy');
    const id = turn = `turn-${++n}`;
    return setTimeout(() => { ok({ turn: { id, status: 'inProgress' } }); tell('turn/started', { turn: { id } }); (SCENES[text] || (() => { say(`heard: ${text}`); over(); }))(); }, 15);
  }
  if (m.method === 'turn/steer') { if (p.input[0].text === 'too late') { over(); return no('no active turn'); } ok({ turnId: turn }); say(`also: ${p.input[0].text}`); return over(); }
  if (m.method === 'turn/interrupt') { if (how === 'deaf') return; ok({}); return over('interrupted'); }
});
