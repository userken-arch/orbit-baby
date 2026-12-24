// harness/index.mjs — who is behind the orb: which harness, in which folder, and one turn with it (README.md here has the contract).
import net from 'node:net';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createClaude, findClaude } from './claude.mjs';
import { createCodex } from './codex.mjs';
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
// → { use, folder }, or null: Orbit's own loop, with the person's key.
export function chosen({ env = process.env, home = homedir() } = {}) {
  try { const c = JSON.parse(readFileSync(file(env, home), 'utf8')); return nameOf(c?.use) && isAbsolute(c.folder || '') ? { use: c.use, folder: c.folder } : null; } catch { return null; }
}
export function choose({ use, folder = '' } = {}, { env = process.env, home = homedir() } = {}) {
  const f = file(env, home), keep = (o) => { mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); const part = `${f}.${randomBytes(4).toString('hex')}`; writeFileSync(part, JSON.stringify(o, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(part, f); return o; };
  if (use === 'key') return keep({ use });
  if (!nameOf(use)) throw new Error("Orbit doesn't know that one.");
  if (!HARNESSES[use].find({ env, home })) throw new Error(`${nameOf(use)} isn't installed on this computer.`);
  folder = String(folder).trim().replace(/^~(?=$|[\\/])/, home);
  if (!folder) throw new Error(`Which folder should ${nameOf(use)} work in? For example ~/Projects/my-app.`);
  if (!isAbsolute(folder)) throw new Error('Give the whole path of the folder, from / or ~ on.');
  let real; try { real = realpathSync(folder); if (!statSync(real).isDirectory()) throw 0; } catch { throw new Error(`There is no folder ${folder}.`); }
  return keep({ use, folder: real });
}

// ------------------------------------------------------------------ Orbit's hands, as an MCP server for the harness
export function serveHands(line, hands, { allowed }) {
  const calls = new Map(); let buf = '';
  const out = (m) => { if (line.writable) line.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); };
  async function answer({ id, method, params: p = {} }) {
    if (method === 'initialize') { const c = await hands.connect(); return { protocolVersion: p.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fastagent', version: '1' }, instructions: c.instructions }; }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: (await hands.connect()).tools };
    if (method !== 'tools/call') throw Object.assign(new Error('Method not found'), { code: -32601 });
    const said = (text, outcome) => ({ content: [{ type: 'text', text }], isError: true, ...(outcome ? { structuredContent: { outcome } } : {}) });
    // Only while a turn of the person's runs: nothing moves on the screen after Stop, or by itself.
    if (!allowed()) return said('Not done: the person has stopped this, or asked for nothing just now.', 'cancelled');
    const ctrl = new AbortController(); calls.set(id, ctrl);         // from here on Stop reaches it, also while fastagent is still starting
    try {
      const { tools } = await hands.connect(); if (ctrl.signal.aborted || !allowed()) return said('Stopped.', 'cancelled');
      if (!tools.some((t) => t.name === p.name)) return said('There is no such tool.');
      const r = await hands.call(p.name, p.arguments || {}, { signal: ctrl.signal });
      return { content: [...(r.text || !r.images.length ? [{ type: 'text', text: r.text || 'Done.' }] : []), ...r.images.map((i) => ({ type: 'image', ...i }))], ...(r.ok ? {} : { isError: true }), ...(r.outcome ? { structuredContent: { outcome: r.outcome } } : {}) };
    } catch (e) { return said(ctrl.signal.aborted ? 'Stopped.' : e.message, ctrl.signal.aborted ? 'cancelled' : null); } finally { calls.delete(id); }
  }
  line.setEncoding('utf8').on('error', () => {}).on('close', () => stop()).on('data', (d) => {
    buf += d; let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, nl); buf = buf.slice(nl + 1); let m; try { m = JSON.parse(l); } catch { continue; }
      if (m?.method === 'notifications/cancelled') calls.get(m.params?.requestId)?.abort();
      else if (m?.method && m.id !== undefined) answer(m).then((result) => out({ id: m.id, result }), (e) => out({ id: m.id, error: { code: e.code || -32603, message: e.message } }));
    }
  });
  function stop() { for (const c of calls.values()) c.abort(); }
  return { stop };
}

