// A stand-in for fastagent's side of the chat link (docs/orbit-contract.md in fastagent), until that is built.
//   node dev/fake-chat.mjs [socket path]     by hand: "says" a status, then a reply, to everything you type
import net from 'node:net';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function fakeChat(path, onSay = () => {}) {
  if (existsSync(path)) unlinkSync(path);
  const conns = new Set(), heard = [];
  const srv = net.createServer((c) => {
    conns.add(c); c.on('close', () => conns.delete(c)); c.on('error', () => {});
    let buf = '';
    c.setEncoding('utf8').on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); heard.push(m); onSay(m, send); }
    });
  });
  const send = (m) => { for (const c of conns) c.write(JSON.stringify(m) + '\n'); };
  const ready = new Promise((ok) => srv.listen(path, () => { chmodSync(path, 0o600); ok(); }));
  return { ready, heard, send, conns, raw: (b) => { for (const c of conns) c.write(b); },
    close: () => new Promise((ok) => { for (const c of conns) c.destroy(); srv.close(ok); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2] || `${process.env.XDG_RUNTIME_DIR}/fastagent-chat.sock`;
  const chat = fakeChat(path, (m, send) => {
    console.log('heard', JSON.stringify(m));
    setTimeout(() => send({ type: 'status', text: 'reading what you wrote' }), 300);
    setTimeout(() => send({ type: 'reply', text: `**Stand-in, not Claude.** You said: ${m.text}` }), 2500);
  });
  await chat.ready; console.log(`listening on ${path}`);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => chat.close().then(() => process.exit(0)));
}
