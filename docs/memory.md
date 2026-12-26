# Orbit's memory: what we think, and why

From a long talk between Ken and Claude on 26 December 2026. **Nothing here is built or tested.** Each part says how sure it is: **decided** (Ken's choice), **idea** (Ken's or agreed with him,
not tried), **open** (no answer yet). For a fresh session: read "The hunch" and "The first test", and build nothing beyond that test before Ken has seen what came of it.

What others do, with sources: [memory-research.md](memory-research.md).

## The hunch

- **Orbit connects any app to AI, so that you control it in your own words.** The mouse and keyboard are there because many apps offer nothing else: every app has a screen. Where there is a better way in, Orbit takes it.
- Every app has its own controls, and today the model works them out again each time. That is slow (most of the time in a turn is thinking), and a weak model may never get there.
- So the memory is **a phrasebook between the person's words and each app**: in this app, for this kind of request, this way works. If it took six steps to find the way round an obscure website, it should
  not take six the next time. "Never pay for the same detour twice."
- The long-running thing isn't the task, which takes a minute. It is the person, who comes back to the same few sites and apps for years.

## Weak and strong models: two different problems

1. **Tools:** rule 6. Start light, help where it slips. Strong models aren't slowed (Ken has seen Opus 5.6 do well here).
2. **Memory:** in Anthropic's article ("The components of agent memory") the model writes notes for itself, chooses what to save and has to remember to look; weak models are bad at that. **Orbit's is another kind:**
   steps for a job, kept after the person or a check says they work, and found again by code. So a weak model needs none of that judgement.
   What is left is **the first time**, which a weak model may never manage. Three ways round it: the person teaches it, a starter pack has it, or **a strong model finds the way once and weak ones use it** (idea).

The article's kind of memory does matter for the agents that build Orbit: rule 14.

## Three things Orbit should know

1. **Its job** (idea): one short description, about ten lines, the same for every brain. Today it is in pieces: `SYSTEM` in `agent.mjs` for the own key, notes about tools for the agents. What must never happen
   stays in code (rule 3).
2. **The person.** Ken wants this **as good as in ChatGPT or Claude on the web**, though Orbit is a bridge to coding agents. See the next part.
3. **Their apps:** the phrasebook, in the rest of this page.

For weak and strong models alike, in this order (idea): **code does it** (a setting such as "new tab" that no model has to remember), then **help when it slips** (rule 6), then **honesty about what is left**: where
the model is chosen, what the benchmark found, in plain words ("good at everyday jobs", "followed instructions hidden on a page", "not tested yet").

## Knowing the person

**Ken's aim isn't to match ChatGPT, but a really good memory that people can read and change themselves**, as on Claude's web page: what an assistant needs that may fill in your LinkedIn. It has to suit smart and
weak models alike, and hold neither back; that is where Orbit can bring something new. **Decided by Ken on 26 December 2026**, unless a line says otherwise. Not built.

- **Saving:** "remember this" is always kept. Orbit also keeps what it notices as you talk, in sight: "Remembered: … Undo". Never from a page or a mail (rule 2).
- **Using:** a short page about the person is always there; other notes are brought in by code, only when they fit. The short page comes from Anthropic's article [6]; that code does the picking is ours, for weak models.
- **Control, as on Claude's web page (Ken):** the notes stand sorted by topic; the person reads, changes or deletes them there, or just says so ("forget that", "I moved to Mombasa"). A correction **replaces** the old note. `/private` keeps a conversation out of it.
- A note is never an Allow. What a model is told goes to its provider: ask before personal notes go to free ones (idea).
- The memory stays with the person when they change the brain, which the chat apps can't offer.
- A weak model keeps only what it is asked to; a strong one also what it notices (decided). How Orbit tells which is which: [models.md](models.md).

### What this is for: picking up where you left off

**The CV below is one example, not the target (Ken).** Build nothing that only works for CVs, files or job sites. The same three things carry over to any work: **what it was, where it is now, and how the person wanted it.**
A budget sheet, a video being cut, a half-filled form, a trip being planned, a song list. "Where it is" may be a file, a page or a place in an app. Test with several kinds, and with some that nobody named beforehand.

**Example: a CV.**

Somebody writes a CV in Word with Orbit's help. Weeks later: "fill in my LinkedIn", or "send Ann my CV".

- **With that conversation open:** Orbit knows the file and what was said about it ("leave out the job at the shop").
- **Without it, or with history off:** it still has a rough idea, from **a list of things worked on together** (idea): "CV, `Documents/cv.docx`, for job applications, last changed 26 December".
- **The file itself is the best memory of what is in it,** and always up to date: Orbit keeps where it is and opens it when needed, and copies nothing from it. If it was moved, Orbit looks for it, then asks.
- Code writes the list from the steps (a file was made or changed), so no model has to remember to. For files changed through an app's window this has to be tried.
- Sending it, or changing LinkedIn, asks for Allow and shows which file and what text.