// ------------------------------------------------------------------ one harness at a time, and one turn at a time
export function createBrain({ hands, make = (use, o) => { const found = HARNESSES[use].find(); if (!found) throw new Error(`${nameOf(use)} isn't installed any more, or isn't on Orbit's PATH.`); return HARNESSES[use].make(o, found); }, startMs = 90_000, stopMs = 15_000, log = () => {} }) {
  let h = null, key = '', door = null, turn = null, leaving = false;         // turn: { send, stopping, done, questions }

  // Each session has a way in of its own, closed with it: what is left of an old one can't use the hands in the next one's turn.
  async function openDoor() {
    const dir = WIN ? null : mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'orbit-baby-bridge-')), path = WIN ? `\\\\.\\pipe\\orbit-baby-${randomBytes(16).toString('hex')}` : join(dir, 'hands.sock');
    const lines = new Map(), mine = {}; let open = true;
    const server = net.createServer((c) => { if (!open) return c.destroy(); lines.set(c, serveHands(c, hands, { allowed: () => open && door === mine && !!turn && !turn.stopping })); c.on('close', () => lines.delete(c)); });
    const gone = () => { if (dir) rmSync(dir, { recursive: true, force: true }); }; process.once('exit', gone);
    await new Promise((ok, no) => server.once('error', no).listen(path, ok)); if (!WIN) chmodSync(path, 0o600); server.unref();
    return Object.assign(mine, { path, stop() { for (const s of lines.values()) s.stop(); }, close() { open = false; for (const [c, s] of lines) { s.stop(); c.destroy(); } server.close(); process.off('exit', gone); gone(); } });
  }

  // ---- questions: the harness's and fastagent's, one after the other
  const put = (t) => { const q = t.questions[0]; if (q?.id !== t.on) { t.on = q?.id; t.send({ type: 'question', question: q ? { id: q.id, text: q.text, who: q.who } : null }); } };
  const drop = (id) => { const t = turn; if (!t) return; t.questions = t.questions.filter((q) => q.id !== id); put(t); };
  const add = (id, text, say, who) => { const t = turn; if (!t || t.stopping) return say(false); t.questions.push({ id, text, say, who }); put(t); };
  let handsQ = null;
  const fromHands = (q) => { if (handsQ) drop(handsQ); handsQ = null; if (q) { const id = handsQ = `hands:${q.id}`; add(id, q.text, (allow) => hands.answer(q.id, allow)); } };

  function hear(m) {
    if (m.type === 'ask') { const at = h; add(`brain:${m.id}`, m.text, (allow) => at.send({ type: 'answer', id: m.id, allow }), nameOf(turn?.use)); }
    else if (m.type === 'ask_closed') drop(`brain:${m.id}`);
    else if (m.type === 'reply') turn?.done(m.text);
    else if ((m.type === 'status' || m.type === 'progress') && turn && !turn.stopping) turn.send({ type: 'step', label: m.text.replace(/\s+/g, ' ').slice(0, 200) });
  }
  // hands.asks: Ken's choice (25 December 2026). Looking, scrolling, clicking and typing go ahead; fastagent still asks before what sends, buys, deletes or
  // types a password. Opening an address, launching an app, filling in a form and a screenshot are asked about by the harness (ASKS_ITSELF in claude.mjs).
  async function begin(t, use, folder, resume) {
    let words = '', settle; const ready = new Promise((ok) => { settle = ok; }); t.giveUp = () => settle('Stopped.'); const timer = setTimeout(() => settle(`${nameOf(use)} took too long to start.`), startMs);
    let withHands = null; try { await hands.connect(); door = await openDoor(); withHands = { command: process.execPath, args: [join(HERE, 'bridge.mjs'), door.path], env: {}, asks: true }; } catch (e) { log(`no hands: ${e.message}`); turn?.send({ type: 'step', label: "Without fastagent, so it can't use your screen" }); }
    if (t.stopping) { await end(); throw new Error('Stopped.'); }
    const mine = h = make(use, { cwd: folder, resume, log, hands: withHands,
      onMessage: (m) => { if (h !== mine && h) return; if (m.type === 'status' && !mine?.up) words = m.text; hear(m); },
      onChange: (up) => { if (up) return settle(null); setImmediate(() => { settle(words || `${nameOf(use)} didn't start.`); if (h === mine) turn?.done(null, words || `${nameOf(use)} stopped working.`); }); } });
    const wrong = await ready; clearTimeout(timer); t.giveUp = null; if (wrong) { await end(); throw new Error(wrong); }
  }
  async function end() { const old = h, was = door; h = null; key = ''; door = null; was?.close(); await old?.close(); }

  return {
    // → { text } or { undone }. `send` gets step and question events; aborting `signal` is Stop.
    async turn({ use, folder, text, fresh = false, send, signal }) {
      if (turn) throw new Error('One thing at a time.');
      let done; const over = new Promise((ok) => { done = (said, undone) => ok(undone ? { undone } : { text: said }); });
      const t = turn = { use, send, stopping: false, done, questions: [], on: undefined };
      let timer; const stop = () => {
        t.stopping = true; for (const q of t.questions.splice(0)) q.say(false); put(t); door?.stop();
        if (t.giveUp) return t.giveUp();                    // still starting: it isn't waited for
        if (!h?.up || !h.send({ type: 'stop' })) return done(null, 'Stopped.');
        timer = setTimeout(() => { end(); done(null, 'Stopped.'); }, stopMs);
      };
      hands.listen(fromHands); signal?.addEventListener('abort', stop, { once: true });
      try {
        if (signal?.aborted) return { undone: 'Stopped.' };
        const want = JSON.stringify([use, folder]);
        if (h && (fresh || key !== want)) await end();
        if (!h?.up) { const back = key === want && !fresh ? h?.id : null; if (h) await end(); send({ type: 'step', label: `Starting ${nameOf(use)}` }); await begin(t, use, folder, back || undefined); key = want; }
        if (t.stopping) return { undone: 'Stopped.' };
        if (!h.say(text)) return { undone: `${nameOf(use)} couldn't take that just now. Try again.` };
        return await over;
      } catch (e) { return { undone: e.message }; }
      finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); door?.stop(); hands.listen(null); handsQ = null; for (const q of t.questions.splice(0)) q.say(false); turn = null; if (leaving) { leaving = false; await end(); } }
    },
    // The person's own Allow / Don't, for the question on the orb and no other.
    answer(id, allow) {
      const q = turn?.questions[0]; if (!q || q.id !== id || typeof allow !== 'boolean') return false;
      const took = q.say(allow); drop(id); return took !== false;
    },
    // Someone else answers from now on: the session ends, after the turn that may still be running.
    async leave() { if (turn) leaving = true; else await end(); },
    async close() { await end(); },
  };
}
