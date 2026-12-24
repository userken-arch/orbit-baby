// guard.mjs — what Orbit's own loop may ask of fastagent, checked here and not left to the model.
//
// fastagent asks the person before what sends, posts, buys, deletes or types a password. Two things it does without asking (seen
// 2026-12-24) are closed here: an address that is a script (javascript:, data:) or a file of this computer, and attaching a file to a page.
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const no = (text, outcome = null) => ({ ok: false, outcome, text, images: [] });
// The address as the browser will read it, or null when it isn't a web address. The answer is what gets opened, never what was given.
export function webAddress(given) {
  if (typeof given !== 'string') return null;
  const t = given.trim(), host = /^(localhost|\d+\.\d+\.\d+\.\d+|[\w-]+(\.[\w-]+)+):\d+([/?#]|$)/i.test(t);      // "localhost:3000" is no scheme
  let u; try { u = new URL(host ? `http://${t}` : t); } catch { try { u = new URL(`https://${t}`); } catch { return null; } }
  return /^https?:$/.test(u.protocol) ? u.href : null;
}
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
    if (name === 'type' && /^(javascript|data|vbscript):/i.test(String(args.text ?? '').replace(/[\s\p{Cc}]/gu, ''))) return no("Not typed: that text could run as a script in an address bar.");
    if (name === 'fill_form' && Array.isArray(args.fields) && args.fields.some((f) => f?.files != null)) return attach(args, o);
    return call(name, args, o);
  };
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
    const text = `May I give ${real.length === 1 ? 'this file' : 'these files'} to ${new URL(at).host}?\n${real.join('\n')}`;
    if (text.length > MOST) return no('Not attached: too much to show the person in one question. Attach fewer files at a time.');
    const said = await ask(text, o.signal);
    if (said === 'deny') return no('The person did not allow the file to be attached.', 'person_denied');
    if (said !== 'allow') return no('No answer from the person, so the file was not attached.', said === 'cancelled' ? 'cancelled' : 'no_answer');
    if (await page() !== at) return no('The page changed while the person was asked; the file was not attached.', 'page_changed');
    return call('fill_form', { ...args, fields }, o);
  }
}
// Settings of fastagent's that would loosen it: they may be right for a person's own use, but not under a loop that a page can talk to.
export const NOT_PASSED_ON = { FASTAGENT_RISK: undefined, FASTAGENT_FILE_PICKERS: undefined };
