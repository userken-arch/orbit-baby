// harness/index.mjs — who is behind the orb: which harness, in which folder, and one turn with it (README.md here has the contract).
import net from 'node:net';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createClaude, findClaude } from './claude.mjs';
import { createCodex } from './codex.mjs';
import { summary } from './log.mjs';
import { AGENTS, createAcp } from './acp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), WIN = process.platform === 'win32';
// The whole path, from PATH's absolute entries only: a program named like it in the harness's folder must not be run instead.
export function onPath(name, { env = process.env, home = homedir() } = {}) {
  for (const d of [...(env.PATH || env.Path || '').split(delimiter).filter(isAbsolute), join(home, '.local', 'bin')]) for (const f of WIN ? [`${name}.exe`, `${name}.cmd`] : [name]) {
    const p = join(d, f); try { accessSync(p, constants.X_OK); if (statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
const HARNESSES = {
  claude: { name: 'Claude Code', find: (o) => findClaude(o), make: (o, claude) => createClaude({ ...o, claude }) },
  codex: { name: 'Codex', find: (o) => onPath('codex', o), make: (o, command) => createCodex({ ...o, command }) },
  ...Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, { name: a.name, find: (o) => onPath(a.command, o), make: (o, command) => createAcp({ ...o, agent: id, command }) }])),
};
export const nameOf = (use) => (Object.hasOwn(HARNESSES, use) ? HARNESSES[use].name : null);
export const installed = (o) => Object.entries(HARNESSES).filter(([, h]) => h.find(o)).map(([id, h]) => ({ id, name: h.name }));

// ------------------------------------------------------------------ the person's choice, in ~/.config/orbit-baby/brain.json
const file = (env, home) => join(env.XDG_CONFIG_HOME || join(home, '.config'), 'orbit-baby', 'brain.json');
// Auto: the agent's own safety check decides instead of the person. Only for agents that have one; kept for each agent.
export const CAN_AUTO = ['claude', 'codex'];
export function autos({ env = process.env, home = homedir() } = {}) {
  try { const a = JSON.parse(readFileSync(file(env, home), 'utf8')).autos; return Array.isArray(a) ? a.filter((x) => CAN_AUTO.includes(x)) : []; } catch { return []; }
}
// → { use, folder, auto }, or null: Orbit's own loop, with the person's key.
export function chosen({ env = process.env, home = homedir() } = {}) {
  try { const c = JSON.parse(readFileSync(file(env, home), 'utf8')); return nameOf(c?.use) && isAbsolute(c.folder || '') ? { use: c.use, folder: c.folder, ...(autos({ env, home }).includes(c.use) ? { auto: true } : {}) } : null; } catch { return null; }
}
export function choose({ use, folder = '', auto } = {}, { env = process.env, home = homedir() } = {}) {
  const kept = new Set(autos({ env, home })); if (CAN_AUTO.includes(use) && typeof auto === 'boolean') kept[auto ? 'add' : 'delete'](use);
  const also = kept.size ? { autos: [...kept] } : {};
  const f = file(env, home), keep = (o) => { mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); const part = `${f}.${randomBytes(4).toString('hex')}`; writeFileSync(part, JSON.stringify(o, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(part, f); return o; };
  if (use === 'key') return keep({ use, ...also });
  if (!nameOf(use)) throw new Error("Orbit doesn't know that one.");
  if (!HARNESSES[use].find({ env, home })) throw new Error(`${nameOf(use)} isn't installed on this computer.`);
  folder = String(folder).trim().replace(/^~(?=$|[\\/])/, home);
  if (!folder) throw new Error(`Which folder should ${nameOf(use)} work in? For example ~/Projects/my-app.`);
  if (!isAbsolute(folder)) throw new Error('Give the whole path of the folder, from / or ~ on.');
  let real; try { real = realpathSync(folder); if (!statSync(real).isDirectory()) throw 0; } catch { throw new Error(`There is no folder ${folder}.`); }
  return keep({ use, folder: real, ...also });
}

// ------------------------------------------------------------------ Orbit's hands, as an MCP server for the harness
export function serveHands(line, hands, { allowed }) {
  const calls = new Map(); let buf = '';       // id → Set<AbortController>: ids may repeat, and every one of them is stopped
  const out = (m) => { if (line.writable) line.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); };
  async function answer({ id, method, params: p = {} }) {
    if (method === 'initialize') { const c = await hands.connect(); return { protocolVersion: p.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fastagent', version: '1' }, instructions: c.instructions }; }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: (await hands.connect()).tools };
    if (method !== 'tools/call') throw Object.assign(new Error('Method not found'), { code: -32601 });
    const said = (text, outcome) => ({ content: [{ type: 'text', text }], isError: true, ...(outcome ? { structuredContent: { outcome } } : {}) });
    // Only while a turn of the person's runs: nothing moves on the screen after Stop, or by itself.
    if (!allowed()) return said('Not done: the person has stopped this, or asked for nothing just now.', 'cancelled');
    const ctrl = new AbortController(), mine = calls.get(id) || new Set(); mine.add(ctrl); calls.set(id, mine);   // from here on Stop reaches it, also while fastagent is still starting
    try {
      const { tools } = await hands.connect(); if (ctrl.signal.aborted || !allowed()) return said('Stopped.', 'cancelled');
      if (!tools.some((t) => t.name === p.name)) return said('There is no such tool.');
      const r = await hands.call(p.name, p.arguments || {}, { signal: ctrl.signal });
      return { content: [...(r.text || !r.images.length ? [{ type: 'text', text: r.text || 'Done.' }] : []), ...r.images.map((i) => ({ type: 'image', ...i }))], ...(r.ok ? {} : { isError: true }), ...(r.outcome ? { structuredContent: { outcome: r.outcome } } : {}) };
    } catch (e) { return said(ctrl.signal.aborted ? 'Stopped.' : e.message, ctrl.signal.aborted ? 'cancelled' : null); }
    finally { mine.delete(ctrl); if (!mine.size && calls.get(id) === mine) calls.delete(id); }
  }
  line.setEncoding('utf8').on('error', () => {}).on('close', () => stop()).on('data', (d) => {
    buf += d; let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, nl); buf = buf.slice(nl + 1); let m; try { m = JSON.parse(l); } catch { continue; }
      if (!m || typeof m !== 'object') continue;
      if (m.method === 'notifications/cancelled') for (const c of calls.get(m.params?.requestId) || []) c.abort();
      else if (m.method && m.id !== undefined) answer(m).then((result) => out({ id: m.id, result }), (e) => out({ id: m.id, error: { code: e.code || -32603, message: e.message } }));
    }
  });
  function stop() { for (const set of calls.values()) for (const c of set) c.abort(); }
  return { stop };
}

// ------------------------------------------------------------------ one harness at a time, and one turn at a time
// One Turn object owns a turn: its state ('starting' → 'running' → 'stopping' → 'settled'), its
// questions, its timers and its session. One Session object owns an agent and its door. Anything
// arriving from a session or a turn that is no longer the live one is refused, never routed on.
export function createBrain({ hands, make = (use, o) => { const found = HARNESSES[use].find(); if (!found) throw new Error(`${nameOf(use)} isn't installed any more, or isn't on Orbit's PATH.`); return HARNESSES[use].make(o, found); }, startMs = 90_000, stopMs = 15_000, log = () => {}, record = () => {} }) {
  let session = null, key = '', active = null, leaving = false;   // session: { agent, key, door, dead, words, ending }

  // Each session has a way in of its own, closed with it: what is left of an old one can't use the hands in the next one's turn.
  async function openDoor(mine) {
    const dir = WIN ? null : mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'orbit-baby-bridge-')), path = WIN ? `\\\\.\\pipe\\orbit-baby-${randomBytes(16).toString('hex')}` : join(dir, 'hands.sock');
    const lines = new Map(); let open = true, closed = false;
    const server = net.createServer((c) => { if (!open) return c.destroy(); lines.set(c, serveHands(c, hands, { allowed: () => open && session === mine && active?.session === mine && (active.state === 'starting' || active.state === 'running') })); c.on('close', () => lines.delete(c)); });
    const gone = () => { if (dir) rmSync(dir, { recursive: true, force: true }); }; process.once('exit', gone);
    const discard = () => { try { server.close(); } catch {} process.off('exit', gone); gone(); };
    try { await new Promise((ok, no) => server.once('error', no).listen(path, ok)); if (!WIN) chmodSync(path, 0o600); }
    catch (e) { discard(); throw e; }
    server.unref();
    return { path, stop() { for (const s of lines.values()) s.stop(); }, close() { if (closed) return; closed = true; open = false; for (const [c, s] of lines) { s.stop(); c.destroy(); } discard(); } };
  }

  // ---- ending a session: marked dead and unslotted first, so nothing it says late can land anywhere
  function endSession(mine) {
    if (!mine) return Promise.resolve();
    if (mine.ending) return mine.ending;
    mine.dead = true;
    if (session === mine) session = null;
    if (key === mine.key) key = '';
    mine.door?.close(); mine.door = null;
    const agent = mine.agent; mine.agent = null;
    mine.ending = (async () => { if (!agent?.close) return; let t; try { await Promise.race([Promise.resolve().then(() => agent.close()), new Promise((r) => { t = setTimeout(r, stopMs); })]); } catch {} finally { clearTimeout(t); } })();
    return mine.ending;
  }

  // ---- questions: the harness's and fastagent's, one after the other. Each entry is settled exactly once.
  function show(t) {
    const next = t.questions[0] || null;
    if (next === t.shown) return;
    t.shown = next;
    try { t.send({ type: 'question', question: next ? { id: next.id, text: next.text, who: next.who } : null }); } catch {}
  }
  function settleQuestion(t, q, allow, { notify = true, emit = true } = {}) {
    if (!q || q.settled) return { settled: false, took: false };
    q.settled = true;
    const at = t.questions.indexOf(q); if (at >= 0) t.questions.splice(at, 1);
    if (t.handsQ === q) t.handsQ = null;
    let took = true;
    if (notify) { try { took = q.say(allow === true); } catch { took = false; } }
    if (emit) show(t);
    return { settled: true, took };
  }
  const denyAll = (t, emit = true) => { for (const q of [...t.questions]) settleQuestion(t, q, false, { emit: false }); if (emit) show(t); };
  const denyStray = (sendAnswer, id) => { try { sendAnswer({ type: 'answer', id, allow: false }); } catch {} };
  function fromHands(t, q) {
    if (active !== t || t.state === 'settled') { if (q) { try { hands.answer(q.id, false); } catch {} } return; }
    if (!q) { if (t.handsQ) settleQuestion(t, t.handsQ, false, { notify: false }); return; }   // fastagent closed it itself: no answer is owed
    if (t.state === 'stopping') { try { hands.answer(q.id, false); } catch {} return; }
    // Replaced: the old waiter gets its no, not silence. The same question told again is answered nothing: a no would answer this one.
    if (t.handsQ) settleQuestion(t, t.handsQ, false, { emit: false, notify: t.handsQ.id !== `hands:${q.id}` });
    const entry = { id: `hands:${q.id}`, text: q.text, who: undefined, settled: false, say: (allow) => { try { return hands.answer(q.id, allow === true); } catch { return false; } } };
    t.handsQ = entry; t.questions.push(entry); show(t);
  }

  // ---- a turn settling, and Stop
  function settleTurn(t, result) {
    if (t.state === 'settled') return;
    t.state = 'settled'; clearTimeout(t.startTimer); clearTimeout(t.stopTimer); t.startTimer = t.stopTimer = null; t.startSettle = null;
    t.resolve(result);
  }
  function onStop(t) {
    if (t.state === 'settled' || t.state === 'stopping') return;
    const was = t.state; t.state = 'stopping';
    denyAll(t);
    t.session?.door?.stop();
    if (was === 'starting' && t.startSettle) { t.startSettle('Stopped.'); return; }              // still starting: begin() owns the cleanup
    const s = t.session;
    let heard = false;
    try { heard = !!s && !s.dead && !!s.agent?.up && !!s.agent.send({ type: 'stop' }); } catch { heard = false; }
    if (!heard) { if (s) void endSession(s); return settleTurn(t, { undone: 'Stopped.' }); }
    t.stopTimer = setTimeout(() => { const mine = t.session; void endSession(mine); settleTurn(t, { undone: 'Stopped.' }); }, stopMs);
  }

  // ---- what the harness says. `mine` is its session: a dead or replaced session says nothing to anyone.
  function hear(mine, m) {
    if (!m || typeof m !== 'object' || mine.dead || session !== mine) return;
    const t = active;
    if (m.type === 'status' && !mine.agent?.up) mine.words = String(m.text ?? '');
    if (!t || t.session !== mine || t.state === 'settled') {
      if (m.type === 'ask' && session === mine && !mine.dead) denyStray((a) => mine.agent?.send(a), m.id);
      return;
    }
    if (m.type === 'ask') {
      if (t.state === 'stopping') return denyStray((a) => mine.agent.send(a), m.id);
      t.questions.push({ id: `brain:${m.id}`, text: m.text, who: nameOf(t.use), settled: false,
        say: (allow) => { if (mine.dead || session !== mine) return false; try { return mine.agent.send({ type: 'answer', id: m.id, allow: allow === true }); } catch { return false; } } });
      show(t);
    }
    else if (m.type === 'did') { const e = { agent: nameOf(t.use), mode: t.auto ? 'auto' : 'ask', what: m.what, by: m.by }; t.done.push(e); try { record(e); } catch {} }
    else if (m.type === 'ask_closed') { const q = t.questions.find((x) => x.id === `brain:${m.id}` && !x.settled); if (q) settleQuestion(t, q, false, { notify: false }); }
    else if (m.type === 'reply') {
      if (t.state === 'running') settleTurn(t, { text: t.auto && t.done.some((e) => e.by === 'auto' || e.by === 'rule') ? `${m.text}\n\n${summary(t.done)}. Type /log to see them.` : m.text });
      else if (t.state === 'stopping') settleTurn(t, { undone: 'Stopped.' });
      // in 'starting' nothing was dispatched yet: a reply now belongs to no turn of ours
    }
    else if ((m.type === 'status' || m.type === 'progress') && t.state !== 'stopping')
      try { t.send({ type: 'step', label: `${t.auto ? 'Auto · ' : ''}${String(m.text ?? '').replace(/\s+/g, ' ')}`.slice(0, 200) }); } catch {}
  }
  function changed(mine, up) {
    if (mine.dead || session !== mine) return;
    const t = active;
    if (up) { if (t?.session === mine && t.state === 'starting') t.startSettle?.(null); return; }
    setImmediate(() => {                                  // a status saying why may follow onChange(false) in the same breath
      if (mine.dead || session !== mine || active !== t || !t) return;
      if (t.startSettle) t.startSettle(mine.words || `${nameOf(t.use)} didn't start.`);
      else if (t.state === 'running') settleTurn(t, { undone: mine.words || `${nameOf(t.use)} stopped working.` });
      else if (t.state === 'stopping') settleTurn(t, { undone: 'Stopped.' });
    });
  }

  async function begin(t, use, folder, resume, auto) {
    const mine = { agent: null, key: JSON.stringify([use, folder, auto]), door: null, dead: false, words: '', ending: null };
    let settle; const ready = new Promise((ok) => { settle = ok; });
    let stopNo; const stopping = new Promise((_, no) => { stopNo = no; }); stopping.catch(() => {});     // also when nothing is waiting on it
    t.startSettle = (v) => { const s = t.startSettle; if (!s) return; t.startSettle = null; settle(v); stopNo?.(new Error(v || 'Stopped.')); };
    t.startTimer = setTimeout(() => t.startSettle?.(`${nameOf(use)} took too long to start.`), startMs);
    let withHands = null;
    try {
      const hc = hands.connect(); hc.catch(() => {});          // a late resolve/reject must not leak or start anything
      await Promise.race([hc, stopping]);
      if (t.state === 'stopping') throw new Error('Stopped.');
      mine.door = await openDoor(mine);
      withHands = { command: process.execPath, args: [join(HERE, 'bridge.mjs'), mine.door.path], env: {}, asks: true };
    } catch (e) {
      mine.door?.close(); mine.door = null;
      if (t.state === 'stopping') { clearTimeout(t.startTimer); t.startTimer = null; t.startSettle = null; mine.dead = true; throw new Error('Stopped.'); }
      log(`no hands: ${e.message}`); try { t.send({ type: 'step', label: "Without fastagent, so it can't use your screen" }); } catch {}
    }
    if (t.state === 'stopping') { clearTimeout(t.startTimer); t.startTimer = null; t.startSettle = null; mine.dead = true; mine.door?.close(); throw new Error('Stopped.'); }
    try {
      mine.agent = make(use, { auto, cwd: folder, resume, log, hands: withHands,
        onMessage: (m) => hear(mine, m), onChange: (up) => changed(mine, up) });
    } catch (e) {                                  // the door was opened for this session only: it goes with the failure
      clearTimeout(t.startTimer); t.startTimer = null; t.startSettle = null;
      mine.dead = true; mine.door?.close(); mine.door = null;
      if (session === mine) session = null;
      throw e;
    }
    session = mine; t.session = mine;
    const wrong = await ready; clearTimeout(t.startTimer); t.startTimer = null;
    if (wrong) { const ended = endSession(mine); if (t.state !== 'stopping') await ended; throw new Error(wrong); }
    if (t.state === 'stopping') throw new Error('Stopped.');
  }

  return {
    // → { text } or { undone }. `send` gets step and question events; aborting `signal` is Stop.
    async turn({ use, folder, auto = false, text, fresh = false, send, signal }) {
      if (active) throw new Error('One thing at a time.');
      let resolve; const over = new Promise((ok) => { resolve = ok; });
      const t = active = { use, auto, done: [], send, state: 'starting', questions: [], shown: undefined, handsQ: null, session: null,
        startSettle: null, startTimer: null, stopTimer: null, resolve };
      const stop = () => onStop(t);
      hands.listen((q) => fromHands(t, q)); signal?.addEventListener('abort', stop, { once: true });
      try {
        if (signal?.aborted) return { undone: 'Stopped.' };
        const want = JSON.stringify([use, folder, auto]);
        if (session && (fresh || key !== want)) await Promise.race([endSession(session), over]);      // Stop doesn't wait for a slow close
        if (!session?.agent?.up) {
          const back = session && key === want && !fresh ? session.agent?.id : null;
          if (session) await Promise.race([endSession(session), over]);
          if (t.state !== 'starting') return await over;          // Stop came while the old one was closing: nothing new is started
          try { send({ type: 'step', label: `Starting ${nameOf(use)}` }); } catch {}
          await begin(t, use, folder, back || undefined, auto);
          key = want;
        } else t.session = session;
        if (t.state === 'settled') return await over;
        if (t.state === 'stopping') return { undone: 'Stopped.' };
        t.state = 'running';                        // dispatched from here: its reply is this turn's
        let said = false;
        try { said = !!t.session?.agent?.say(text); } catch { said = false; }
        if (!said) return { undone: `${nameOf(use)} couldn't take that just now. Try again.` };
        return await over;
      } catch (e) { return { undone: e?.message || String(e) }; }
      finally {
        clearTimeout(t.startTimer); clearTimeout(t.stopTimer);
        signal?.removeEventListener('abort', stop);
        t.state = 'settled';
        denyAll(t, false);
        try { t.session?.door?.stop(); } catch {}
        hands.listen(null);
        if (active === t) active = null;
        if (leaving) { leaving = false; await endSession(t.session); }
      }
    },
    // The person's own Allow / Don't, for the question on the orb and no other.
    answer(id, allow) {
      const t = active;
      if (!t || (t.state !== 'starting' && t.state !== 'running') || typeof allow !== 'boolean') return false;
      const q = t.questions[0];
      if (!q || q.settled || q.id !== id) return false;
      return settleQuestion(t, q, allow).took !== false;
    },
    // Someone else answers from now on: the session ends, after the turn that may still be running.
    async leave() { if (active) leaving = true; else await endSession(session); },
    async close() {
      const t = active;
      if (t && t.state === 'starting' && t.startSettle) t.startSettle('Stopped.');
      else if (t && t.state !== 'settled') { denyAll(t, false); settleTurn(t, { undone: 'Stopped.' }); }
      await endSession(session);
    },
  };
}
