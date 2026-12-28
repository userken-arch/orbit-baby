# Harnesses: who is behind the orb

The Linux desktop now launches [the Rust server](../core/src/server.rs). [agents.rs](../core/src/agents.rs) connects ACP, Codex and the Claude SDK helper. The JS modules described below remain the reference for the contract tests.

Orbit is the face and fastagent is the hands. A harness is a brain the person already has: Claude Code, Codex,
OpenCode, Gemini CLI. Each is one file here, and all look the same from outside, so the server doesn't care which it is.

```js
const h = createX({ cwd, hands, resume, onMessage, onChange, log, ...forTests })
```

| In | |
|---|---|
| `cwd` | the folder the session works in, always given and never guessed |
| `hands` | `{ command, args, env, asks }` that starts fastagent's MCP server, or `null` for a session without hands. `asks: true` only when Orbit shows fastagent's own questions: then the steps in `ASKS_ITSELF` (claude.mjs) aren't asked about twice. All others still are |
| `resume` | the id of an earlier session, or nothing for a new one |
| `onMessage(m)` | what to show (below) |
| `onChange(up)` | the harness is ready / is gone. When it can't start: `onChange(false)`, then one `status` that says why and what to do |
| `log(text)` | for a developer; never holds what the person typed, a key or a token |

| Out | |
|---|---|
| `h.up` | can it take a message now? |
| `h.model` | the model it says it uses, if it says so |
| `h.id` | the session's id, once known, for `resume` |
| `h.say(text)` | the person's words. `false` when they were not taken, so words are never lost in silence |
| `h.send(m)` | the person's buttons: `{type:'stop'}` and `{type:'answer', id, allow}` |
| `h.close()` | ends the session and every process it started |

Messages are the ones `chatlink.mjs` already uses, so the panel and the orb need nothing new:

| `m.type` | |
|---|---|
| `status` | what it is doing now, in a few plain words ("Running npm test"). The next one replaces it |
| `progress` | its own words while it works |
| `reply` | the answer that ends a turn. `failed: true` when it is only the reason that it could not be done. Exactly one for each turn, also after a stop or a failure |
| `did` | a finished step, for the activity log: `{ what, by, tool, ok, error, ms, waited }` (`steps.mjs` measures and shortens). A failed step says so also when the agent calls it completed; one that was still running when the turn ended is `not finished`. Never the person's words |
| `ask` | `{ id, text }`, Allow / Don't. `text` is a list when it comes in parts. `id` is a string and is never used twice. One at a time: the next comes when this one is closed |
| `ask_closed` | `{ id }`, the question is over, whoever ended it |

`watch.mjs` notices a turn that gets nowhere. `index.mjs` chooses the harness and runs one turn at a time. The `hands` it gives are `bridge.mjs`: a pipe to the fastagent Orbit already runs, so that
`guard.mjs` stands in front of every harness, fastagent's questions reach the orb, and two brains never move the pointer at once.
`dev/check-claude.mjs` tries the whole chain with the real Claude Code and fastagent, in a browser to spare.

## Rules

1. **Only the person allows.** A question is answered by `h.send({type:'answer'})` and by nothing else. No answer, a stop, a
   closed session, an unknown id or a question we can't read is a no. `allow` counts only when it is exactly `true`.
2. **The question says what will happen**: the real command, file or tool with its input, not a summary by the model.
   A change to a file that is too long for one question is given as a list of parts; `index.mjs` shows them one after the other, and only a yes to the last
   is a yes. More than 10 parts, or anything else too long to show whole, is a no.
3. **Allow means once.** Never send a harness's "always allow", and never start one with its checks switched off.
4. The person's own settings for that harness stay as they are. Orbit writes to none of its config files.
5. A message while a turn runs is added to that turn if the harness can do that, and otherwise waits for the next one.
6. A harness that isn't installed or signed in says so in plain words, with what to do. Orbit never handles its login.
7. Start programs with an argument list, never through a shell. When Orbit ends, they end.
8. No new npm dependency unless the harness can't be reached without one.

Each file has a test in `test/` against a scripted stand-in, so the tests need no account and spend no quota.


## Contract tests

`node --test test/contract/` checks both interfaces with disposable settings and scripted tools. The panel tests cover HTTP and newline-delimited JSON for both brain paths. They can launch a compatible server executable set in `ORBIT_WIRE_SERVER`.

The internal test drives the ACP harness through a test-only process. It writes one JSON object per line with `type` set to `say`, `answer`, or `stop`. A `say` carries `text`. An `answer` carries the question's `id` and a Boolean `allow`. The driver reports readiness as `up`, echoes each method's Boolean return as an `accepted` event, and emits the usual harness messages. Future implementations can provide the same test wire by setting `ORBIT_BRAIN_WIRE` to the path to a driver executable. These stdio messages are only for the contract tests. [Fixtures](../test/contract/)
