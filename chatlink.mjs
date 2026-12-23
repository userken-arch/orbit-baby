// chatlink.mjs — "Claude mode": the panel's line to Ken's Claude Code session, through fastagent.
//
// The contract is ~/Projects/fastagent/docs/orbit-contract.md ("The chat link"): one persistent
// connection to $XDG_RUNTIME_DIR/fastagent-chat.sock, one JSON object per line.
//   panel → fastagent   {"type":"say","text":"…"}
//   fastagent → panel   {"type":"reply","text":"…"}, {"type":"status","text":"…"}, {"type":"progress","text":"…"}
//                       (progress: Claude's own words while it works, from fastagent's cowork-hook.mjs)
// `ask` / `answer` (permission prompts) are marked "later" there: until they are built, a question is
// shown as a status that says where to answer it.
//
// Connected, not merely "the file exists", means Claude mode: a crashed server leaves its socket file
// behind, and connecting to that fails with ECONNREFUSED.
import net from 'node:net';
import { join } from 'node:path';

export const chatSocket = (env = process.env) => join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, 'fastagent-chat.sock');
const MAX_LINE = 1_000_000;

export function createChatLink({ path = chatSocket(), onMessage, onChange = () => {}, retryMs = 1500 }) {
  let sock = null, up = false, timer = null, closed = false;

  function connect() {
    if (closed) return;
    const s = sock = net.createConnection(path);
    let buf = '';
    s.setEncoding('utf8');                       // keeps a character split across two chunks whole
    s.on('connect', () => { up = true; onChange(true); });
    s.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m?.type === 'ask_closed' || m?.type === 'wait_closed') { if (typeof m.id === 'string') onMessage({ type: m.type, id: m.id }); continue; }
        if (typeof m?.text !== 'string') continue;
        if (m.type === 'reply' || m.type === 'status' || m.type === 'progress') onMessage({ type: m.type, text: m.text });
        // ask: Allow / Don't (fastagent's risky step, or a Claude Code permission prompt); wait: a Next button
        else if ((m.type === 'ask' || m.type === 'wait') && typeof m.id === 'string') onMessage({ type: m.type, id: m.id, text: m.text });
      }
      if (buf.length > MAX_LINE) s.destroy();
    });
    s.on('error', () => {});                     // ENOENT / ECONNREFUSED: nobody there; 'close' retries
    s.on('close', () => {
      if (up) { up = false; onChange(false); }
      if (!closed) timer = setTimeout(connect, retryMs);
    });
  }
  connect();

  return {
    get up() { return up; },
    say(text) {
      if (!up) return false;
      sock.write(JSON.stringify({ type: 'say', text }) + '\n');
      return true;
    },
    // The person's buttons: {type:'stop'}, {type:'answer', id, allow}, {type:'next', id}.
    send(m) {
      if (!up) return false;
      sock.write(JSON.stringify(m) + '\n');
      return true;
    },
    close() { closed = true; clearTimeout(timer); sock?.destroy(); },
  };
}
