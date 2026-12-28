// setup.mjs — the person's key, or their own server, put in from Orbit's panel.
//
// Kept in one file, ~/.config/orbit-baby/model.json, that only they can read. A key is never in a log, a command line or an
// error: every message here is written by us, and says nothing that was typed into the key's field.
import { mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { configDir, defaultsOf, modelFile, providerOf, savedModel, setByEnv } from './brain.mjs';

const NAMES = { anthropic: 'Anthropic', openrouter: 'OpenRouter', groq: 'Groq' };
// This computer, or one on the person's own network: there http is usual. Anywhere else it would show the key to whoever is on the way.
export const nearby = (host) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[a-z0-9-]+|[a-z0-9.-]+\.(local|lan|internal|ts\.net))$/i.test(host);

export function readAddress(text) {
  const t = String(text).trim();
  let u; try { u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `${nearby(t.split(/[:/]/)[0]) ? 'http' : 'https'}://${t}`); } catch { throw new Error("That address can't be read. It looks like https://example.com/v1, or http://localhost:11434/v1 on this computer."); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address has to start with https:// (or http:// on your own network).');
  if (u.username || u.password) throw new Error('Leave the name and password out of the address; a key goes in its own field.');
  if (u.protocol === 'http:' && !nearby(u.hostname)) throw new Error('That address is http, so your key and questions could be read on the way. Use https.');
  // What people copy is often the whole address of a request.
  return (u.origin + u.pathname).replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '');
}

// Asks the provider about the key without using it: costs no tokens. → words to show, or null. Throws when the key is refused.
async function check({ name, kind, baseUrl, model, key }, fetchImpl, ms) {
  const url = name === 'openrouter' ? `${baseUrl}/key` : `${baseUrl}/models`;       // OpenRouter's list is open to anyone
  const headers = kind === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : key ? { Authorization: `Bearer ${key}` } : {};
  const who = NAMES[name] || 'That server';
  let r; try { r = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(ms) }); }
  catch { return `Saved, but ${who === 'That server' ? 'that server' : who} didn't answer just now, so it isn't checked.`; }
  if (r.status === 401 || r.status === 403) throw new Error(key ? `${who} refused this key. Check that all of it was copied.` : 'That server wants a key.');
  if (!r.ok) return 'Saved. It couldn\'t be checked; your first question will tell.';
  if (name !== 'custom') return null;
  const ids = await r.json().then((j) => (Array.isArray(j?.data) ? j.data.map((m) => String(m?.id || '')).filter(Boolean) : []), () => []);
  if (!ids.length || ids.some((i) => i === model || i.startsWith(`${model}:`))) return null;
  return `Saved, but that server doesn't list “${model}”. It has: ${ids.slice(0, 4).join(', ')}${ids.length > 4 ? ', …' : ''}.`;
}

// → { provider, model, note }. Throws with words for the panel, and then nothing is changed.
export async function saveModel({ key = '', baseUrl = '', model = '' } = {}, { env = process.env, home = homedir(), fetchImpl = fetch, ms = 6000 } = {}) {
  const wins = setByEnv(env);
  if (wins) throw new Error(`Orbit was started with ${wins} set, and that is used before anything put in here. Take it away and start Orbit again.`);
  key = String(key).trim(); baseUrl = String(baseUrl).trim(); model = String(model).trim();
  if (key && !/^[\x21-\x7e]{8,500}$/.test(key)) throw new Error("That doesn't look like a key: it is one long word, without spaces.");
  let keep, use;
  if (baseUrl) {
    baseUrl = readAddress(baseUrl);
    if (!model || !/^[\x20-\x7e]{1,200}$/.test(model)) throw new Error('Which model should it use? For example llama3.2.');
    const old = savedModel(env, home); if (!key && old?.baseUrl === baseUrl) key = old.key || '';      // only the model changes
    keep = { baseUrl, model, ...(key ? { key } : {}) }; use = { name: 'custom', kind: 'openai', baseUrl, model, key };
  } else {
    if (!key) throw new Error('Paste your key first.');
    const name = providerOf(key);
    if (!name) throw new Error("I don't know whose key that is. Anthropic's start with sk-ant-, OpenRouter's with sk-or-, Groq's with gsk_. For any other, choose “Another server”.");
    const d = defaultsOf(name); keep = { key }; use = { name, kind: d.kind, baseUrl: d.baseUrl, model: env.ORBIT_BABY_MODEL || d.model, key };
  }
  const note = await check(use, fetchImpl, ms);
  const dir = configDir(env, home), file = modelFile(env, home), part = `${file}.${randomBytes(4).toString('hex')}`;
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(part, JSON.stringify(keep, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(part, file); }      // whole or not at all
  catch (e) { try { unlinkSync(part); } catch {} throw new Error(`It couldn't be saved in ${dir} (${e.code || 'error'}).`); }
  return { provider: use.name, model: use.model, note };
}
