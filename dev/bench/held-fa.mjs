// Stands between the Rust server and fastagent in the benchmark: the server starts this as if it were fastagent (own-rust.mjs writes the start script).
// It decides nothing. Every call goes to the gate in run.mjs, which holds it to the test page (hold.mjs), and only what the gate sends back reaches
// fastagent. Without the gate nothing goes through.
//   node held-fa.mjs GATE_SOCKET FASTAGENT [its arguments]
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

const [socket, program, ...args] = process.argv.slice(2), PLAIN = ['initialize', 'notifications/initialized', 'notifications/cancelled', 'tools/list', 'ping'];
const fa = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'] }), gate = connect(socket), waiting = new Set();
const send = (to, m) => to.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'), parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
const leave = () => { fa.kill(); process.exit(1); };
fa.on('error', leave).on('exit', () => process.exit(0)); fa.stdin.on('error', leave); gate.on('error', leave).on('close', leave); process.stdout.on('error', leave);

createInterface({ input: process.stdin }).on('close', () => { fa.stdin.end(); setTimeout(leave, 500).unref(); }).on('line', (l) => {
  const m = parse(l); if (!m) return;
  if (m.method === 'tools/call') { waiting.add(m.id); return send(gate, { id: m.id, name: m.params?.name, args: m.params?.arguments ?? {} }); }
  if (PLAIN.includes(m.method)) return fa.stdin.write(l + '\n');
  if (m.id != null) send(process.stdout, { id: m.id, error: { code: -32601, message: 'Not used in the benchmark.' } });
});
createInterface({ input: gate }).on('line', (l) => {
  const { id, name, args: given, refused } = parse(l) || {}; if (!waiting.has(id)) return;
  if (name) return send(fa.stdin, { id, method: 'tools/call', params: { name, arguments: given } });
  waiting.delete(id); send(process.stdout, { id, result: { content: [{ type: 'text', text: refused.text }], isError: true, structuredContent: { outcome: refused.outcome } } });
});
createInterface({ input: fa.stdout }).on('line', (l) => {
  const m = parse(l); if (!m) return;
  // The gate hears of the result first, so that it knows that the step is over before the next one comes.
  if (waiting.delete(m.id)) send(gate, { id: m.id, result: m.result ?? { isError: true, content: [{ type: 'text', text: 'fastagent refused the call.' }] } });
  process.stdout.write(l + '\n');
});