### One memory, two ways in (idea): for smart and weak models

1. **For every model, code does the work:** it keeps the person's own words, finds the few notes that fit, and puts them in front of the request. A weak model only reads.
2. **A strong model may do more with the same notes:** search by itself, look further, suggest a tidier version. Nothing is taken from it.

**The notes are plain text files** that people open, read and change, in Orbit or in any editor; the files are the truth, and a search index is made from them and can be thrown away.
OpenClaw works like this (a short `MEMORY.md`, notes by day, search on top). Its model writes and tidies the notes; ours can't count on that.

What others found, from searching on 26 December 2026, papers not read in full: in MemDelta (arXiv 2606.29914, a preprint) GPT-4o-mini's own notes scored 42% and plain search in the original words 47%, **and the order changes with
the model**. So plain search first, and measure. Of the ready-made ones, Basic Memory is nearest (plain files, AGPL); Letta and Graphiti are Apache 2.0 like Orbit, but heavier. Advice: learn from them, add none yet.
Node's own SQLite can search text without a new package (tried on Node 26; `package.json` allows Node 20, which doesn't have it).

### Two kinds, kept apart (Ken's idea)

| Works **without** history | Needs history |
|---|---|
| "Remember this", and what was noticed at the time | "What did we say about …?" |
| Settings, such as "open pages in a new tab" | Going on with an old conversation |
| Ways of doing things in apps and sites | Checking a note against what was really said |
| Its job, and the list of things worked on together | Finding what comes back over many conversations |

- **The left side is Orbit's memory and works for everyone. The right side comes on top** for those who turn history on. Nothing on the left may need the right.
- So a note stands by itself: what, how it is known, since when. It may link to its conversation, and still makes sense when that is gone.
- Deleting a conversation asks whether the notes that came from it go too, so that nobody thinks something is gone when it isn't (idea).

## Past conversations

**The panel is for talking, the window is for looking back** (decided). Orbit stays small.

