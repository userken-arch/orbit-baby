// harness/log.mjs — who did what, without asking whom, kept as plain lines anyone can read back.
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { seen } from '../../../harness/words.mjs';

const MODES = new Set(['ask', 'auto', 'god']), BY = new Set(['you', 'refused', 'rule', 'auto', 'god']);
const redact = (s) => s
  .replace(/\bsk-[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bgsk_[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bghp_[A-Za-z0-9_-]+/g, '[hidden]')
  .replace(/\bBearer\s+\S+/gi, 'Bearer [hidden]')
  .replace(/(--(?:password|token|api[_-]?key|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi, '$1[hidden]')
  .replace(/\b(password|token|api[_-]?key|access[_-]?token|secret)(\s*[=:])\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '$1$2[hidden]');
// Safe to read and safe to keep: shown as seen(), on one line, secrets gone, at most 500 characters.
const clean = (v) => { const s = redact(seen(String(v ?? '')).replace(/\s+/g, ' ').trim()); return s.length > 500 ? `${s.slice(0, 499)}…` : s; };

// How it went, where that is known: which turn and step, the tool and model, what went wrong, and milliseconds.
const WORDS = ['turn', 'tool', 'model', 'models', 'from', 'error'], NUMBERS = ['step', 'steps', 'troubles', 'bad', 'ms', 'waited', 'think'];
const how = (e) => ({ ...Object.fromEntries(WORDS.filter((k) => typeof e[k] === 'string' && e[k]).map((k) => [k, clean(e[k])])), ...(typeof e.ok === 'boolean' ? { ok: e.ok } : {}),
  ...Object.fromEntries(NUMBERS.filter((k) => Number.isFinite(e[k])).map((k) => [k, Math.round(e[k])])) });

export function summary(entries) {
  if (!entries?.length) return '';
  const ran = entries.filter((e) => e?.by !== 'refused').length;
  const shy = entries.filter((e) => ['rule', 'auto', 'god'].includes(e?.by)).length;
  const refused = entries.filter((e) => e?.by === 'refused').length;
  return `Ran ${ran} step${ran === 1 ? '' : 's'}, ${shy} without asking${refused ? `, ${refused} refused` : ''}`;
}

// ------------------------------------------------------------------ ~/.local/state/orbit-baby/activity.jsonl, one JSON line per step
export function createLog({ env = process.env, home = homedir(), now = () => new Date(), max = 1024 * 1024 } = {}) {
  const file = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'orbit-baby', 'activity.jsonl'), dir = dirname(file);
  return {
    // true when written; false when the disk said no. A bad mode or by is a programming error, and throws.
    add(entry = {}) {
      const { kind, agent, mode, what, by } = entry ?? {}, turn = ['turn', 'trouble', 'switch'].includes(kind), m = clean(mode), b = clean(by);
      if (!MODES.has(m)) throw new Error('mode must be "ask", "auto" or "god".');
      if (!turn && !BY.has(b)) throw new Error('by must be "you", "refused", "rule", "auto" or "god".');
      const t = now(), at = t instanceof Date ? t.toISOString() : typeof t?.toISOString === 'function' ? t.toISOString() : String(t);
      const line = JSON.stringify({ at, ...(turn ? { kind } : {}), agent: clean(agent), mode: m, what: clean(what), ...(turn ? {} : { by: b }), ...how(entry) }) + '\n';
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
    // The last n steps (with `all`, also the lines about a turn: its end, trouble on the way, another model), oldest first; the rotated file is read first, broken lines are skipped.
    recent(n = 50, { all = false } = {}) {
      const count = Math.floor(Number(n)); if (!(count > 0)) return [];
      const out = [];
      for (const p of [`${file}.1`, file]) {
        let text; try { text = readFileSync(p, 'utf8'); } catch { continue; }
        for (const l of text.split('\n')) { if (!l.trim()) continue; try { const e = JSON.parse(l); if (e && typeof e === 'object' && (all || !e.kind)) out.push(e); } catch {} }
      }
      return out.slice(-count);
    },
  };
}
