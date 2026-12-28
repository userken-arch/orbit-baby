// mcp.mjs — a small MCP client: how Orbit reaches fastagent's hands.
//
// MCP over stdio is JSON-RPC 2.0, one JSON object per line: we spawn the server, say `initialize`,
// confirm with `notifications/initialized`, read `tools/list`, then `tools/call`. Requests carry an
// id and the answer comes back with the same id, so several can be in flight on one pipe.
import { spawn } from 'node:child_process';

// Longer than fastagent's longest wait for the person (a 10 minute pause, 3 minutes for Allow):
// a call that is waiting for you is not a hung call.
const CALL_MS = 11 * 60_000;
const START_MS = 15_000;

// command: a program, or a function that finds it at each start (→ { command, args }; it may throw).
export function createMcp({ command, args = [], env = {}, name = 'orbit-baby', callMs = CALL_MS, startMs = START_MS }) {
  let proc = null, ready = null, seq = 0;
  const pending = new Map();                    // id → { resolve, reject }

  const failAll = (why) => { for (const p of pending.values()) p.reject(new Error(why)); pending.clear(); };
  const write = (m) => proc.stdin.write(JSON.stringify(m) + '\n');

  function request(method, params, { signal, ms = callMs } = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const end = (fn) => (v) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); pending.delete(id); fn(v); };
      const done = { resolve: end(resolve), reject: end(reject) };
      // `cancelled` tells the server we stopped waiting; whether it stops acting is up to the server.
      const giveUp = (why) => { try { write({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: why } }); } catch {} done.reject(new Error(why)); };
      const onAbort = () => giveUp('aborted');
      const timer = setTimeout(() => giveUp(`${method} took longer than ${Math.round(ms / 1000)} s`), ms);
      if (signal?.aborted) { clearTimeout(timer); return reject(new Error('aborted')); }
      signal?.addEventListener('abort', onAbort, { once: true });
      pending.set(id, done);
      write({ jsonrpc: '2.0', id, method, params });
    });
  }

  async function start() {
    const run = typeof command === 'function' ? command() : { command, args };
    const p = proc = spawn(run.command, run.args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    p.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (!m || typeof m !== 'object') continue;   // a stray `null` line is not a message
        const w = pending.get(m.id);
        if (w) m.error ? w.reject(new Error(m.error.message || 'MCP error')) : w.resolve(m.result);
      }
    });
    p.stdin.on('error', () => {});              // the server went away mid-write: 'exit' reports it
    const gone = (why) => { if (proc === p) { proc = null; ready = null; failAll(why); } };
    p.on('error', (e) => gone(`couldn't start ${run.command}: ${e.message}`));
    p.on('exit', (code) => gone(`the tool server exited (${code})`));
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } }, { ms: startMs });
    write({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const { tools } = await request('tools/list', {}, { ms: startMs });
    return { tools, instructions: init.instructions || '', server: init.serverInfo };
  }

  return {
    // Started on first use, and again after it exits.
    connect() { return (ready ??= start().catch((e) => { ready = null; proc?.kill(); throw e; })); },
    // → { ok, text, images: [{ data, mimeType }] }. A tool that fails is an answer (ok: false), not an exception.
    async call(tool, args = {}, { signal } = {}) {
      await this.connect();
      const r = await request('tools/call', { name: tool, arguments: args }, { signal });
      const parts = r.content || [];
      // outcome: fastagent's code for an answer that isn't a failure (person_denied, cancelled, ...), or null.
      return { ok: !r.isError, outcome: r.structuredContent?.outcome ?? null, text: parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
        images: parts.filter((c) => c.type === 'image').map(({ data, mimeType }) => ({ data, mimeType })) };
    },
    close() { proc?.stdin.end(); proc?.kill(); },
  };
}