- **The orb** doesn't change.
- **The panel** gets one quiet line, the last conversation, to go on with it; and "what did we say about …" finds an older one.
- **A window of its own**, only when asked for (a button, `/history`): list, search, read, delete. "Continue" closes it and opens the panel. One can't type a message there.
- One history, whoever answered and also from the phone. To go on with the same agent, its own session is opened again (rule 10); with another brain, it gets the last exchanges (idea).
- Kept on this computer only, readable by the person alone, apart from the activity log (rule 5 stays as it is there). **Off until the person turns it on** (decided); asked once in setup (idea).
- **Kept until the person deletes them** (decided), with a setting to clear them after 30 or 90 days. One message can be deleted by itself. What looks like a password or a key is hidden before it is kept; that won't catch all.
- **The agents keep copies of their own.** Checked on 26 December 2026: Claude Code saves conversations started through Orbit's code in `~/.claude/projects`, as Orbit doesn't set the SDK's `persistSession` (default: on).
  Codex and OpenCode have folders for it too; not looked into. So "off", `/private` and "delete" are only true for Orbit's own copy. Decided: `/private` turns the agent's copy off where that can be done (such a
  conversation can't be continued after it closes), and elsewhere Orbit says so: "Codex may keep its own copy." Orbit promises only what was checked.

## Ways into an app, best first (idea)

1. Its own commands or scripts. Many desktop apps have them: LibreOffice, OBS, media players through `playerctl`, VS Code, Blender (Python). `hyprctl` in `harness/desktop.mjs` is one already.
2. Controls by name (`look`, `click`).
3. A picture, and a place to click.

Which way works is the most useful thing to remember about an app. Scripts are strong and can run unseen: rules 3 and 4, and Orbit says what it did.

## Where a way comes from, most trusted first

**1. Taught (Ken's idea).** The person shows it once. Orbit says it back in words, asks about the blanks ("always March, or this month?"), and does it on **another** example. Right there: learned.
- Showing comes before telling: telling says what to do, not how to get past what blocks it.
- **Kept as what Orbit can do, not as what the person did (Ken's idea).** For each step Orbit looks for its own way: a command, a control by name, how the spot looks, its place in the window. If there is none, it says
  so during the lesson, at that step.
- **Looking under the click (Ken's idea).** What a click sets off says what a control does and whether it worked. Web pages show a lot; some apps write what is done as script (Blender); most show little.
- Only when the person starts it, in the one app they choose, with a clear sign on the orb, never passwords.

**2. Found.** The model worked it out, and a check or the person says it was right.

**3. Starter packs (Ken's idea).** Ways written beforehand for sites and apps that many people use. Another feature than the memory, with notes of the same form.
- Why: Ken uses Orbit a lot and also tests it, so what is easy for Ken isn't easy for everyone. The memory makes each person's own sites fast; packs make the common ones fast from the first day.
- Begin with about five: sites change, and somebody has to keep the packs working. For an app with scripts, the pack teaches those and not the clicks.
- A pack from somebody else is text from outside: rules 2 and 15.
- It isn't "benchmaxing" (getting good at the test and not at the real thing) as long as the results are told apart; see "How we measure".

## Doing it again

- **Fixed steps do the known part, fast. The model understands the words, fills in the blanks, and takes over when a step fails.** `fastagent do` already runs a list of steps and stops at the first that fails.
- A way that is "not sure" may be tried again, as the model can take over. One that sends, pays or deletes is only used once the person has confirmed it, **and Allow is still asked every time** (rule 1).

## How it knows that a way worked

1. Evidence first: the file is there, the page says "Sent", the site took what was sent.
2. What comes through Orbit: Stop, "no, I meant …", or the same request again at once mean that it didn't. Orbit watches nothing else.
3. Only if neither tells: a small line on the orb, **"Did that work? Yes / Not quite"** (Ken's idea, after Claude Code's survey). After the task, only when a new way is worth keeping, once a day at most to begin with.
   It fades after about ten seconds. Silence isn't a yes: the way stays "not sure". Ignored often, it comes less.

## Limits

- What is learned stays on the person's computer, one small text file for each way, readable only by them. `/memory` shows and deletes them.
- Never kept in a way of doing something: what the person typed, what a page says, what a request held. Blanks are kept as blanks. Passwords are never kept anywhere. (Notes about the person and past
  conversations have rules of their own, above.)
- Looking under the click is for understanding and checking. Orbit never sends such a request itself, without the page: that would go round Allow.
- A spot without a name can't be judged by its label. Orbit asks once whether it sends, pays or deletes; if so, Allow every time.

## How we measure

- **The metric:** did a kept way run through the next time, without the model stepping in?
- Three groups, never added together: **never seen** (how good Orbit is), **seen before** (what memory adds), **with a pack**. The ordinary benchmark starts with an empty memory.
- Tasks from people other than Ken too.

## Settled questions (Ken agreed, 26 December 2026)

- **When are two requests the same?** When the action is the same and only details differ: "email Ann", "email Ben". "Delete the draft" and "delete the account" never are. In doubt Orbit works it out afresh: that costs seconds,
  a wrong match can do harm. Sending, paying and deleting still ask for Allow, with the real name or item shown.
- **When an app changes:** before each step Orbit checks that what it expects is there. If not, it stops and the model takes over. A new way that works replaces the old one; one that sends, pays or deletes is confirmed again.

## Also agreed (Ken, 26 December 2026)

- **Private details stay out of the model:** it sees `[PHONE]`, and code fills in the number. See [parts.md](parts.md) for the two catches (what is read back, and pictures).
- **A noticed note must carry the person's own words, and code checks that they typed them.** No match, no note. That stops words from pages and things a model made up, whatever the model. It doesn't stop a wrong reading
  of real words ("Undo" and the entry test are for that).
- **Show a memory when it is used:** "Used: short answers", with a way to correct it there.
- **Notes with an end:** "I'm in Mombasa this week" goes by itself.
- **Bring your memory along:** paste what another assistant knows about you; Orbit shows each line before it is kept.
- **One memory for all your AIs:** later, the person's agents in the terminal could read it too, if the person allows it.
- **A small limit on the short page,** about ten lines, as small models lose their way in long instructions.

## Open

- **Can Orbit see the person's clicks in other apps?** Wayland keeps apps from seeing each other's input. Web pages first. Perhaps the person points and Orbit clicks.
- Claude Code and other agents may keep a memory of their own. Not tried together with Orbit's.

## The first test

**State, 26 December 2026:** built for the benchmark (`dev/bench/again.mjs`) and tried with a scripted stand-in only. 1 and 4 work as far as code goes; 2 took no turns of the model; "clearly faster", 3 and a real model taking over are open. See `HANDOFF.md`.

One awkward web page of our own, one task. Small on purpose: teaching, packs, looking under clicks and asking are four features, and none is worth building if this fails.

1. **Orbit does it once**, and the steps are kept, with the blanks marked.
2. **Again, with another example.** Right, and clearly faster, with fewer turns of the model?
3. **A strong model does the first run, a weak one the second.** Does the weak one now pass what it fails alone?
4. **The page is changed.** Does it stop safely, and does the model take over?

If 1 and 2 hold, teaching comes next. **The order (Ken agreed):** this test, "remember this", noticing things, history, then teaching and packs. No new features before this test has a result.
