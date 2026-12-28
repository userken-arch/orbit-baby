// guard.mjs — what Orbit's own loop may ask of fastagent, checked here and not left to the model.
//
// fastagent asks the person before what sends, posts, buys, deletes or types a password. Two things it does without asking (seen
// 2026-12-24) are closed here: an address that is a script (javascript:, data:) or a file of this computer, and attaching a file to a page.
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { asksItself } from '../../harness/claude.mjs';
import { MAX_ASK, seen } from '../../harness/words.mjs';

const no = (text, outcome = null) => ({ ok: false, outcome, text, images: [] });
// The address as the browser will read it, or null when it isn't a web address. The answer is what gets opened, never what was given.
export function webAddress(given) {
  if (typeof given !== 'string') return null;
  const t = given.trim(), host = /^(localhost|\d+\.\d+\.\d+\.\d+|[\w-]+(\.[\w-]+)+):\d+([/?#]|$)/i.test(t);      // "localhost:3000" is no scheme
  let u; try { u = new URL(host ? `http://${t}` : t); } catch { try { u = new URL(`https://${t}`); } catch { return null; } }
  return /^https?:$/.test(u.protocol) ? u.href : null;
}
// Text typed into a desktop app can land in a browser's address bar, where it is opened without fastagent asking.
const LOCAL = /^(javascript|data|vbscript|file|view-source|chrome|chrome-untrusted|edge|brave|about):(?!\s)/i;      // "About: the meeting" is only words
// Text that an address bar would go to and not search for: one word with a scheme, a dotted host, localhost or a path.
const GOES = /^(https?:\/\/|\/\S|~\/|localhost([:/]|$)|([\p{L}\p{N}_-]+\.)+[\p{L}]{2,}([:/?#]|$)|\d{1,3}(\.\d{1,3}){3}([:/?#]|$)|\[[0-9a-f:.]+\]|[\w-]+\/\S)/iu;
const pageOf = (look) => (look?.ok && String(look.text).split('\n')[0].match(/ \| (https?:\/\/\S+)$/)?.[1]) || null;       // the address comes last; a title can hold anything
const UNREADABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;      // could make a path look like another
const MOST = 380;       // a question is shown whole or not asked

// call: fastagent's. ask(text, signal) → 'allow' | 'deny' | 'no_answer' | 'cancelled'; without it a file is never attached.
export function guarded(call, ask = null) {
  return async (name, args = {}, o = {}) => {
    if (name === 'open') {
      const url = webAddress(args.url);
      return url ? call(name, { ...args, url }, o) : no('Not opened: only http and https addresses can be opened.');
    }
    if (name === 'type' && /^(javascript|data|vbscript):/i.test(String(args.text ?? '').replace(/[\s\p{Cc}\p{Cf}]/gu, ''))) return no("Not typed: that text could run as a script in an address bar.");
    if (name === 'type' && args.app) {
      // Line by line: in an address bar the first newline sends what stands before it.
      const raw = String(args.text ?? ''), lines = raw.replace(/\p{Cf}/gu, '').split(/[\r\n\u2028\u2029]+/).map((l) => l.replace(/\p{Cc}/gu, '').trim());
      if (lines.some((l) => LOCAL.test(l))) return no("Not typed: in a browser's address bar that would open something on this computer or in the browser itself.");
      if (lines.some((l) => !/\s/.test(l) && GOES.test(l))) return address(name, args, o, raw);
    }
    if (name === 'fill_form' && Array.isArray(args.fields) && args.fields.some((f) => f?.files != null)) return attach(args, o);
    return call(name, args, o);
  };
  async function address(name, args, o, t) {
    if (!ask) return no("Not typed: that is an address. Use the open tool for web pages.");
    const text = `May I type this address into ${args.app}?\n${t}`;
    // Shown as it will be typed, so what can't be shown isn't typed.
    if (text.length > MAX_ASK || UNREADABLE.test(text.replace(/\n/g, ''))) return no('Not typed: that address is too long or can\'t be shown whole.');
    const said = await ask(text, o.signal);
    if (said === 'deny') return no('The person did not allow that address.', 'person_denied');
    if (said !== 'allow') return no('No answer from the person, so it was not typed.', said === 'cancelled' ? 'cancelled' : 'no_answer');
    return call(name, args, o);
  }
  async function attach(args, o) {
    if (!ask) return no("Not attached: here Orbit can't ask the person about a file. They have to attach it themselves.");
    const real = []; let fields;
    try {
      fields = args.fields.map((f) => {
        if (f?.files == null) return f;
        if (!Array.isArray(f.files) || !f.files.length) throw new Error('files must be a list of paths');
        return { ...f, files: f.files.map((p) => {
          if (typeof p !== 'string' || !isAbsolute(p)) throw new Error('give whole paths, from / on');
          let r; try { r = realpathSync(p); if (!statSync(r).isFile()) throw 0; } catch { throw new Error(`there is no file ${p}`); }      // a link is asked about as what it leads to
          if (UNREADABLE.test(r)) throw new Error("that file's name has characters that can't be shown");
          real.push(r); return r;
        }) };
      });
    } catch (e) { return no(`Not attached: ${e.message}.`); }
    const page = async () => pageOf(await call('look', { max: 1 }, o)), at = await page(); if (!at) return no("Not attached: it isn't clear which page this is. Open it first.");
    const text = `May I give ${real.length === 1 ? 'this file' : 'these files'} to ${new URL(at).host}?\n${real.join('\n')}${fields.filter((f) => f?.files == null).map((f) => `\nAlso filled in: ${f?.label ?? f?.target}: ${f?.value ?? f?.checked}`).join('')}`;
    if (text.length > MAX_ASK) return no('Not attached: too much to show the person in one question. Attach fewer files at a time.');
    const said = await ask(seen(text), o.signal);
    if (said === 'deny') return no('The person did not allow the file to be attached.', 'person_denied');
    if (said !== 'allow') return no('No answer from the person, so the file was not attached.', said === 'cancelled' ? 'cancelled' : 'no_answer');
    if (await page() !== at) return no('The page changed while the person was asked; the file was not attached.', 'page_changed');
    return call('fill_form', { ...args, fields }, o);
  }
}
// For Orbit's own loop, where no harness asks first: every step that fastagent doesn't ask about itself, apart from those that only
// look or move (ASKS_ITSELF), waits for the person. `hands` is guarded(); ask as there.
const ASK_AS = {
  open: (a) => `May I open this address?\n${a.url}`,
  windows: (a) => `May I start this app?\n${a.launch}`,
  screenshot: (a) => `May I take a picture of ${a.app || 'the screen'} and send it to the model?`,
  fill_form: (a) => `May I fill in this form?\n${(a.fields || []).map((f) => `${f?.label ?? f?.target}: ${f?.value ?? f?.checked}`).join('\n')}`,
};
export const askingFirst = (hands) => ({
  ...hands,
  async call(name, args = {}, o = {}) {
    if (asksItself(name, args) || (name === 'fill_form' && args.fields?.some((f) => f?.files != null))) return hands.call(name, args, o);      // guarded() asks about a file itself
    let given = args;
    if (name === 'open') { const url = webAddress(args.url); if (!url) return hands.call(name, args, o); given = { ...args, url }; }      // refused there, with no question
    const text = seen(Object.hasOwn(ASK_AS, name) ? ASK_AS[name](given) : `May I use ${name}?\n${JSON.stringify(given)}`);
    if (!hands.ask) return no("Not done: here Orbit can't ask the person first.");
    if (text.length > MAX_ASK) return no('Not done: too long to show the person whole. Do it in smaller steps.');
    const said = await hands.ask(text, o.signal);
    if (said === 'deny') return no('The person did not allow that.', 'person_denied');
    if (said !== 'allow') return no('No answer from the person, so it was not done.', said === 'cancelled' ? 'cancelled' : 'no_answer');
    return hands.call(name, given, o);
  },
});

// Settings of fastagent's that would loosen it: they may be right for a person's own use, but not under a loop that a page can talk to.
export const NOT_PASSED_ON = { FASTAGENT_RISK: undefined, FASTAGENT_FILE_PICKERS: undefined };
