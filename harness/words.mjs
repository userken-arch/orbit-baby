// harness/words.mjs — text from an agent, made safe to read in a question: nothing in it can hide, or push the rest out of sight.
// Control characters, marks that turn the reading direction, zero-width, private and unassigned ones are written out; long gaps are counted.
// The longest question the orb shows. What may run or be sent has to be shown whole, or it is refused; a long change to a file is
// shown from its start, and says so before anything else.
export const MAX_ASK = 4000;
export const startOnly = (head, body) => {
  const note = (n) => `ONLY PART IS SHOWN: ${n} more characters of the change are hidden.`;
  const all = [head, body].filter(Boolean).join('\n\n'); if (all.length <= MAX_ASK) return all;
  const kept = MAX_ASK - note(all.length).length - 2;
  return `${note(all.length - kept)}\n\n${all.slice(0, kept)}`;
};
export const seen = (t) => String(t).replace(/\r\n/g, '\n').replace(/[^\P{C}\n\t]|[\u2028\u2029\u115f\u1160\u3164\uffa0\u2800\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`)
  .replace(/\n(?:[^\S\n]*\n){3,}/g, (g) => `\n(… ${g.split('\n').length - 2} empty lines)\n`).replace(/[^\S\n]{24,}/g, (g) => ` (… ${g.length} spaces) `);
