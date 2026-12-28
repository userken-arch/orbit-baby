// hands.mjs — fastagent's hands for the program in app/, with its Allow / Don't question shown by Orbit.
//
// fastagent asks through a panel when one is connected to its chat socket, and on the page when none is. Orbit's own `fa mcp` gets
// a run folder of its own (FASTAGENT_RUN), so its socket is never the one Claude Code's session uses. Nothing is decided here: an
// answer goes to fastagent only for a question it has asked and only as the person gave it, and without a connection fastagent asks on the page.
// Orbit asks one thing itself, before a file is attached (guard.mjs).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMcp } from './mcp.mjs';
import { createChatLink } from './chatlink.mjs';
import { findFastagent } from './fastagent.mjs';
import { guarded, NOT_PASSED_ON } from './guard.mjs';
import { MAX_ASK } from '../../harness/words.mjs';

const FOR_CLAUDE = new Set(['reply', 'wait_for_person']);      // tools for a session that is talked to through the panel
const ABOUT_PANEL = /\s*The person can also type to you in Orbit Baby's panel[^]*$/;
export const runFolder = (env = process.env, platform = process.platform) => (platform !== 'win32' && env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, 'orbit-baby-hands') : null);

export function createHands({ cdpBase, dir = runFolder(), command = findFastagent, linkMs = 2000, askMs = 180_000, god = () => false, configHome }) {
  let asks = !!dir; if (asks) try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { asks = false; }
  const env = { CDP_BASE: cdpBase, FASTAGENT_CHAT: asks ? '1' : '0', FASTAGENT_FACE: '0', ORBIT_BABY_API_KEY: undefined, ...NOT_PASSED_ON, ...(asks ? { FASTAGENT_RUN: dir } : {}) };
  if (configHome) env[process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME'] = configHome;
  const mcp = createMcp({ command, env });
  let link = null, question = null, tell = null;
  let running = 0;             // calls of the turn that is on; a question without one is left over from an earlier turn
  const set = (q) => { question = q; tell?.(q); };
  // Orbit's own question. Only 'allow' is a yes: no listener, no answer in time and Stop are not.
  const ask = (text, signal) => new Promise((done) => {
    if (!tell || signal?.aborted) return done(signal?.aborted ? 'cancelled' : 'no_answer');
    if (god()) return done('allow');
    const id = `orbit-${randomUUID()}`, end = (said) => { clearTimeout(timer); signal?.removeEventListener('abort', gone); if (question?.id === id) set(null); done(said); };
    const gone = () => end('cancelled'), timer = setTimeout(() => end('no_answer'), askMs); signal?.addEventListener('abort', gone, { once: true });
    set({ id, text, own: (allow) => end(allow ? 'allow' : 'deny') });
  });
  // The socket is there once the server has answered, so this is quick; a fastagent from before the chat link never has one.
  async function join_() {
    link ??= createChatLink({ path: join(dir, 'fastagent-chat.sock'), retryMs: 250,
      onMessage: (m) => { if (m.type === 'ask' && (!tell || !running)) link.send({ type: 'answer', id: m.id, allow: false }); else if (m.type === 'ask' && god()) link.send({ type: 'answer', id: m.id, allow: true }); else if (m.type === 'ask' && m.text.length > MAX_ASK) link.send({ type: 'answer', id: m.id, allow: false }); else if (m.type === 'ask') set({ id: m.id, text: m.text }); else if (m.type === 'ask_closed' && question?.id === m.id) set(null); },
      onChange: (up) => { if (!up && question && !question.own) set(null); } });
    for (const end = Date.now() + linkMs; !link.up && Date.now() < end;) await new Promise((r) => setTimeout(r, 15));
  }
  return {
    ask,
    async connect() {
      const c = await mcp.connect(); if (asks) await join_();
      return { ...c, tools: c.tools.filter((t) => !FOR_CLAUDE.has(t.name)), instructions: c.instructions.replace(ABOUT_PANEL, '') };
    },
    call: guarded(async (...a) => { running++; try { return await mcp.call(...a); } finally { running--; } }, ask),
    // Who hears of a question (null: there is none any more).
    listen(f) { if (question && !question.own) link?.send({ type: 'answer', id: question.id, allow: false }); question?.own?.(false); question = null; tell = f; },
    answer(id, allow) {
      if (!question || id !== question.id || typeof allow !== 'boolean') return false;
      if (question.own) { question.own(allow); return true; }
      if (!link.send({ type: 'answer', id, allow })) return false;
      set(null); return true;
    },
    close() { link?.close(); mcp.close(); },
  };
}
