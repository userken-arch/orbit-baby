# Orbit is the body. The person chooses the brain.

Research notes from 27 December 2026. A proposal for after the current [work list](../TODO.md), with no change to the project rules.

## What should the body do?

Imagine someone asking Orbit to find a flight and get them home before Monday morning. Nobody building Orbit needs to have flown. The brain can ask which airport, investigate fares, compare arrival times and explain a trade-off. The body can read the page, carry the exact dates and prices between steps, fill fields and check what changed. The person decides whether to buy, after seeing the exact booking and total.

A useful test of the design is whether those same parts would work for a train ticket or a doctor's appointment without teaching Orbit either trade.

| Part | Responsibility to aim for |
| --- | --- |
| Orbit, the face | Show what is happening, what needs a decision and how to stop. |
| fastagent, the senses and hands | Read controls or pixels, act on the intended target, observe the result. |
| Shared code in Orbit | Keep the conversation and permissions consistent across brains. Carry facts and private values without making the model copy them. |
| The chosen brain | Interpret the goal, plan across unfamiliar situations, resolve trade-offs and ask when intent is unclear. |
| The person | Choose the brain, control memory and decide consequential actions. |

See [parts](parts.md) for what exists and [memory](memory.md) for the longer plan. Keep the same protections whichever brain proposes a step. A model's confidence, a saved procedure or words on a page cannot grant permission.

## A separate computer-use lab

Proposed home: a sibling project named `computer-use-lab`. Use fastagent through its existing commands. Keep experiments, adapters and results there. Leave Orbit and fastagent unchanged. Start with isolated test profiles and made-up data. Keep personal screens, logins, everyday settings and Orbit’s held-back tasks out of the lab.

**First question.** When does a small local model help more than code alone? If a control has a unique exact name, let code find it. Then try an unfamiliar request such as “who can see my profile?” against differently worded menus. Include ambiguous cases where the right result is to ask or stop.

1. Solve each task through fastagent with code first. Check the resulting page or field independently. A successful click report alone proves little. If the page stays unchanged, stop and diagnose. Never repeat a consequential action to find out whether it worked.
2. On matched tasks compare numbered controls, screenshots alone and both together. Start with one persistent session. Count a human or script rescue separately from an unaided success.
3. Compare a small local model choosing one target, a larger planner delegating that same choice, and the planner acting alone. Keep the task and tools fixed. Test unfamiliar layouts, canvas controls, interruptions and a request that must leave a button untouched.
4. Compare a screenshot after each action with local change detection that waits for a stable view. Measure missed changes and CPU use too. Continuous video input remains an open question.
5. Rotate order and repeat. Record successes out of attempts, wrong actions, correct stops, interventions, cold start, median time to first action and completion, peak memory and model calls. Separate observation, inference and execution. Record failures even when the final task succeeds.

For a first local vision trial, try Mage-VL-Cowork 4B with its vision projector, then Qwen3-VL 2B if available. Check fit and latency on an 8 GB CPU machine. Compare against Terra at Low effort. Test Sol and Astra on the same tasks before claiming an advantage. OSWorld can suggest harder tasks. These pilots have no OSWorld score.

## What the pilots established

Exploratory observations from the session, outside Orbit’s benchmark. Keep them out of router rankings.

- **Terra, one observation per layout.** Across three layouts, screenshots and hybrid each passed 9/9 checks. Numbered controls passed 6/9. The missing three were canvas targets absent from the snapshot. Skipping them was sensible. Median total times were 12.09, 11.97 and 11.09 seconds respectively. Structured runs did less work. One High effort run took 19.31 seconds and passed 3/3.
- **Terra, persistent screenshot loop.** Two four-click route tasks ended in the right state with no wrong button presses, in 20.73 and 19.81 seconds. Only the second required discovering the detour from the screen. Later responses averaged about 2.7 seconds including final verification. Different tasks and session setup prevent attributing the speed difference to persistence alone.
- **Qwen2.5-Coder 1.5B, local, text only.** It chose the search field and the right search suggestion, missed the submit control and missed the next article link with both 130 and 15 choices. After help it read the elevation correctly. The smaller list was selected by hand. This was assisted and says little about a vision model.
- **Question for fastagent.** On Wikipedia, some clicks reported success while the current URL stayed unchanged. Direct navigation worked. Reproduce with a controlled page and check for delayed navigation or a new tab before assigning a cause.

Bring back a proposal only when the same test shows what improves, what gets worse and which component should change. A useful lab result may be that the existing code is enough.
