// harness/steps.mjs — how each step went, for the activity log: how long it took, how long the person was waited for, and what went wrong.
import { seen } from './words.mjs';

// The start of what went wrong, without what is quoted in it or listed after it: those can be the person's own words or mail.
export function wrong(text) {
  const first = seen(String(text ?? '').slice(0, 4000)).split('\n').map((l) => l.trim()).find(Boolean) || '';
  const s = unquoted(first.replace(/https?:\/\/\S+/g, '(address)')).split(/; |: \d+: /)[0].replace(/\s+/g, ' ').trim();
  return s.length > 120 ? `${s.slice(0, 119)}…` : s;
}
// A command that failed: of its output only a line that reads like an error, since the rest can be anything, a file for one.
export function exited(code, output) {
  const l = String(output ?? '').slice(0, 20_000).split('\n').find((x) => /\b(error|failed|failure|not found|no such|denied|refused|timed? ?out|cannot|can't|invalid|unknown)\b/i.test(x));
  return `exit code ${code}${l ? `: ${wrong(l)}` : ''}`;
}
// A command without what is between its quotes, and only its first line: enough to know which one it was.
export const command = (c) => { const s = String(c ?? '').trim(); return unquoted(s.split('\n')[0].slice(0, 2000)); };
const unquoted = (s) => s.replace(/"(?:\\.|[^"\\])*("|$)|(?<!\w)'[^']*('|$)|“[^”]*(”|$)/g, '"…"');

export function createSteps({ now = Date.now } = {}) {
  const open = new Map();
  const of = (id) => { if (!open.has(id)) open.set(id, { at: now(), ran: false, asked: 0, waited: 0 }); return open.get(id); };
  const answered = (s) => { if (s.asked) { s.waited += now() - s.asked; s.asked = 0; } };
  return {
    // `ran`: it is under way, not only announced. The clock starts there, once.
    begin(id, ran = true) { const s = of(id); if (ran && !s.ran) { s.ran = true; s.at = now(); s.waited = 0; if (s.asked) s.asked = s.at; } },
    ask(id) { const s = of(id); s.asked ||= now(); },
    answer(id) { const s = open.get(id); if (s) answered(s); },
    // → { ms, waited }: its own time, and the time it waited for Allow. Empty for a step that was never seen to begin.
    end(id) { const s = open.get(id); if (!s) return {}; open.delete(id); answered(s); return { ms: Math.max(0, now() - s.at - s.waited), ...(s.waited ? { waited: s.waited } : {}) }; },
    clear() { open.clear(); },
  };
}
