// harness/words.mjs — text from an agent, made safe to read in a question: nothing in it can hide, or push the rest out of sight.
// Control characters, marks that turn the reading direction, zero-width, private and unassigned ones are written out; long gaps are counted.
// The longest question the orb shows. What may run or be sent has to be shown whole, or it is refused; a long change to a file is
// shown in parts, one question after the other, and only a yes to the last of them is a yes (index.mjs).
export const MAX_ASK = 4000;
const PART = 3600;       // a part also has to fit in one message on the phone
export const MOST_PARTS = 10;       // nobody reads more than this with care
// → the text, or a list of parts. The parts' own words, put together, are all of it; what it is about stands over each of them.
export const inParts = (head, body) => {
  const all = [head, body].filter(Boolean).join('\n\n'); if (all.length <= PART) return all;
  const fits = head.length <= 1000, top = fits ? head : head.split('\n')[0].slice(0, 200), room = PART - top.length - 100, cuts = [];
  for (let rest = fits ? body : all; rest;) {
    let at = Math.min(room, rest.length);
    if (at < rest.length) { const line = rest.lastIndexOf('\n', at - 1) + 1; if (line > room / 2) at = line; else if (/[\ud800-\udbff]/.test(rest[at - 1])) at--; }
    cuts.push(rest.slice(0, at)); rest = rest.slice(at);
  }
  return cuts.map((c, i) => `PART ${i + 1} OF ${cuts.length}${i + 1 < cuts.length ? '. Nothing is changed until you allow the last part.' : ', THE LAST. Allow makes the whole change.'}\n\n${top}\n\n${c}`);
};
export const seen = (t) => String(t).replace(/\r\n/g, '\n').replace(/[^\P{C}\n\t]|[\u2028\u2029\u115f\u1160\u3164\uffa0\u2800\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`)
  .replace(/\n(?:[^\S\n]*\n){3,}/g, (g) => `\n(… ${g.split('\n').length - 2} empty lines)\n`).replace(/[^\S\n]{24,}/g, (g) => ` (… ${g.length} spaces) `);
