// harness/log.mjs — who did what, without asking whom, kept as plain lines anyone can read back.
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { seen } from './words.mjs';

const MODES = new Set(['ask', 'auto']), BY = new Set(['you', 'refused', 'rule', 'auto']);
const redact = (s) => s
  .replace(/\bsk-[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bgsk_[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bghp_[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [hidden]')
  .replace(/(--(?:password|token|api[_-]?key|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi, '$1[hidden]')
  .replace(/\b(password|token|api[_-]?key|access[_-]?token|secret)(\s*[=:])\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '$1$2[hidden]');
// Safe to read and safe to keep: shown as seen(), on one line, secrets gone, at most 500 characters.
const clean = (v) => { const s = redact(seen(String(v ?? '')).replace(/\s+/g, ' ').trim()); return s.length > 500 ? `${s.slice(0, 499)}…` : s; };

export function summary(entries) {
  if (!entries?.length) return '';
  const ran = entries.filter((e) => e?.by !== 'refused').length;
  const shy = entries.filter((e) => e?.by === 'rule' || e?.by === 'auto').length;
  const refused = entries.filter((e) => e?.by === 'refused').length;
  return `Ran ${ran} step${ran === 1 ? '' : 's'}, ${shy} without asking${refused ? `, ${refused} refused` : ''}`;
}

// ------------------------------------------------------------------ ~/.local/state/orbit-baby/activity.jsonl, one JSON line per step
export function createLog({ env = process.env, home = homedir(), now = () => new Date(), max = 1024 * 1024 } = {}) {
  const file = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'orbit-baby', 'activity.jsonl'), dir = dirname(file);
  return {
    // true when written; false when the disk said no. A bad mode or by is a programming error, and throws.
    add(entry = {}) {
      const { agent, mode, what, by } = entry ?? {}, m = clean(mode), b = clean(by);
      if (!MODES.has(m)) throw new Error('mode must be "ask" or "auto".');
      if (!BY.has(b)) throw new Error('by must be "you", "refused", "rule" or "auto".');
      const t = now(), at = t instanceof Date ? t.toISOString() : typeof t?.toISOString === 'function' ? t.toISOString() : String(t);
      const line = JSON.stringify({ at, agent: clean(agent), mode: m, what: clean(what), by: b }) + '\n';
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        let size = 0;
        try { const st = lstatSync(file); if (st.isSymbolicLink() || !st.isFile()) return false; size = st.size; } catch (e) { if (e.code !== 'ENOENT') return false; }
        if (size && size + Buffer.byteLength(line) > max) renameSync(file, `${file}.1`);
        const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600);
        try { writeSync(fd, line); } finally { closeSync(fd); }
        return true;
      } catch { return false; }
    },
    // The last n lines, oldest first; the rotated file is read first, broken lines are skipped.
    recent(n = 50) {
      const count = Math.floor(Number(n)); if (!(count > 0)) return [];
      const out = [];
      for (const p of [`${file}.1`, file]) {
        let text; try { text = readFileSync(p, 'utf8'); } catch { continue; }
        for (const l of text.split('\n')) { if (!l.trim()) continue; try { const e = JSON.parse(l); if (e && typeof e === 'object') out.push(e); } catch {} }
      }
      return out.slice(-count);
    },
  };
}
