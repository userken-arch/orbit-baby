import { spawn } from 'node:child_process'; import { randomBytes } from 'node:crypto';
const p = spawn('codex', ['app-server', 'proxy'], { stdio: ['pipe', 'pipe', 'ignore'] }); const id = process.argv[2];
let up = false, buf = Buffer.alloc(0), n = 0; const w = new Map();
const send = (o) => { const b = Buffer.from(JSON.stringify(o)), k = randomBytes(4), h = b.length < 126 ? Buffer.from([0x81, 0x80 | b.length]) : Buffer.from([0x81, 0xfe, b.length >> 8, b.length & 255]); p.stdin.write(Buffer.concat([h, k, b.map((x, i) => x ^ k[i % 4])])); };
const rq = (method, params) => new Promise((ok) => { w.set(++n, ok); send({ id: n, method, params }); });
p.stdout.on('data', (d) => { buf = Buffer.concat([buf, d]);
  if (!up) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; console.log(buf.subarray(0, i).toString().split('\r\n')[0]); buf = buf.subarray(i + 4); up = true; go(); }
  for (;;) { if (buf.length < 2) return; let l = buf[1] & 127, o = 2; if (l === 126) { l = buf.readUInt16BE(2); o = 4; } else if (l === 127) { l = Number(buf.readBigUInt64BE(2)); o = 10; } if (buf.length < o + l) return; const t = buf.subarray(o, o + l).toString(); buf = buf.subarray(o + l);
    let m; try { m = JSON.parse(t); } catch { continue; } if (w.has(m.id) && !m.method) { w.get(m.id)(m.result ?? m.error); continue; } if (m.method === 'item/completed') console.log('heard', m.params.item.type, m.params.item.text || ''); if (m.method === 'turn/completed') { console.log('turn', m.params.turn.status); p.kill(); } } });
p.stdin.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`);
async function go() { await rq('initialize', { clientInfo: { name: 'orbit_baby', title: 'Orbit', version: '1' }, capabilities: null }); send({ method: 'initialized' });
  const r = await rq('thread/resume', { threadId: id, excludeTurns: true }); console.log('resume', r.thread?.status?.type || r.message); const s = await rq('turn/start', { threadId: id, input: [{ type: 'text', text: 'THROUGH THE DAEMON', text_elements: [] }] }); console.log('turn/start', s.turn?.status || s.message); }
setTimeout(() => { console.log('timeout'); p.kill(); }, 12000).unref();
