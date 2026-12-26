# What others do about memory

Looked up on 26 December 2026, for [memory.md](memory.md). **Mostly from search summaries, not whole pages:** open the source before you build on a line. These things change often.

## The chat apps

| | ChatGPT | Claude |
|---|---|---|
| Keeps what it is asked to | yes, "saved memories" | yes |
| Uses past chats | yes, can be turned off | yes: searches them, and links to the chats it used |
| How it is kept | a list, and a summary; a newer system is replacing the older one | topics, written while you talk; read and changed in Settings, or by saying so |
| Projects | chats in a project (at least some kinds) see only each other | a memory for each project |
| A chat that isn't remembered | Temporary Chat | Incognito; memory can also be off for one chat |
| Deleting | **deleting a chat doesn't delete the memory saved from it** | pause (keeps it) and reset (for good) are two things |

What we take: topics on one page, changing by saying so, links to the old chat, `/private`, and asking about the notes when a chat is deleted.
Sources: [OpenAI, Memory FAQ](https://help.openai.com/en/articles/8590148-memory-faq), [OpenAI, saved memories](https://help.openai.com/en/articles/11146739-how-does-reference-saved-memories-work),
[Claude, chat search and memory](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context).

## How memory is built: the layers

From Anthropic's [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory) (read twice in full), and how we use it:

1. **A short page, always there.** Ours: about ten lines on the person.
2. **Topics below it,** fetched when they fit. Theirs: the model looks. Ours: code finds them for every model; a strong one may look further itself.
3. **Past conversations at the bottom,** searched when needed. Ours: only with history on.
4. **Tidying up afterwards,** checking notes against what was really said. Ours: a strong model, and only with history on. Not decided how.

Their numbers for finding things: search and notes together 61%, search alone 53%, notes alone 48%. So history does add something, and notes alone still go a long way.

## Searching

- Plain search in the original words first (47% against 42% for GPT-4o-mini's own notes, and the order changes with the model): [MemDelta](https://arxiv.org/html/2606.29914v1), a preprint.
- OpenClaw searches by meaning and by words together: [its docs](https://docs.openclaw.ai/concepts/memory). By words alone misses "resume" when the note says "CV". Try words first, then measure whether meaning is needed: it takes another model.
- Small models in particular: MemFlow, next part.

## Small models: MemFlow

[arXiv 2605.03312](https://arxiv.org/html/2605.03312), a preprint of May 2026. Read by a helper agent: the first third and the main table word for word, the rest only as a summary.

The same very small model (Qwen3, 1.7B, nothing trained) with different kinds of memory, average over three tests:

| | Right |
|---|---|
| Everything put in front of it | 29.0% |
| The model runs its memory itself (as in MemGPT) | 30.9% |
| Plain search picks what fits | 46.2% |
| MemFlow: code does nearly all of it | 52.4% |
| For comparison, GPT-4o with a limited amount of text / with nearly all of it | 61.3% / 74.3% |

- **What code does there:** finds the notes, sorts them by date, counts days, leaves out what is old. The model says what kind of question it is (only if rules can't), and answers. At most four calls to the model.
- **A little text that fits beats a lot:** about 2,200 tokens against 8,600.
- **The strong model gained from more text** (61 to 74), the small one didn't get far with it. So the amount goes by the model.
- **What it doesn't show:** its models are far smaller than those Orbit uses (30B and more), and no strong model was tried with MemFlow. Its weak spots, from the summary only: facts that change, and questions with two parts.

## What goes wrong

- Notes that don't fit, or are out of date, make answers worse: [PersistBench](https://arxiv.org/html/2602.01146), a preprint. In another test (MemSyco-Bench) a misleading memory took DeepSeek V4 Flash from 56% to 40%.
- Memory can make a model agree with the person too much: [TechCrunch, June 2026](https://techcrunch.com/2026/06/10/how-memory-tools-can-make-ai-models-worse/). Nothing in our plan answers this yet.

## Open source

| | How it keeps things | Licence |
|---|---|---|
| OpenClaw | plain text files, search on top | not looked up |
| Basic Memory | plain text files | AGPL-3.0 |
| Letta | blocks that the model edits | Apache-2.0 |
| Graphiti | a graph with times; needs a database and a model for every note | Apache-2.0 |
| Mem0 | vectors | sources disagree |

From [a comparison](https://geekflare.com/open-source/ai-agent-memory/) and [a review of Basic Memory](https://zby.github.io/commonplace/agent-memory-systems/reviews/basic-memory/). Check the licence file itself before taking any code.
