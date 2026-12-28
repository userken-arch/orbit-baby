// harness/codex.mjs — Codex behind the orb, through `codex app-server` (README.md here has the contract).
//
// The app-server speaks JSON-RPC over stdio, one JSON object per line, without the "jsonrpc" field:
//   we send          initialize, thread/start or thread/resume, turn/start, turn/steer, turn/interrupt
//   it asks us       item/commandExecution/requestApproval, item/fileChange/requestApproval,
//                    item/permissions/requestApproval, mcpServer/elicitation/request (an MCP tool wants a yes)
//   it tells us      turn/started, item/started, item/completed, turn/completed, serverRequest/resolved
// Written against the types of codex-cli 0.164.0: `codex app-server generate-ts --out DIR` prints them.
//
// Codex keeps its own login and settings (~/.codex). Two of them are tightened for this session only: with "never ask" it asks
// here, and with no sandbox it gets the workspace one. And the questions come to the person, not to Codex's own reviewer.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { asksItself, scriptsIn } from '../../../harness/claude.mjs';
import { createSteps, exited, wrong } from '../../../harness/steps.mjs';
import { inParts, MAX_ASK, seen } from '../../../harness/words.mjs';

const POSIX = process.platform !== 'win32';
const MAX_LINE = 64_000_000;   // one JSON line: an unterminated one is dropped (and the session ended) past this, never retained without bound
const SIGN_IN = "Codex isn't signed in, or its sign-in has run out. Run `codex login` in a terminal, then try again.";
const INSTALL = "Codex isn't installed, or isn't on Orbit's PATH. Install it (developers.openai.com/codex), run `codex login`, then try again.";
// Codex gives an MCP server only a few of our variables. The hands need these to find the screen; only names go, no values.
const SCREEN = ['WAYLAND_DISPLAY', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS', 'HYPRLAND_INSTANCE_SIGNATURE', 'SWAYSOCK'];
const HANDS = 'fastagent', HANDS_WAIT_S = 11 * 60;         // longer than fastagent's longest wait for the person (as in mcp.mjs)

// ------------------------------------------------------------------ words for the person
const line = (t, n = 80) => { t = String(t).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const words = (...parts) => seen(parts.filter(Boolean).join('\n\n'));
// null when it is too long to be shown whole.
const question = (...parts) => { const all = words(...parts); return all.length > MAX_ASK ? null : all; };
const says = (reason) => reason && `Codex says: ${reason}`;
// "/usr/bin/zsh -lc 'npm test'" → "npm test". For the passing status only; a question shows the command as it is.
const inner = (c) => String(c).replace(/^\S*sh -l?c (['"]?)([^]*)\1$/, '$2');
const DID = { add: 'Create', delete: 'Delete', update: 'Change' };
const name = (p) => String(p).split(/[\\/]/).pop();

function ending(i) {
  const bad = i.status === 'failed' || i.status === 'declined' || (Number.isInteger(i.exitCode) && i.exitCode !== 0) || Boolean(i.error);
  if (!bad) return { ok: true };
  return { ok: false, error: Number.isInteger(i.exitCode) && i.exitCode !== 0 ? exited(i.exitCode, i.aggregatedOutput) : wrong(i.error?.message) || i.status };
}
export function statusOf(item) {
  switch (item.type) {
    case 'commandExecution': return `Running ${line(inner(item.command))}`;
    case 'fileChange': return `Editing ${line((item.changes || []).map((c) => name(c.path)).join(', ')) || 'files'}`;
    case 'mcpToolCall': return `Using ${item.server}: ${item.tool}`;
    case 'webSearch': return item.query ? `Searching the web: ${line(item.query)}` : 'Searching the web';
    case 'reasoning': return 'Thinking';
    case 'collabAgentToolCall': return 'Working with a helper agent';
    case 'contextCompaction': return 'Shortening the conversation to make room';
    default: return null;
  }
}
function trouble(e) {
  if (e?.codexErrorInfo === 'unauthorized') return SIGN_IN;
  return `Codex couldn't finish: ${line(e?.message || 'it gave no reason', 400)}`;
}

// A question of Codex's → { text, yes, no, stop }, the last three being the answers it takes; or { no } when the person can't
// be shown what it is about. A yes is always for this once: "for the session" and "always" are never among the answers.
// `twice`: fastagent asks about this step itself, in Orbit, so Codex's question before it would be the same one again.
export function readAsk(method, p, item, { cwd, hands, written } = {}) {
  if (method === 'item/commandExecution/requestApproval') {
    const answers = { yes: { decision: 'accept' }, no: { decision: 'decline' }, stop: { decision: 'cancel' } }, net = p.networkApprovalContext;
    if ((p.kind ?? 'command') !== 'command') return { ...answers, text: null, why: 'to type into a running program' };      // what it would type isn't told
    if (!p.command && !net) return { ...answers, text: null, why: 'to run a command' };
    const scripts = p.command ? scriptsIn(p.command, p.cwd || cwd, written, cwd) : '';
    if (scripts === null) return { ...answers, text: null };        // a just-written file it names is too long to show whole: as a long command
    const where = p.cwd && p.cwd !== cwd && `In the folder ${p.cwd}`;
    return { ...answers, text: net ? question(`Let Codex connect to ${net.host} (${net.protocol})?`, p.command && `For this command:\n${p.command}${scripts ? `\n\n${scripts}` : ''}`, where, says(p.reason))
      : question('Let Codex run this command?', p.command, scripts || undefined, where, says(p.reason)) };
  }
  if (method === 'item/fileChange/requestApproval') {
    const answers = { yes: { decision: 'accept' }, no: { decision: 'decline' }, stop: { decision: 'cancel' } }, changes = item?.changes || [];
    if (p.grantRoot) return { ...answers, text: null, why: `to change anything in ${p.grantRoot} from now on` };
    if (!changes.length) return { ...answers, text: null, why: 'to change files' };
    const did = (c) => `${DID[c.kind?.type] || 'Change'} ${c.path}${c.kind?.move_path ? `, and move it to ${c.kind.move_path}` : ''}`;
    // Every file first, then what changes in them: a long first change must not hide the other files.
    return { ...answers, text: inParts(words(changes.length > 1 ? 'Let Codex change these files?' : 'Let Codex change this file?', changes.map(did).join('\n'), says(p.reason)), words(changes.map((c) => c.diff).filter(Boolean).join('\n\n'))) };
  }
  if (method === 'item/permissions/requestApproval') {
    const { network, fileSystem: files } = p.permissions || {}, none = { permissions: {}, scope: 'turn' };
    const want = [network?.enabled && 'Use the network', ...(files?.write || []).map((f) => `Write in ${f}`), ...(files?.read || []).map((f) => `Read ${f}`), files?.entries?.length && `Files: ${JSON.stringify(files.entries)}`].filter(Boolean);
    const answers = { yes: { permissions: { ...(network ? { network } : {}), ...(files ? { fileSystem: files } : {}) }, scope: 'turn' }, no: none, stop: none };
    return want.length ? { ...answers, text: question('Give Codex more access, until it has finished this answer?', want.join('\n'), says(p.reason)) } : { ...answers, text: null, why: 'for more access' };
  }
  if (method === 'mcpServer/elicitation/request') {
    const say = (action, content = null) => ({ action, content, _meta: null }), answers = { yes: say('accept', {}), no: say('decline'), stop: say('cancel') };
    // Allow / Don't can't fill in a form or open a page.
    if (p.mode === 'url' || (p.requestedSchema?.required || []).length) return { ...answers, text: null, why: `you to fill something in for ${p.serverName} ("${line(seen(p.message), 200)}")` };
    if (p._meta?.codex_approval_kind !== 'mcp_tool_call') return { ...answers, text: question(p.message, `Asked by ${p.serverName}`) };
    // The tool's name comes only inside Codex's own sentence; several calls can be open, so an open step is no proof of which one it is.
    const tool = /^Allow the (.+) MCP server to run tool "([^"]+)"\?$/.exec(p.message), input = p._meta.tool_params ?? {};
    if (!tool || tool[1] !== p.serverName) return { ...answers, text: null, why: `to use a tool of ${p.serverName}` };
    return { ...answers, twice: p.serverName === HANDS && hands?.asks === true && asksItself(tool[2], input), text: question(`Let Codex use ${p.serverName}: ${tool[2]}?`, `With: ${JSON.stringify(input)}`) };
  }
  return null;
}

// ------------------------------------------------------------------ the session
export function createCodex({ cwd, hands = null, resume, onMessage, onChange = () => {}, log = () => {}, auto = false, command = 'codex', args = ['app-server'], env = process.env, startMs = 30_000, stopMs = 10_000 }) {
  if (!cwd) throw new TypeError('createCodex needs the folder to work in (cwd)');
  let proc = null, up = false, thread = null, id = resume || null, tighter = {}, ended = false, seq = 0;
  let turn = null;                    // { id, held, stopping, early, over }: held is its last message, early what was said before its id came
  let later = [];                     // words for the next turn, when they couldn't be added to this one
  let asks = [], shown = null;        // one question at a time: the panel has room for one
  const waiting = new Map(), items = new Map();      // our requests; Codex's open steps, by thread and id
  let gone; const exited = new Promise((ok) => { gone = ok; });

  const write = (m) => { if (proc?.stdin.writable) proc.stdin.write(`${JSON.stringify(m)}\n`); };
  const request = (method, params, ms = 60_000) => new Promise((resolve, reject) => {
    const n = ++seq, timer = setTimeout(() => { waiting.delete(n); reject(new Error(`no answer to ${method}`)); }, ms);
    waiting.set(n, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    write({ id: n, method, params });
  });
  const tell = (type, text, failed = false) => onMessage({ type, text, ...(failed ? { failed } : {}) });
  const steps = createSteps(); let model;
  const written = new Set();        // files this session has changed: a command naming one shows it (scriptsIn)
  const noteWritten = (changes) => { for (const c of changes || []) { if (typeof c?.path === 'string') written.add(c.path); if (typeof c?.kind?.move_path === 'string') written.add(c.kind.move_path); } };
  const reviewer = auto ? 'auto_review' : 'user', answered = new Map();        // answered: item id → who let it through, for the activity log

  // ---- questions
  function next() {
    if (shown || !asks.length) return;
    shown = asks[0]; onMessage({ type: 'ask', id: shown.id, text: shown.text });
  }
  function settle(a, result) {        // result: what Codex gets; nothing when it closed the question itself
    asks = asks.filter((x) => x !== a);
    if (result) write({ id: a.rpc, result });
    if (a.p.itemId) steps.answer(a.p.itemId);
    if (result && a.p.itemId) answered.set(a.p.itemId, result === a.yes ? 'you' : 'refused');
    if (shown === a) { shown = null; onMessage({ type: 'ask_closed', id: a.id }); }
  }
  const settleAll = () => { const all = asks; asks = []; for (const a of all) settle(a, a.stop); };
  function asked({ id: rpc, method, params: p }) {
    if (method === 'item/tool/requestUserInput') {            // needs words, not a yes: it is shown, and answered with "nothing"
      tell('progress', seen(`Codex asks: ${(p.questions || []).map((q) => `${q.question}${q.options?.length ? ` (${q.options.map((o) => o.label).join(' / ')})` : ''}`).join('\n')}`));
      return write({ id: rpc, result: { answers: {} } });
    }
    let a = null; try { a = readAsk(method, p, items.get(`${p.threadId} ${p.itemId}`), { cwd, hands, written }); } catch { log(`codex: can't read ${method}`); }
    if (!a) {
      log(`codex: refused ${method}`); write({ id: rpc, error: { code: -32601, message: 'not supported by this client' } });
      return /requestApproval$/.test(method) ? tell('progress', "Codex asked for something Orbit doesn't know, so the answer was no.") : undefined;
    }
    if (!turn || turn.stopping) return write({ id: rpc, result: a.stop });   // a question with no live turn is a no
    if (a.twice) return write({ id: rpc, result: a.yes });
    if (!a.text) { write({ id: rpc, result: a.no }); return tell('progress', a.text === null && a.why ? `Codex asked ${a.why}. Orbit can't show you what exactly, so the answer was no.` : 'Codex asked for more than can be shown whole, so the answer was no.'); }
    asks.push({ ...a, rpc, method, p, id: `codex-${randomUUID()}`, snap: snapOf(method, p, items.get(`${p.threadId} ${p.itemId}`)) }); if (p.itemId) steps.ask(p.itemId); next();
  }

  const snapOf = (method, p, item) => { try { return JSON.stringify([method, p, item]); } catch { return ''; } };   // the whole ask, not only the part that fits on screen
  // What a question is about has changed while it was open: it is asked anew, so that the person allows what they have read.
  function again(k) {
    for (const a of asks.filter((x) => `${x.p.threadId} ${x.p.itemId}` === k)) {
      const now = readAsk(a.method, a.p, items.get(k), { cwd, hands, written }), snap = snapOf(a.method, a.p, items.get(k));
      if (String(now?.text) === String(a.text) && snap === a.snap) continue;
      const at = asks.indexOf(a); settle(a); if (now?.text) asks.splice(at, 0, { ...a, ...now, snap, id: `codex-${randomUUID()}` }); else write({ id: a.rpc, result: a.no }); next();
    }
  }

  // ---- turns
  const input = (texts) => [{ type: 'text', text: texts.join('\n\n'), text_elements: [] }];
  function begin(texts) {
    const t = turn = { id: null, held: null, stopping: false, early: [], over: false };
    request('turn/start', { threadId: thread, input: input(texts), approvalsReviewer: reviewer, ...tighter })
      .then((r) => started(t, r.turn.id), (e) => finish(t, trouble(e), true));
  }
  function started(t, turnId) {
    if (t.over || t.id) return;
    t.id = turnId; id = thread;       // from here on there is something to resume
    if (t.stopping) interrupt(t); else if (t.early.length) steer(t, t.early.splice(0));
  }
  function steer(t, texts) {
    request('turn/steer', { threadId: thread, expectedTurnId: t.id, input: input(texts) }).catch(() => {      // it had just ended, or can't be added to
      if (t.stopping || !up) return tell('status', "Your last message didn't reach Codex. Send it again if you still want it.");
      later.push(...texts); if (!turn) begin(later.splice(0));
    });
  }
  function interrupt(t) { request('turn/interrupt', { threadId: thread, turnId: t.id }).catch(() => {}); }
  function stop() {
    const t = turn; if (!t) return false;
    if (t.stopping) return true;
    t.stopping = true; t.lost = t.early.length + later.length; t.early = []; later = [];
    settleAll(); tell('status', 'Stopping');
    if (t.id) interrupt(t);
    // Stop has to stop: a Codex that doesn't hear it is ended.
    t.timer = setTimeout(() => { if (!t.over) end("Codex didn't stop when asked, so I closed it."); }, stopMs);
    return true;
  }
  const lay = (t) => { if (t.held) { tell('progress', t.held); t.held = null; } };      // it wasn't the last word after all
  function finish(t, text, failed = false) {
    if (t.over) return;
    t.over = true; clearTimeout(t.timer); if (turn === t) turn = null;
    settleAll(); items.clear(); steps.clear();
    tell('reply', text, failed);
    if (up && later.length) begin(later.splice(0));
  }

  // ---- what Codex tells us
  function heard({ method, params: p }) {
    if (method === 'serverRequest/resolved') { const a = asks.find((x) => x.rpc === p.requestId); if (a) { settle(a); next(); } return; }
    if (method === 'item/started' || method === 'item/completed') { const k = `${p.threadId} ${p.item.id}`; if (method === 'item/started') items.set(k, p.item); else items.delete(k); if (p.item?.type === 'fileChange') noteWritten(p.item.changes); }
    if (method === 'item/fileChange/patchUpdated') { const i = items.get(`${p.threadId} ${p.itemId}`); if (i) { i.changes = p.changes; again(`${p.threadId} ${p.itemId}`); } noteWritten(p.changes); }
    if (method === 'item/started') again(`${p.threadId} ${p.item.id}`);
    if (method === 'mcpServer/startupStatus/updated' && p.name === HANDS && p.status === 'failed' && hands) return tell('progress', "Codex couldn't start fastagent, so it can't use your screen or browser in this session.");
    if (p?.threadId !== thread) return;                       // a helper agent's own thread: only its questions are for the person
    if (method === 'turn/started') { turn ??= { id: null, held: null, stopping: false, early: [], over: false }; return started(turn, p.turn.id); }
    const t = turn; if (!t) return;
    if (method === 'item/started') steps.begin(p.item.id);
    if (method === 'item/completed' && /^(commandExecution|fileChange|mcpToolCall)$/.test(p.item.type)) {
      onMessage({ type: 'did', what: p.item.type === 'commandExecution' ? `Running ${inner(p.item.command)}` : statusOf(p.item), tool: p.item.type === 'mcpToolCall' ? p.item.tool : p.item.type, ...ending(p.item), ...steps.end(p.item.id), by: p.item.status === 'declined' ? 'refused' : answered.get(p.item.id) ?? (auto ? 'auto' : 'rule') }); answered.delete(p.item.id);
    }
    if (method === 'item/started') { const s = statusOf(p.item); if (s) { lay(t); if (!t.stopping) tell('status', s); } }
    else if (method === 'item/completed' && p.item.type === 'agentMessage') {
      const said = [p.item.text, ...(p.item.questions || []).map((q) => `${q.title}${q.options?.length ? ` (${q.options.join(' / ')})` : ''}`)].filter(Boolean).join('\n');
      lay(t); if (said) { if (p.item.phase === 'commentary') tell('progress', said); else t.held = said; }
    } else if (method === 'error' && p.willRetry && !t.stopping) tell('status', "Codex's connection is having trouble; it is trying again");
    else if (method === 'turn/completed' && (!t.id || p.turn.id === t.id)) {
      const how = p.turn.status, last = t.held;
      if (how === 'completed') return finish(t, t.stopping ? `Stopped.${t.lost ? ' What you typed last did not reach Codex.' : ''}` : last || 'Codex finished without saying anything.');
      lay(t);
      finish(t, how === 'interrupted' ? `${t.stopping ? 'Stopped.' : 'Codex was interrupted before it finished.'}${t.lost ? ' What you typed last did not reach Codex.' : ''}` : trouble(p.turn.error), how !== 'interrupted');
    }
  }
  function read(m) {
    if (m.method) return 'id' in m ? asked(m) : heard(m);
    const w = waiting.get(m.id); if (!w) return;
    waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message || 'error')) : w.resolve(m.result);
  }

  // ---- beginning and end
  const kill = (sig) => { try { POSIX ? process.kill(-proc.pid, sig) : proc.kill(sig); } catch {} };
  const atExit = () => kill('SIGTERM');
  // The one way out, for close(), a failed start and a Codex that dies. `why`: words for the person, or nothing.
  function end(why) {
    if (ended) return; ended = true; process.off('exit', atExit);
    const t = turn; up = false; later = [];
    if (t) finish(t, why || 'The session was closed.'); else settleAll();
    for (const w of waiting.values()) w.reject(new Error('closed')); waiting.clear();
    onChange(false);
    if (why && !t) tell('status', why);                       // after onChange: the panel drops its status when a harness goes
    if (!proc?.pid) return gone();
    proc.stdin.end();                                         // Codex goes by itself then, and takes its commands and MCP servers along
    const soon = setTimeout(() => kill('SIGTERM'), 1500), now = setTimeout(() => kill('SIGKILL'), 4000);
    exited.then(() => { clearTimeout(soon); clearTimeout(now); });
  }

  async function start() {
    const r = (method, params) => request(method, params, startMs);
    await r('initialize', { clientInfo: { name: 'orbit_baby', title: 'Orbit Baby', version: '1' }, capabilities: null });
    write({ method: 'initialized' });
    const who = await r('account/read', {});
    if (!who.account && who.requiresOpenaiAuth) return end(SIGN_IN);
    const set = { cwd, approvalsReviewer: reviewer, ...(hands ? { config: { [`mcp_servers.${HANDS}`]: { command: hands.command, args: hands.args || [], tool_timeout_sec: HANDS_WAIT_S, startup_timeout_sec: 30,
      env: Object.fromEntries(Object.entries(hands.env || {}).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])), env_vars: SCREEN.filter((k) => env[k] && !(k in (hands.env || {}))) } } } : {}) };
    let s;
    if (resume) { try { s = await r('thread/resume', { threadId: resume, excludeTurns: true, ...set }); } catch (e) { log(`codex: resume failed: ${e.message}`); return end("Codex couldn't open that earlier session: it is gone, or open somewhere else. Start a new one instead."); } }
    else s = await r('thread/start', set);
    if (typeof s?.model === 'string') model = s.model;
    if (ended) return;
    thread = s.thread.id;
    if (s.approvalPolicy === 'never') tighter.approvalPolicy = 'on-request';
    if (!['readOnly', 'workspaceWrite'].includes(s.sandbox?.type)) tighter.sandboxPolicy = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    up = true; onChange(true);
  }

  let folder = false; try { folder = statSync(cwd).isDirectory(); } catch {}
  if (!folder) queueMicrotask(() => end(`The folder ${cwd} isn't there, so Codex can't work in it.`));
  else {
    // Without Orbit's own variables: a command Codex runs must not find what it takes to answer Orbit's questions.
    proc = spawn(command, args, { cwd, env: Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('ORBIT_'))), stdio: ['pipe', 'pipe', 'pipe'], detached: POSIX, windowsHide: true });
    let buf = '';
    proc.stdout.setEncoding('utf8').on('data', (d) => {
      if (ended) { buf = ''; return; }              // dead session: its output is dropped, never retained
      const lines = d.split('\n'); lines[0] = buf + lines[0]; buf = lines.pop();
      if (buf.length > MAX_LINE || lines.some((l) => l.length > MAX_LINE)) { buf = ''; return end('Codex sent something too large to read, so I closed it.'); }
      for (const l of lines) {
        let m; try { m = JSON.parse(l); } catch { continue; }
        if (ended || !m || typeof m !== 'object') continue;
        // A line in a shape we don't know must not take Orbit's server down; a question in one is a no.
        try { read(m); } catch (e) { log(`codex: can't read ${m.method || 'an answer'} (${e.name})`); if (m.method && m.id !== undefined) write({ id: m.id, error: { code: -32602, message: 'invalid params' } }); }
      }
    });
    proc.stderr.on('data', (d) => log(`codex wrote ${d.length} bytes to its error output`));      // not what: it can hold what was typed
    proc.stdin.on('error', () => {});
    proc.on('error', (e) => { log(`codex: ${e.code}`); end(e.code === 'ENOENT' ? INSTALL : `Codex can't be started (${e.code}).`); gone(); });
    proc.on('exit', (code, sig) => {
      log(`codex exited (${sig || code})`); process.off('exit', atExit); kill('SIGTERM');          // what is left of its group
      end('Codex stopped working. Start it again to go on.'); gone();
    });
    process.once('exit', atExit);
    start().catch((e) => { log(`codex: start failed: ${e.message}`); end("Codex didn't start as expected. Try `codex update` in a terminal, then try again."); });
  }

  return {
    get up() { return up; },
    get id() { return id; },
    get model() { return model; },
    say(text) {
      text = String(text ?? ''); if (!up || !text.trim()) return false;
      if (!turn) begin([text]);
      else if (turn.stopping) later.push(text);               // said after Stop: it is for the next turn
      else if (turn.id) steer(turn, [text]);
      else turn.early.push(text);
      return true;
    },
    send(m) {
      if (!up) return false;
      if (m?.type === 'stop') return stop();
      if (m?.type !== 'answer' || !shown || m.id !== shown.id) return false;
      const a = shown; settle(a, m.allow === true ? a.yes : a.no); next(); return true;
    },
    close() { end(); return exited; },
  };
}
