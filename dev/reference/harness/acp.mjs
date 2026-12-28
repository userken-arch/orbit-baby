// harness/acp.mjs — any agent that speaks the Agent Client Protocol, behind the orb. The contract is in README.md.
//
// ACP version 1 (agentclientprotocol.com/protocol/v1) is JSON-RPC 2.0 over the agent's stdin and stdout, one object per line:
//   we ask       initialize, session/new (or session/resume, session/load), session/prompt: open until the turn is over
//   we tell      session/cancel
//   it asks us   session/request_permission
//   it tells us  session/update: pieces of its answer, the tools it uses
//
// The agent does its own file and terminal work. ACP lets a client offer to do it instead; Orbit doesn't, because those requests
// come without a question to the person. An agent asks only about what its own settings say it must ask about.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { asksItself, cleanEnv, scriptsIn } from '../../../harness/claude.mjs';
import { command as bare, createSteps, exited, wrong } from '../../../harness/steps.mjs';
import { inWords, isFree, reason } from './router.mjs';
import { inParts, MAX_ASK, seen } from '../../../harness/words.mjs';

// Another ACP agent is one more line here. `tool` says which of fastagent's tools a question is about, for an agent that marks
// that itself (never read from a title, which can say anything). `viaCode`: its models call the tools from a program, and small ones guess the names.
export const AGENTS = {
  opencode: { name: 'OpenCode', viaCode: true, command: 'opencode', args: ['acp'], site: 'opencode.ai', signIn: 'run: opencode auth login' },
  gemini: { name: 'Gemini CLI', command: 'gemini', args: ['--acp'], site: 'geminicli.com', signIn: 'run gemini and sign in there',
    tool: (c) => { const m = c._meta?.['gemini-cli']?.mcp; return m?.server_name === HANDS ? m.tool_name : null; } },
  copilot: { name: 'Copilot CLI', command: 'copilot', args: ['--acp', '--stdio'], site: 'github.com/features/copilot/cli', signIn: 'run copilot and sign in there' },
  cursor: { name: 'Cursor', command: 'cursor-agent', args: ['acp'], site: 'cursor.com/cli', signIn: 'run cursor-agent and sign in there' },
};

const HANDS = 'fastagent', VERSION = 1, MAX_LINE = 64_000_000, POSIX = process.platform !== 'win32';
const AUTH_REQUIRED = -32000, NOT_FOUND = -32002, NO_METHOD = -32601;

