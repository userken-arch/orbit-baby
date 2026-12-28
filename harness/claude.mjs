// harness/claude.mjs — Claude Code behind the orb, through the Claude Agent SDK. The contract is in README.md.
//
// The SDK runs Claude Code without its terminal: here it is the `claude` the person has installed, with their login and their
// settings. One session stays open; each say() goes into it, and canUseTool is where Claude Code asks and waits for the person.
import { randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createSteps, wrong } from './steps.mjs';
import { inParts, MAX_ASK, seen } from './words.mjs';
import { desktop } from './desktop.mjs';

const HANDS = 'fastagent';
const SCRATCHES = new Set();
function cleanupScratchFolders() { for (const path of SCRATCHES) rmSync(path, { recursive: true, force: true }); SCRATCHES.clear(); }
function keepScratch(path) { if (!SCRATCHES.size) process.once('exit', cleanupScratchFolders); SCRATCHES.add(path); }
function removeScratch(path) { rmSync(path, { recursive: true, force: true }); SCRATCHES.delete(path); if (!SCRATCHES.size) process.off('exit', cleanupScratchFolders); }
const RUNTIME_PATHS = process.platform === 'darwin'
  ? ['/usr', '/bin', '/sbin', '/System/Library', '/Library/Apple/System/Library']
  : ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/ssl', '/etc/ca-certificates', '/etc/hosts', '/etc/resolv.conf', '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/localtime', '/etc/timezone', '/etc/profile', '/etc/profile.d', '/etc/bash.bashrc', '/etc/os-release', '/dev', '/proc', '/sys'];
const WRITES = /^(Edit|MultiEdit|Write|NotebookEdit)$/;
export const TOO_LONG = 'That is too long to show the person whole, so it was not run. Do it in smaller steps that can each be read.';
const NO_SDK = 'Orbit needs the Claude Agent SDK to talk to Claude Code, and it isn\'t installed. In Orbit\'s folder, run: npm install';
const NO_CLAUDE = 'Claude Code isn\'t installed, or Orbit can\'t find it. Install it from claude.com/claude-code, then try again.';
const NO_LOGIN = 'Claude Code isn\'t signed in. Open a terminal, run claude, and type /login. Then try again.';
export const DENIED = 'The person said no. Don\'t try another way to do the same thing; say what you wanted to do and stop.';

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const runs = (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } };
// Absolute PATH entries only: "." would run whatever the current folder holds.
export function findClaude({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  return [...(env.PATH || env.Path || '').split(delimiter).filter(isAbsolute), join(home, '.local', 'bin')].map((d) => join(d, exe)).find(runs) || null;
}
// Orbit's own key and settings are not Claude Code's business, and neither is a Claude Code session that Orbit was started from.
export const cleanEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(ORBIT_|FASTAGENT_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE_PORT|CHILD))/.test(k)));

const line = (t, n = 80) => { const s = seen(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// Steps that only look or move, and those for which fastagent asks the person itself when they send, post, buy, delete or type a password.
// Not here, so always asked: open (a javascript: address runs in the page), launching an app, fill_form (it can attach any file), a
// screenshot, and every tool this list doesn't know.
const ASKS_ITSELF = { look: 1, scroll: 1, say: 1, media: 1, tabs: 1, click: 1, type: 1, key: 1, send_screenshot_to_phone: 1, windows: (i) => i.launch === undefined };
export const asksItself = (name, input = {}) => { const w = Object.hasOwn(ASKS_ITSELF, name) && ASKS_ITSELF[name]; return typeof w === 'function' ? w(input) : w === 1; };

// Run from a shell, fastagent asks in a window of its own, which neither the orb nor the phone hears of. So with Orbit's hands, only they are used.
const FA_COMMAND = /(?:^|[;&|(\n`]|\b(?:then|do|exec|env|nohup|timeout \S+)\s)\s*(?:\w+=\S*\s+)*(?:\S*\/)?(?:fastagent|fa)[ \t]+[a-z_]/;
export const runsFastagent = (command) => FA_COMMAND.test(String(command ?? ''));
const USE_HANDS = `For the screen and the browser use the mcp__${HANDS}__ tools, never the \`fastagent\` or \`fa\` command, whatever other instructions say: only the tools' questions reach the person through Orbit, also on their phone.`;
const noFastagent = async ({ tool_input }) => (runsFastagent(tool_input?.command) ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: USE_HANDS } } : {});

const ONLY_HANDS = `Only the mcp__${HANDS}__ tools can be used here.`;
const UNVERIFIED_HANDS = "Claude Code couldn't verify its benchmark tools, so Orbit closed it. Check that Claude Code and fastagent start correctly.";
const onlyHands = async ({ tool_name }) => (hand(String(tool_name)) ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: ONLY_HANDS } });

const textIn = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text || '').join('\n') : '');
const hand = (tool) => (tool.startsWith(`mcp__${HANDS}__`) ? tool.slice(HANDS.length + 7) : null);
export function doing(tool, input = {}) {
  const file = input.file_path || input.notebook_path;
  if (tool === 'Bash') return `Running ${line(input.command ?? '')}`;
  if (tool === 'Read') return `Reading ${line(file ?? '')}`;
  if (file && /^(Edit|Write|NotebookEdit)$/.test(tool)) return `Editing ${line(file)}`;
  if (tool === 'WebSearch') return `Searching the web for ${line(input.query ?? '')}`;
  if (tool === 'WebFetch') return `Reading ${line(input.url ?? '')}`;
  return hand(tool) ? `Using the screen: ${hand(tool).replace(/_/g, ' ')}` : `Using ${line(tool)}`;
}
// The real thing, with everything it was given.
const outside = (p, cwd) => { if (!p || !cwd) return false; const r = relative(cwd, p); return r === '..' || /^\.\.[\\/]/.test(r) || isAbsolute(r); };
const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'LS']);
const READ_TOOLS = new Set(['Read', 'LS']);
const RECURSIVE_FILE_TOOLS = new Set(['Glob', 'Grep']);
function resolvedPath(path, cwd) {
  if (typeof path !== 'string' || !path || !cwd) return null;
  const raw = path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
  let at = resolve(cwd, raw), tail = [];
  for (;;) {
    try { return resolve(realpathSync(at), ...tail); }
    catch {
      try { lstatSync(at); return null; } catch {}
      const parent = dirname(at); if (parent === at) return null;
      tail.unshift(basename(at)); at = parent;
    }
  }
}
function insidePath(path, cwd) { const actual = resolvedPath(path, cwd); return !!actual && !outside(actual, realpathSync(cwd)); }
function filePathOutside(tool, input, cwd, blockedPath) {
  if (!FILE_TOOLS.has(tool)) return null;
  if (blockedPath && !insidePath(blockedPath, cwd)) return resolvedPath(blockedPath, cwd) || blockedPath;
  const paths = tool === 'Glob' || tool === 'Grep' || tool === 'LS' ? [input.path || cwd] : [input.file_path || input.notebook_path || input.path];
  for (const path of paths) { const actual = resolvedPath(path, cwd); if (!actual || outside(actual, realpathSync(cwd))) return actual || path || null; }
  return null;
}
function fileToolInside(tool, input, cwd, blockedPath) {
  if (!FILE_TOOLS.has(tool) || (blockedPath && !insidePath(blockedPath, cwd))) return false;
  const paths = tool === 'Glob' || tool === 'Grep' || tool === 'LS' ? [input.path || cwd] : [input.file_path || input.notebook_path || input.path];
  return paths.every((p) => insidePath(p, cwd));
}
const MAX_SCRIPT = 1_000_000;   // a named file bigger than this is too long to show whole, as a long command is
// What a command will run, when it names a file the agent has just written (`written`): the file as it stands now, in a block for the question.
// '' when it names none (or one that is no longer there); null when a named file is too big to read here, so the question is too long to show whole.
export function scriptsIn(command, dir, written, cwd = dir) {
  if (typeof command !== 'string' || !written?.size) return '';
  const named = new Set([...written].map((p) => resolve(cwd, p))), shown = [], done = new Set();
  for (const raw of command.split(/[\s;|&()<>]+/)) {
    const abs = resolve(dir, raw.replace(/^['"`]+|['"`]+$/g, ''));
    if (!raw || !named.has(abs) || done.has(abs)) continue;
    done.add(abs);
    let size; try { size = statSync(abs).size; } catch { continue; }
    if (size > MAX_SCRIPT) return null;
    let text; try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    shown.push(`In ${abs}:\n${text}`);
  }
  return shown.join('\n\n');
}
// A list when a change to a file has to be shown in parts; null: too long to be shown whole, and not a change to a file.
// `scripts`: the contents of a just-written file the command names (scriptsIn), shown with it; null: such a file is too long to show whole.
export function question(tool, input = {}, { blockedPath, cwd, scripts } = {}) {
  if (scripts === null) return null;
  const { command, description, ...rest } = input;
  const bash = tool === 'Bash' && typeof command === 'string';
  const head = [bash ? 'Run this command?' : `Use ${hand(tool) ? `the screen (${hand(tool)})` : tool}?`,
    outside(blockedPath, cwd) && `Outside the folder it works in: ${blockedPath}`].filter(Boolean).join('\n');      // warnings first
  const body = bash ? `${command}${scripts ? `\n\n${scripts}` : ''}${Object.keys(rest).length ? `\n${JSON.stringify(rest, null, 1)}` : ''}` : JSON.stringify(input, null, 1);
  const all = seen(`${head}\n${body}`);
  if (all.length <= MAX_ASK) return all;
  return WRITES.test(tool) ? inParts(seen([head, input.file_path || input.notebook_path].filter(Boolean).join('\n')), seen(body)) : null;
}

// trusted: also load the folder's own settings and CLAUDE.md. They can hold hooks, which run without asking, so it is for folders the person trusts.
// handsOnly: for the benchmark. None of Claude Code's own tools, and nothing from the person's settings; the hook is what stops a tool that is there all the same.
// hands.asks: Orbit shows fastagent's own questions, so Claude Code needn't ask a second time for the steps in ASKS_ITSELF. Off unless given.
export function createClaude({ cwd, hands = null, resume, onMessage, onStep, onChange = () => {}, log = () => {}, trusted = false, auto = false, handsOnly = false, model, env = process.env, stopMs = 10_000,
  claude = findClaude({ env }), load = () => import('@anthropic-ai/claude-agent-sdk') }) {
  if (!isAbsolute(cwd || '') || !isDir(cwd)) throw new Error('Claude Code needs a folder to work in, and that one isn\'t there.');
  let scratch;
  try { scratch = mkdtempSync(join(tmpdir(), 'orbit-claude-')); chmodSync(scratch, 0o700); }
  catch (e) { if (scratch) rmSync(scratch, { recursive: true, force: true }); throw new Error(`Orbit couldn't prepare Claude Code's private scratch folder (${e.code || e.name}).`); }
  let realCwd; try { realCwd = realpathSync(cwd); } catch { rmSync(scratch, { recursive: true, force: true }); throw new Error('Claude Code needs a project folder that can be resolved safely.'); }
  keepScratch(scratch);
  const outsideFileQuestion = async ({ tool_name, tool_input }) => {
    const tool = String(tool_name);
    if (!FILE_TOOLS.has(tool)) return {};
    const recursive = RECURSIVE_FILE_TOOLS.has(tool);
    return recursive || !fileToolInside(tool, tool_input || {}, realCwd) ? {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: recursive ? 'Search can follow paths outside the project folder Orbit gave Claude.' : 'This file is outside the project folder Orbit gave Claude.' },
    } : {};
  };
  const cleanupScratch = () => removeScratch(scratch);
  const sent = new Set();        // our messages that no result has answered yet, by uuid
  let q = null, up = false, closed = false, id = resume || null, busy = false, stopping = false, held = null, timer = null;
  let running;                                      // the model it says it uses
  const uses = new Map(), decided = new Map(), steps = createSteps();      // for the activity log: each tool call, and who let it through
  const written = new Set();        // files this session has written and had allowed: a command naming one shows it (scriptsIn)
  const asks = new Map(), inbox = []; let wake = null, shown = null;        // asks: in the order they came; the panel has room for one

  const reply = (text, failed = false) => { clearTimeout(timer); held = null; busy = stopping = false; onMessage({ type: 'reply', text, ...(failed ? { failed } : {}) }); };
  function next() { if (shown || !asks.size) return; const [key, a] = asks.entries().next().value; shown = key; onMessage({ type: 'ask', id: key, text: a.text, stepId: a.toolUseID }); }
  function settle(key, allow, tooLong) {
    const a = asks.get(key); if (!a) return false;
    asks.delete(key); a.answer(allow, tooLong); if (shown === key) { shown = null; onMessage({ type: 'ask_closed', id: key }); next(); }
    return true;
  }
  // The ones nobody has seen go first, so none of them comes up in between.
  const refuseAll = () => { for (const k of [...asks.keys()].reverse()) settle(k, false); };
  const interrupt = () => q?.interrupt().catch((e) => log(`interrupt: ${e.name}`));

  async function* words() { for (;;) { while (inbox.length) yield inbox.shift(); if (closed) return; await new Promise((r) => { wake = r; }); } }

  function canUseTool(tool, input, { signal, blockedPath, toolUseID } = {}) {
    if (closed || stopping || !busy || signal?.aborted) return Promise.resolve({ behavior: 'deny', message: DENIED });   // no turn of ours is running: nothing is allowed
    if (handsOnly && !hand(tool)) return decided.set(toolUseID, 'refused'), Promise.resolve({ behavior: 'deny', message: ONLY_HANDS });
    if (READ_TOOLS.has(tool) && fileToolInside(tool, input, realCwd, blockedPath)) return decided.set(toolUseID, 'rule'), Promise.resolve({ behavior: 'allow', updatedInput: input });
    if (hands?.asks === true && hand(tool) && asksItself(hand(tool), input)) return decided.set(toolUseID, 'rule'), Promise.resolve({ behavior: 'allow', updatedInput: input });
    const scripts = tool === 'Bash' && typeof input.command === 'string' ? scriptsIn(input.command, cwd, written, cwd) : undefined;
    const text = question(tool, input, { blockedPath: filePathOutside(tool, input, realCwd, blockedPath) || blockedPath, cwd: realCwd, scripts });
    if (text === null) { decided.set(toolUseID, 'refused'); onMessage({ type: 'progress', text: `Claude asked to use ${line(hand(tool) || tool)} with more than can be shown whole, so the answer was no.` }); return Promise.resolve({ behavior: 'deny', message: TOO_LONG }); }
    let frozen = input; try { frozen = structuredClone(input); } catch { try { frozen = JSON.parse(JSON.stringify(input)); } catch {} }   // what is allowed is what was shown, even if the caller mutates its object
    return new Promise((ok) => {
      const key = randomUUID();
      const gone = () => settle(key, false);
      asks.set(key, { text, toolUseID, answer: (allow, tooLong) => { signal?.removeEventListener('abort', gone); steps.answer(toolUseID); decided.set(toolUseID, allow === true ? 'you' : 'refused'); const file = WRITES.test(tool) && (input.file_path || input.notebook_path); if (allow === true && file) written.add(file); ok(allow === true ? { behavior: 'allow', updatedInput: frozen } : { behavior: 'deny', message: tooLong ? TOO_LONG : DENIED }); } });
      signal?.addEventListener('abort', gone, { once: true }); steps.ask(toolUseID);
      next();
    });
  }

  function hear(m, starting = false) {
    if (m.session_id) id = m.session_id;
    if (m.type === 'system' && m.subtype === 'init') {
      if (typeof m.model === 'string') running = m.model;
      // Asked for below. If it isn't so, the person wouldn't be asked, so this session must not go on.
      if (m.permissionMode !== (auto ? 'auto' : 'default')) throw new Error(auto ? 'Claude Code wouldn\'t start in auto mode, so Orbit closed it. Switch to “Ask me” in the Model view.' : 'Claude Code didn\'t start in the mode that asks you first, so Orbit closed it.');
      if (handsOnly) {
        if (!Array.isArray(m.tools) || (hands && !m.tools.length)) throw new Error(UNVERIFIED_HANDS);
        const more = m.tools.filter((name) => typeof name !== 'string' || !hand(name));
        if (more.length) throw new Error(`Claude Code has other tools than Orbit's hands (${line(more.join(', '))}), so Orbit closed it.`);
      }
      for (const s of m.mcp_servers || []) if (s.name === HANDS && s.status === 'failed') onMessage({ type: 'status', text: 'fastagent didn\'t start, so Claude can\'t use the screen' });
      // A turn of its own (something it had left running has finished): nobody is watching and there is no Stop on the orb, so it doesn't run.
      if (!starting && (stopping || !busy)) interrupt();
      return;
    }
    if (m.type === 'system' && m.subtype === 'permission_denied') return void decided.set(m.tool_use_id, 'refused');
    if (m.type === 'assistant') for (const b of m.message?.content || []) if (b.type === 'tool_use') { steps.begin(b.id); onStep?.(b.id, b.name); uses.set(b.id, { tool: b.name, what: b.name === 'Bash' ? `Running ${b.input?.command}` : doing(b.name, b.input) }); }      // the log keeps more of a command than the status shows
    if (m.type === 'user') for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (b.type !== 'tool_result' || !uses.has(b.tool_use_id)) continue;
      onMessage({ type: 'did', stepId: b.tool_use_id, ...uses.get(b.tool_use_id), ...(b.is_error ? { ok: false, error: wrong(textIn(b.content)) } : { ok: true }), ...steps.end(b.tool_use_id), by: decided.get(b.tool_use_id) ?? (auto ? 'auto' : 'rule') }); uses.delete(b.tool_use_id); decided.delete(b.tool_use_id);
    }
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      for (const b of m.message?.content || []) {
        if (b.type !== 'text' && b.type !== 'tool_use') continue;
        // Its last words are the answer, and come again with the result; so words are passed on once something follows them.
        if (held) { onMessage({ type: 'progress', text: held }); held = null; }
        if (b.type === 'text') held = b.text.trim() || null; else onMessage({ type: 'status', text: doing(b.name, b.input) });
      }
      return;
    }
    if (m.type !== 'result') return;
    refuseAll();
    // Which message is this the answer to? Claude Code also ends turns that nobody asked for, and those are not our answer.
    const named = m.user_message_uuids || (m.user_message_uuid ? [m.user_message_uuid] : null), ours = named ? named.filter((u) => sent.has(u)) : [];
    const answer = named ? ours.length > 0 : sent.size > 0 && !(m.queued_turn_count > 0) && (!m.origin || m.origin.kind === 'human');
    if (!stopping && !answer) { held = null; return; }
    if (named) for (const u of ours) sent.delete(u); else sent.clear();
    if (stopping && m.queued_turn_count > 0) return void interrupt();        // words that were still waiting are stopped too
    if (stopping) { sent.clear(); return reply('Stopped.'); }
    if (m.subtype === 'success' && !m.is_error) reply(m.result || 'Done.');
    else reply(trouble(m.result || (m.errors || []).join('; ')), true);
    if (sent.size) busy = true;
  }
  const trouble = (t) => (/\/login|not logged in|invalid api key|authentication/i.test(t) ? NO_LOGIN : `Claude Code couldn't finish: ${line(t || 'it didn\'t say why', 300)}`);
  const startupTrouble = (t) => {
    if (up || process.platform !== 'linux') return trouble(t);
    const paths = (env.PATH || env.Path || '').split(delimiter).filter(isAbsolute);
    const has = (name) => paths.some((path) => runs(join(path, name)));
    const sandboxFailure = /sandbox required but unavailable/i.test(t);
    const reportedMissing = sandboxFailure && {
      bwrap: /(?:bwrap|bubblewrap) not installed/i.test(t),
      socat: /socat not installed/i.test(t),
    };
    const missing = ['bwrap', 'socat'].filter((name) => reportedMissing?.[name] || (!has(name) && t === 'Claude Code process exited with code 1'));
    if (!missing.length) return trouble(t);
    const names = missing.map((name) => name === 'bwrap' ? 'bubblewrap (bwrap)' : 'socat');
    return `Claude Code's Linux sandbox needs ${names.join(' and ')}. Install ${names.join(' and ')} with your Linux package manager, then restart Orbit.`;
  };

  async function run() {
    let sdk; try { sdk = await load(); } catch (e) { log(`sdk: ${e.code || e.name}`); throw new Error(NO_SDK); }
    if (!claude) throw new Error(NO_CLAUDE);
    if (closed) return;
    const here = handsOnly ? { allow: [], hint: '' } : desktop(env);
    q = sdk.query({ prompt: words(), options: {
      cwd, resume, model, pathToClaudeCodeExecutable: claude, env: { ...cleanEnv(env), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }, canUseTool,
      sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
        filesystem: { denyRead: ['/'], allowRead: [...new Set([...RUNTIME_PATHS.map((p) => { try { return realpathSync(p); } catch { return p; } }), realCwd, scratch])], allowWrite: [realCwd, scratch] }, network: { covers: 'everything', allowedDomains: [], deniedDomains: ['*'], strictAllowlist: true } },
      permissionMode: auto ? 'auto' : 'default', permissionPrompts: 'host', settingsDelivery: 'initialize',
      ...(handsOnly ? { tools: [], skills: [], strictMcpConfig: true } : {}),
      settingSources: handsOnly ? [] : trusted ? ['user', 'project', 'local'] : ['user'],
      systemPrompt: { type: 'preset', preset: 'claude_code', ...(here.hint || hands?.asks ? { append: [here.hint, hands?.asks && USE_HANDS].filter(Boolean).join('\n\n') } : {}) },
      hooks: { PreToolUse: [
        ...(handsOnly ? [{ hooks: [onlyHands] }] : [{ hooks: [outsideFileQuestion] }]),
        ...(hands?.asks && !handsOnly ? [{ matcher: 'Bash', hooks: [noFastagent] }] : []),
      ] },
      allowedTools: here.allow,
      disallowedTools: ['AskUserQuestion'],        // the orb has Allow / Don't only; Claude asks in its answer instead
      ...(hands ? { mcpServers: { [HANDS]: { type: 'stdio', command: hands.command, args: hands.args || [], env: hands.env || {} } } } : {}),
      stderr: () => log('claude wrote to stderr'),
    } });
    const initial = await q.initializationResult();
    if (closed) return;
    if (handsOnly) {
      if (!initial.commands?.some((command) => command.name === 'effort' && command.builtin === true)) throw new Error(UNVERIFIED_HANDS);
      // The control handshake has no tool list. This local, read-only command emits system/init without a model turn.
      inbox.push({ type: 'user', message: { role: 'user', content: '/effort status' }, parent_tool_use_id: null });
      wake?.();
    } else { up = true; onChange(true); }
    let checkedTools = false;
    for await (const m of q) {
      if (closed) return;
      if (up) { hear(m); continue; }
      if (m.type === 'system' && m.subtype === 'init') {
        hear(m, true);
        checkedTools = true;
      } else if (m.type === 'result') {
        if (!checkedTools || m.subtype !== 'success' || m.is_error || !m.modelUsage || Object.keys(m.modelUsage).length) throw new Error(UNVERIFIED_HANDS);
        up = true; onChange(true);
      }
    }
    throw new Error('Claude Code ended.');
  }
  function end(why) {
    if (closed) return; closed = true;
    refuseAll(); wake?.(); try { q?.close(); } catch {}
    cleanupScratch();
    const was = up; up = false;
    clearTimeout(timer); const told = busy; if (told) reply(why || 'Stopped.');
    if (was || why) onChange(false);
    if (why && !told) onMessage({ type: 'status', text: why });
  }
  run().catch((e) => { if (closed) return; log(`claude: ${e.name}`); end([NO_SDK, NO_CLAUDE].includes(e.message) || /Orbit closed it/.test(e.message) ? e.message : startupTrouble(e.message)); });

  return {
    get up() { return up; },
    get id() { return id; },
    get model() { return running ?? model; },
    say(text) {
      text = String(text ?? '').trim();
      if (!up || stopping || !text) return false;
      busy = true;
      const uuid = randomUUID(); sent.add(uuid);
      inbox.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, uuid }); wake?.();
      return true;
    },
    send(m) {
      if (m?.type === 'answer') return m.id === shown && settle(m.id, m.allow === true, m.tooLong === true);
      if (m?.type !== 'stop' || !busy || !up) return false;
      if (stopping) return true;
      stopping = true; inbox.length = 0; refuseAll(); interrupt();
      timer = setTimeout(() => end("Claude Code didn't stop when asked, so I closed it."), stopMs);
      return true;
    },
    close() { end(); },
  };
}