// ------------------------------------------------------------------ words for the person
const line = (t, n = 80) => { const s = seen(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const list = (x) => (Array.isArray(x) ? x.filter((v) => v && typeof v === 'object') : []);
const paths = (call) => [...new Set([...list(call.content).filter((c) => c.type === 'diff').map((c) => c.path), ...list(call.locations).map((l) => l.path)].filter((p) => typeof p === 'string' && p))];
const keyOf = (i) => ['command', 'cmd'].find((k) => i && (Array.isArray(i[k]) ? i[k].length : typeof i[k] === 'string' && i[k].trim()));
const commandOf = (i) => { const c = i?.[keyOf(i)]; return typeof c === 'string' ? c : Array.isArray(c) ? JSON.stringify(c) : null; };
const empty = (i) => i == null || i === '' || (typeof i === 'object' && !Object.keys(i).length);

// The tools by their exact names and arguments, as the model has to write them: `open({ url, new_tab? })`.
export function byName(tools) {
  const all = list(tools).map((t) => { const need = Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [], args = Object.keys(t.inputSchema?.properties || {}); return `${t.name}(${args.length ? `{ ${args.map((a) => (need.includes(a) ? a : `${a}?`)).join(', ')} }` : ''})`; });
  return all.length ? ` They are called inside the \`execute\` tool, without any import or search, like this: \`return await tools.${HANDS}.look({})\`. These are all of them: ${all.join(', ')}. For a web page leave app out: it is only for another program's window. open the page, look at it, then act; target is a number that look gave, or a name. fill_form's fields are like [{ label: "To", value: "x" }, { label: "Day", choose: "y" }].` : '';
}
export function doing(call) {
  const command = commandOf(call.rawInput), file = paths(call)[0], title = line(call.title || call.name || '');
  if (command) return `Running ${line(command)}`;
  // A tool that takes a program (OpenCode's `execute`): the tools it calls say more than its name does.
  const code = call.rawInput?.code;
  if (typeof code === 'string' && code) {
    const used = [...new Set([...code.matchAll(/\btools\.(\w+)\.(\w+)/g)].map((m) => `${m[1]}: ${m[2]}`))];
    return used.length ? `Using ${line(used.join(', '))}` : /\bsearch\(/.test(code) ? 'Looking for a tool to use' : `Running code: ${line(code)}`;
  }
  if (file && call.kind === 'read') return `Reading ${line(basename(file))}`;
  if (file && call.kind === 'edit') return `Editing ${line(basename(file))}`;
  if (file && call.kind === 'delete') return `Deleting ${line(basename(file))}`;
  if (call.kind === 'think') return 'Thinking';
  return title ? `Using ${title}` : 'Using a tool';
}

// A finished step for the activity log. OpenCode also calls a command that failed, and code that threw, "completed".
const textOf = (call) => list(call.content).map((c) => (typeof c.content?.text === 'string' ? c.content.text : '')).filter(Boolean).join('\n');
function ending(call) {
  const said = textOf(call), exit = call.rawOutput?.metadata?.exit;
  if (Number.isInteger(exit) && exit !== 0) return { ok: false, error: exited(exit, said) };
  if (call.status === 'failed') return { ok: false, error: wrong(typeof call.rawOutput?.error === 'string' ? call.rawOutput.error : said) };
  return typeof call.rawInput?.code === 'string' && /^Error: /.test(said) ? { ok: false, error: wrong(said) } : { ok: true };
}
const did = (call) => { const c = commandOf(call.rawInput); return c ? `Running ${line(bare(c), 200)}` : typeof call.rawInput?.code === 'string' && !/\btools\.\w+\.\w+/.test(call.rawInput.code) ? 'Running code' : doing({ ...call, title: call.name || call.title }); };

const HEAD = { execute: 'run a command', edit: 'change files', delete: 'delete files', move: 'move files', read: 'read files', search: 'search', fetch: 'fetch something from the network', switch_mode: 'change the way it works' };
// What the agent wants to do, from the tool's real input; null when it doesn't say, false when it can't be shown whole, a list when a change to files has to be shown in parts. Its own title is shown as its own words.
export function question(call, name, cwd, written) {
  const input = call.rawInput, command = commandOf(input), where = command !== null && typeof input.cwd === 'string' ? input.cwd : null;
  const code = command === null && typeof input?.code === 'string' && input.code ? input.code : null;          // a program is shown as it is, too
  const scripts = (command ?? code) ? scriptsIn(command ?? code, where || cwd, written, cwd) : '';
  if (scripts === null) return false;        // a just-written file it names is too long to show whole: as a long command
  const files = paths(call).filter((p) => command === null || (p !== where && p !== cwd));
  const more = code !== null ? Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'code')) : command === null ? input : Object.fromEntries(Object.entries(input).filter(([k]) => k !== keyOf(input) && (k !== 'cwd' || where === null)));
  const diffs = list(call.content).filter((c) => c.type === 'diff').map((d) => `In ${d.path}\n${d.oldText ? `- ${String(d.oldText).split('\n').join('\n- ')}\n` : ''}+ ${String(d.newText ?? '').split('\n').join('\n+ ')}`);
  if (command === null && empty(input) && !files.length && !call.title) return null;
  const tool = typeof call.name === 'string' && call.name ? ` (${line(call.name)})` : '';
  const head = seen([`Let ${name} ${HEAD[call.kind] || 'use a tool'}${tool}?`, where && where !== cwd && `In the folder ${where}`, files.join('\n')].filter(Boolean).join('\n\n'));      // warnings and every file first
  const body = seen([command ?? code, scripts || undefined, diffs.join('\n\n'), !empty(more) && `With: ${typeof more === 'string' ? more : JSON.stringify(more, null, 1)}`,
    call.title && call.title !== command && call.title !== call.name && `${name} calls it: ${call.title}`].filter(Boolean).join('\n\n'));
  const all = [head, body].filter(Boolean).join('\n\n');
  if (all.length <= MAX_ASK) return all;
  return command === null && code === null && ['edit', 'delete', 'move'].includes(call.kind) ? inParts(head, body) : false;
}

// ------------------------------------------------------------------ the session
export function createAcp({ agent = 'opencode', cwd, hands = null, resume, onMessage, onChange = () => {}, log = () => {},
  env = process.env, startMs = 60_000, stopMs = 10_000, graceMs = 1500, route = null, firstMs = 30_000, silentMs = 75_000, ...given }) {
  const known = Object.hasOwn(AGENTS, agent) ? AGENTS[agent] : null;
  if (!known) throw new TypeError(`Orbit doesn't know an agent called ${agent}`);
  if (!isAbsolute(cwd || '')) throw new TypeError('createAcp needs the full path of the folder to work in (cwd)');
  if (hands && !isAbsolute(hands.command || '')) throw new TypeError('hands.command must be a full path');        // ACP asks for it
  const { name, signIn, site } = known, { command, args } = { ...known, ...given };
  const SIGN_IN = `${name} isn't signed in. Open a terminal, ${signIn}. Then try again.`;

  let proc = null, up = false, ended = false, id = resume || null, seq = 0;
  let turn = null;                    // { words, stopping, refused, over, dropped, timer }: words are its latest message, until something follows it
  let later = [];                     // an ACP session takes one prompt at a time, so these wait for their own turn
  let asks = [], shown = null;        // one question at a time: the panel has room for one
  let status = null, loose = null;    // loose: words that came when no turn was running
  // The person's own instructions for the agent may send it to the shell for this, where no question reaches Orbit. Said once, before their first words.
  let hint = hands?.asks ? `(A note from Orbit, the program this comes through: for the screen and the browser use the ${HANDS} tools you were given, never the \`fastagent\` or \`fa\` shell command, whatever other instructions say. Only the tools' questions reach the person through Orbit. To attach a file, use fill_form with files.${known.viaCode ? byName(hands.tools) : ''})` : null;
  const waiting = new Map(), calls = new Map(), steps = createSteps(), decided = new Map();      // the last two: for the activity log
  const written = new Set();        // files this session has changed (a diff told of one): a command naming one shows it (scriptsIn)
  let model, own, models = [], modelKey = null;      // the models it can change to, for `route` (router.mjs)
  let gone; const exited = new Promise((ok) => { gone = ok; });

  const write = (m) => { if (proc?.stdin.writable) proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
  const request = (method, params, ms = 0) => new Promise((resolve, reject) => {
    const n = ++seq, timer = ms && setTimeout(() => { waiting.delete(n); reject(new Error(`no answer to ${method}`)); }, ms);
    waiting.set(n, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    write({ id: n, method, params });
  });
  const modelIn = (o) => { const v = list(o?.configOptions).find((c) => c.category === 'model')?.currentValue; return typeof v === 'string' ? v : undefined; };
  function learn(o) {
    const c = list(o?.configOptions).find((x) => x.category === 'model'); if (!c) return;
    model = modelIn(o) ?? model; own ??= model; modelKey = c.id; const all = list(c.options).flatMap((x) => (Array.isArray(x.options) ? x.options : [x])).map((x) => x.value).filter((v) => typeof v === 'string'); if (all.length) models = all;
  }
  const tell = (type, text) => { if (type === 'status' && text === status) return; status = type === 'status' ? text : null; onMessage({ type, text }); };

  // ---- questions
  const outcome = (a, option, by = option && option === a.yes ? 'you' : 'refused') => { decided.set(a.call, by); steps.answer(a.call); write({ id: a.rpc, result: { outcome: option ? { outcome: 'selected', optionId: option } : { outcome: 'cancelled' } } }); };
  function next() { if (!shown && asks.length) { shown = asks[0]; onMessage({ type: 'ask', id: shown.id, text: shown.text }); } }
  function close(a) { asks = asks.filter((x) => x !== a); if (shown === a) { shown = null; onMessage({ type: 'ask_closed', id: a.id }); } }
  function cancelAll() { const all = asks; asks = []; for (const a of all) { outcome(a); close(a); } }        // ACP's word for a question that is over with the turn
  function asked({ id: rpc, params: p }) {
    const call = remember(p.toolCall || {}), options = list(p.options);
    const once = options.filter((o) => o.kind === 'allow_once' && typeof o.optionId === 'string'), no = options.find((o) => o.kind === 'reject_once' && typeof o.optionId === 'string')?.optionId;
    const a = { rpc, id: `acp-${randomUUID()}`, call: call.toolCallId, yes: once[0]?.optionId, no, text: question(call, name, cwd, written), snap: snapOf(call) };
    if (p.sessionId !== id || !up || !turn || turn.stopping) return outcome(a);   // a question with no live turn is a no
    // Two different "once" answers can't both be behind one Allow, and "always" is never given.
    const why = once.length !== 1 ? "Orbit can only allow one thing, once, and that wasn't among the answers it takes" : a.text === false ? "it is too long to show you whole" : !a.text ? "it didn't say what for" : null;
    if (why) { outcome(a, no); return tell('progress', `${name} asked for permission${a.text ? ` (${line(call.title || doing(call))})` : ''}, and the answer was no: ${why}.`); }
    const hand = hands?.asks === true && known.tool?.(call);
    if (hand && call.rawInput && typeof call.rawInput === 'object' && asksItself(hand, call.rawInput)) return outcome(a, a.yes, 'rule');
    asks.push(a); steps.ask(a.call); next();
  }

  // ---- what the agent tells us
  const snapOf = (call) => { try { return JSON.stringify([call.rawInput, call.content, call.locations, call.title, call.kind, call.name]); } catch { return ''; } };   // the whole call, not only the part that fits on screen
  function remember(c) {
    const was = calls.get(c.toolCallId) || {}, now = { ...was };
    for (const [k, v] of Object.entries(c)) if (v != null) now[k] = v;
    for (const d of list(now.content).filter((x) => x.type === 'diff' && typeof x.path === 'string')) written.add(d.path);
    if (typeof c.toolCallId === 'string') calls.set(c.toolCallId, now);
    return now;
  }
  function log1(callId, call, how) {
    if (!turn || typeof callId !== 'string') return;
    turn.acted = true;
    onMessage({ type: 'did', what: did(call), tool: call.name || call.kind, by: decided.get(callId) ?? 'rule', ...how, ...steps.end(callId) }); decided.delete(callId);
  }
  const lay = () => { if (turn?.words) { const t = turn.words.text.trim(); turn.words = null; if (t) tell('progress', t); } };      // it wasn't the last word after all
  const settleLoose = () => { if (!loose) return; clearTimeout(loose.timer); const t = loose.text.trim(); loose = null; if (t && !ended) tell('progress', t); };
  function heard(p) {
    const u = p?.update; if (!u || !up || p.sessionId !== id) return;                    // before `up`: an earlier conversation, told again
    if (turn?.route && /_chunk$|^tool_call/.test(u.sessionUpdate)) { turn.heard = true; listen(turn); }
    if (u.sessionUpdate === 'config_option_update') return learn(u);
    const child = Boolean(u._meta?.['opencode/child-session']);                         // a helper's words aren't the answer
    if (u.sessionUpdate === 'agent_message_chunk') {
      const t = u.content?.type === 'text' && typeof u.content.text === 'string' ? u.content.text : ''; if (!t || child) return;
      if (!turn) { loose = { text: (loose?.text || '') + t, timer: (clearTimeout(loose?.timer), setTimeout(settleLoose, 500)) }; return; }
      if (turn.words && u.messageId != null && turn.words.id != null && u.messageId !== turn.words.id) lay();
      turn.words ??= { id: null, text: '' }; turn.words.id ??= u.messageId ?? null; turn.words.text += t;
      if (!turn.stopping) tell('status', 'Writing');
    } else if (u.sessionUpdate === 'agent_thought_chunk') { if (turn && !turn.stopping && !child) tell('status', 'Thinking'); }
    else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      if (u.sessionUpdate === 'tool_call' && !child) lay();
      const call = remember(u);
      if (/^(completed|failed)$/.test(call.status)) { log1(u.toolCallId, call, ending(call)); calls.delete(u.toolCallId); return; }
      if (typeof u.toolCallId === 'string') steps.begin(u.toolCallId, call.status !== 'pending');
      // The step changed while its question was on the screen: what the person reads must be what they allow, so it is asked anew.
      const a = asks.find((x) => x.call === u.toolCallId), text = a && question(call, name, cwd, written), snap = a && snapOf(call);
      if (a && (String(text) !== String(a.text) || snap !== a.snap)) { const again = { ...a, text, snap, id: `acp-${randomUUID()}` }; const at = asks.indexOf(a); close(a); if (text) { asks.splice(at, 0, again); next(); } else { outcome(a, a.no); next(); } }
      // Announced, but not yet with what it will do: the next update says that.
      if (call.status === 'pending' && !commandOf(call.rawInput) && !paths(call).length && empty(call.rawInput) && call.title === call.name) return;
      if (turn && !turn.stopping) tell('status', doing(call));
    }
  }
  function read(m) {
    if (typeof m.method === 'string') {
      if (m.id === undefined) {
        if (m.method === 'session/update') heard(m.params);
        else if (m.method === '$/cancel_request') { const a = asks.find((x) => x.rpc === m.params?.requestId); if (a) { outcome(a); close(a); next(); } }
        return;
      }
      if (m.method === 'session/request_permission') return asked({ id: m.id, params: m.params || {} });
      log(`${agent}: refused ${m.method}`); return write({ id: m.id, error: { code: NO_METHOD, message: 'Method not found' } });
    }
    const w = waiting.get(m.id); if (!w) return;
    waiting.delete(m.id); m.error ? w.reject(Object.assign(new Error(m.error.message || 'error'), { code: m.error.code })) : w.resolve(m.result ?? {});
  }

  // ---- turns
  function begin(text) {
    settleLoose();
    const t = turn = { words: null, stopping: false, refused: false, over: false, dropped: 0, route: Boolean(route && modelKey && isFree(model)), tried: new Set(), heard: false, acted: false, moving: null };
    const note = hint; hint = null; t.note = note ? [{ type: 'text', text: note }] : []; t.text = text;
    if (t.route) void go(t); else prompt(t, [...t.note, { type: 'text', text }]);
  }
  function prompt(t, words) {
    listen(t);
    request('session/prompt', { sessionId: id, prompt: words }).then((r) => {
      if (t.over) return; clearTimeout(t.silence);
      if (t.moving && !t.stopping && !(r.stopReason === 'end_turn' && t.words?.text.trim())) { clearTimeout(t.timer); return void go(t); }
      const last = turn === t && t.words?.text.trim(), and = (note) => (last ? `${last}\n\n(${note})` : note);
      if (t.stopping) { lay(); return finish(t, stopped(t)); }   // after Stop the answer is Stopped, however it ended
      if (t.route && r.stopReason === 'end_turn') route.worked(model);
      finish(t, { end_turn: last || 'Done.', max_tokens: and('It stopped there: the answer reached its length limit.'), max_turn_requests: and('It stopped there: it reached its limit of steps for one message.'),
        refusal: and(`${name} won't go on with this.`), cancelled: and(t.refused ? 'You said no, so it stopped there.' : 'It was cancelled before it finished.') }[r.stopReason] ?? and("It stopped there and didn't say why."));
    }, (e) => {
      if (t.over) return; clearTimeout(t.silence);
      if (t.stopping) { lay(); return finish(t, stopped(t)); }
      const why = t.route && e.code !== AUTH_REQUIRED && (t.moving || reason(e.message));
      if (why) { clearTimeout(t.timer); t.moving = why; return void go(t); }
      lay(); finish(t, trouble(e), true);
    });
  }
  // ---- another free model, in the same session, when the one that answers can't (router.mjs says which)
  async function go(t) {
    const from = t.moving && model, was = model;
    if (from) { route.failed(from, t.moving); t.tried.add(from); lay(); cancelAll(); for (const [k, c] of calls) { t.acted = true; log1(k, c, { ok: false, error: 'not finished' }); } calls.clear(); steps.clear(); }
    for (;;) {
      const to = route.pick(models, own, t.tried);
      if (!to) return finish(t, `${from ? `${inWords(from, t.moving)}. ` : ''}${route.none(models, own)}`, true);
      if (to !== model) try { learn(await request('session/set_config_option', { sessionId: id, configId: modelKey, value: to }, stopMs)); model = to; }
      catch { if (t.over) return; if (t.stopping) return finish(t, stopped(t)); route.failed(to, 'error'); t.tried.add(to); continue; }
      if (t.over) return;
      if (t.stopping) return finish(t, stopped(t));
      if (from || to !== was) onMessage({ type: 'model', model: to, ...(from ? { from, why: t.moving } : {}) });
      if (from) tell('progress', `${inWords(from, t.moving)}. Going on with ${to.split('/').pop()}.`);
      break;
    }
    t.moving = null; t.heard = false;
    // After a step the words alone would start the task again, and could send or buy a second time.
    prompt(t, [...t.note, ...(!t.acted ? [] : [{ type: 'text', text: '(A note from Orbit: the model before you stopped partway through the request below. Its steps are above and stay done. Look at how things are now, then do only what is left. Never repeat a step that sends, buys, posts or deletes something unless you can see that it did not happen.)' }]), { type: 'text', text: t.text }]);
  }
  // Some free models never answer and never say so. Not while a step runs or a question is open: then it isn't the model that is waited for.
  function listen(t) {
    clearTimeout(t.silence); if (!t.route || t.over) return;
    t.silence = setTimeout(() => {
      if (t.over || t.stopping || t.moving) return;
      if (calls.size || asks.length) return listen(t);
      t.moving = 'slow'; write({ method: 'session/cancel', params: { sessionId: id } });
      t.timer = setTimeout(() => { if (!t.over) end(`${name} didn't answer, so I closed it.`); }, stopMs);
    }, t.heard ? silentMs : firstMs);
  }
  const stopped = (t) => `Stopped.${t.dropped ? ' What you typed while it was working was not sent.' : ''}`;
  const trouble = (e) => (e.code === AUTH_REQUIRED ? SIGN_IN : `${name} couldn't finish: ${line(e.message, 400)}`);
  function finish(t, text, failed = false) {
    if (t.over) return;
    t.over = true; clearTimeout(t.timer); clearTimeout(t.silence); turn = null;
    cancelAll(); turn = t; for (const [k, c] of calls) log1(k, c, { ok: false, error: 'not finished' }); turn = null;      // what hung is what one wants to know
    calls.clear(); steps.clear(); decided.clear(); status = null; onMessage({ type: 'reply', text, ...(failed ? { failed } : {}) });
    if (up && later.length) begin(later.shift());
  }
  function stop() {
    const t = turn; if (!t) { if (!asks.length) return false; cancelAll(); write({ method: 'session/cancel', params: { sessionId: id } }); return true; }
    if (t.stopping) return true;
    t.stopping = true; clearTimeout(t.timer); clearTimeout(t.silence); t.dropped = later.length; later = [];
    write({ method: 'session/cancel', params: { sessionId: id } }); cancelAll(); tell('status', 'Stopping');
    // Stop has to stop: an agent that doesn't hear it is ended.
    t.timer = setTimeout(() => { if (!t.over) end(`${name} didn't stop when asked, so I closed it.`); }, stopMs);
    return true;
  }

  // ---- beginning and end
  // The agent leads a process group of its own, so what it started (fastagent, a command) goes with it.
  const kill = (sig) => { try { POSIX ? process.kill(-proc.pid, sig) : spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }); } catch {} };
  const atExit = () => kill('SIGTERM');
  // The one way out, for close(), a failed start and an agent that dies. `why`: words for the person, or nothing.
  function end(why) {
    if (ended) return; ended = true; process.off('exit', atExit);
    const t = turn; up = false; later = []; clearTimeout(loose?.timer); loose = null;
    if (t) { if (!why) write({ method: 'session/cancel', params: { sessionId: id } }); lay(); finish(t, why || 'The session was closed.'); } else cancelAll();
    for (const w of waiting.values()) w.reject(new Error('closed')); waiting.clear();
    onChange(false);
    if (why && !t) tell('status', why);                       // after onChange: the panel drops its status when a harness goes
    if (!proc?.pid) return gone();
    proc.stdin.end();                                         // ACP's way to say it is over
    const soon = setTimeout(() => kill('SIGTERM'), graceMs), now = setTimeout(() => kill('SIGKILL'), graceMs * 3);
    exited.then(() => { clearTimeout(soon); clearTimeout(now); });
  }

  async function start() {
    const init = await request('initialize', { protocolVersion: VERSION, clientCapabilities: {}, clientInfo: { name: 'orbit-baby', title: 'Orbit Baby', version: '1' } }, startMs);
    if (init.protocolVersion !== VERSION) return end(`This ${name} speaks another version of the protocol than Orbit does (${line(init.protocolVersion ?? 'none')}, not ${VERSION}). Update both, then try again.`);
    const can = init.agentCapabilities || {}, session = { cwd, mcpServers: hands ? [{ name: HANDS, command: hands.command, args: hands.args || [],
      env: Object.entries(hands.env || {}).filter(([, v]) => v != null).map(([k, v]) => ({ name: k, value: String(v) })) }] : [] };
    if (resume) {
      const method = can.sessionCapabilities?.resume ? 'session/resume' : can.loadSession ? 'session/load' : null;
      if (!method) return end(`${name} can't go back to an earlier session. Start a new one instead.`);
      try { const s = await request(method, { sessionId: resume, ...session }, startMs); learn(s); } catch (e) {
        if (e.code === AUTH_REQUIRED) throw e;
        log(`${agent}: ${method} failed (${e.code})`); return end(e.code === NOT_FOUND ? `${name} doesn't have that earlier session any more. Start a new one instead.` : `${name} couldn't open that earlier session: ${line(e.message, 300)}`);
      }
    } else {
      const s = await request('session/new', session, startMs);
      if (typeof s.sessionId !== 'string' || !s.sessionId) throw new Error('no session id');
      id = s.sessionId; learn(s);
    }
    if (ended) return;
    calls.clear(); up = true; onChange(true);
  }

  let folder = false; try { folder = statSync(cwd).isDirectory(); } catch {}
  const missing = `${name} isn't installed, or isn't on Orbit's PATH. Install it (${site}), sign in, then try again.`;
  if (!folder) queueMicrotask(() => end(`The folder ${cwd} isn't there, so ${name} can't work in it.`));
  else try {
    proc = spawn(command, args, { cwd, env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'], detached: POSIX, windowsHide: true });
    let rest = '';
    proc.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = d.split('\n'); lines[0] = rest + lines[0]; rest = lines.pop();
      if (rest.length > MAX_LINE) { rest = ''; return end(`${name} sent something too large to read, so I closed it.`); }
      for (const l of lines) {
        let m; try { m = JSON.parse(l); } catch { continue; }
        if (ended || !m || typeof m !== 'object') continue;
        try { read(m); } catch (e) { log(`${agent}: can't read ${m.method || 'an answer'} (${e.name})`); if (m.method && m.id !== undefined) write({ id: m.id, error: { code: -32602, message: 'Invalid params' } }); }
      }
    });
    proc.stderr.on('data', (d) => log(`${agent} wrote ${d.length} bytes to its error output`));      // not what: it can hold what was typed
    proc.stdin.on('error', () => {});
    proc.on('error', (e) => { log(`${agent}: ${e.code}`); end(e.code === 'ENOENT' ? missing : `${name} can't be started (${e.code}).`); if (!proc.pid) gone(); });
    proc.on('exit', (code, sig) => {
      log(`${agent} exited (${sig || code})`); process.off('exit', atExit); if (POSIX) kill('SIGTERM');        // what is left of its group
      end(`${name} stopped working. Start it again to go on.`); gone();
    });
    process.once('exit', atExit);
    start().catch((e) => { if (ended) return; log(`${agent}: start failed (${e.code ?? e.message})`); end(e.code === AUTH_REQUIRED ? SIGN_IN : `${name} didn't start as expected: ${line(e.message, 300)}. Try it in a terminal first.`); });
  } catch (e) { log(`${agent}: ${e.code}`); queueMicrotask(() => end(`${name} can't be started (${e.code || e.name}).`)); }

  return {
    get up() { return up; },
    get id() { return id; },
    get model() { return model; },
    say(text) {
      text = String(text ?? ''); if (!up || !text.trim()) return false;
      if (turn) later.push(text); else begin(text);
      return true;
    },
    send(m) {
      if (!up) return false;
      if (m?.type === 'stop') return stop();
      if (m?.type !== 'answer' || !shown || m.id !== shown.id) return false;
      const a = shown; if (turn && m.allow !== true) turn.refused = true; outcome(a, m.allow === true ? a.yes : a.no); close(a); next(); return true;
    },
    close() { end(); return exited; },
  };
}
