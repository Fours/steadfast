# 0032. Provider-side context management is an adapter option, and its blocks are journaled and resent as they came

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** 7

## Context

[0031](0031-a-run-compacts-its-own-transcript.md) gave every run its own compaction: a summary, journaled, that replaces the transcript. It works on any model, but it can't do two things the providers can. On current Claude models, clearing old tool results from the conversation is an edit to earlier turns, which invalidates every later thinking block, and Steadfast never rewrites a response it journaled ([0010](0010-adapters-apply-their-providers-resend-rules.md)). The provider can do it on its own copy of the conversation, where it isn't an edit. And a provider's own compaction is summarized with what it knows of the model, earlier thinking included.

Milestone 7's open question 1 chose both, independent of each other. Open question 10 allowed an OpenAI feature only if the request stays the run's transcript, append-only, with its state in the response, since state kept only on OpenAI's side would make a run depend on something outside its journal ([0001](0001-a-run-is-a-persistent-actor.md)).

What the providers document, read 2026-12-05:

| Feature | Request | What comes back, and the rule for resending it |
| --- | --- | --- |
| Anthropic, compaction at a threshold ([compaction-threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold)) | Beta `compact-2026-01-12`. `context_management.edits` holds `{ type: 'compact_20260112' }`, with an optional `trigger` (`{ type: 'input_tokens', value }`, at least 50,000, default 150,000), `instructions` and `pause_after_compaction` | A `compaction` block at the start of the response's content, with the summary and a signature. Send the whole content back: the API ignores every block before the last compaction block. The top-level `usage` leaves out the compaction's own call, and a request's total is the sum over `usage.iterations` |
| Anthropic, tool result clearing ([context-editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)) | Beta `context-management-2025-06-27`. The `clear_tool_uses_20250919` edit, with `trigger` (default 100,000 input tokens), `keep` (default 3 tool uses), `clear_at_least`, `exclude_tools` and `clear_tool_inputs` | Nothing in `content`. A top-level `context_management.applied_edits` says what was cleared. The client keeps the full, unmodified history |
| Anthropic, compaction on demand ([compaction-on-demand](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand)) | Beta `compact-2026-09-04`. A top-level `compaction: { type: 'summarize' }`, which can't be combined with `context_management` | A response holding only a `compaction` block, which later requests must send first in `messages`, in place of what it summarized |
| OpenAI Responses, compaction ([compaction guide](https://developers.openai.com/api/docs/guides/compaction)) | `context_management: [{ type: 'compaction', compact_threshold }]`, the threshold at least 1,000 | A `compaction` output item with `encrypted_content`. For stateless chaining with `store: false`, append output items as usual. The guide suggests, as a latency tip, dropping items before the latest compaction item |

## Decision

**Each adapter takes its provider's context management as an option, left out by default.**

- `anthropicModel({ contextManagement: { compact, clearToolResults } })`. `compact` is `true` or `{ trigger?, instructions? }`, checked when the adapter is made: a trigger is an integer of at least 50,000, and instructions are non-blank. `clearToolResults` is `true` or an object in the API's own field names, sent as written with the adapter setting `type`, so the edit's fields can change in the beta without the adapter going stale. At least one must be set.
- `openaiModel({ contextManagement: { compact } })`, where `compact` is `true` or `{ trigger? }`, sent as `compact_threshold`, an integer of at least 1,000. The Responses API's compaction passes open question 10: requests stay stateless, the request is the run's whole transcript, and the compaction's state comes back in the response, encrypted, to be journaled.

**Each feature sends its own beta, and each edit goes in one `edits` array, clearing before compaction.** The docs don't say whether compaction and clearing can share a request, and no example has both. The SDK's own type for `edits` (`@anthropic-ai/sdk` 1.14.0) takes either, so the adapter lets the API judge, and a request it rejects fails as a `ModelError` that isn't retryable. Clearing goes first so a request clears what it can before it would summarize.

**What comes back is journaled verbatim and goes back as it came.** A `compaction` block or item is part of `raw`, like any block, and goes back where it came on every later call: the same array, with nothing added or removed. Nothing before it is left out, though both providers would accept that, so the request stays the run's transcript, and each request is a prefix of the next, which is what a cache reads. Anthropic's docs suggest a `cache_control` breakpoint on the compaction block. The adapter doesn't add one, since that would change the block, and its `cache` option already caches each request up to its last block.

**Usage counts what was billed.** The Anthropic adapter adds each `compaction` iteration's tokens, cache reads and writes included, to the response's `usage`, so `maxTokens` and costs count the summarizing call. The other iterations, such as `message`, are what the top-level fields already sum. So on a response that compacted, `inputTokens` is more than the context the model read, and a run that also sets its own `compactAt` compacts sooner after one. The TSDoc says so.

**A `compaction` stop reason reads as `paused`.** The adapter never asks to pause after compaction, but a response that stops so carries on as `pause_turn` does: the run sends the transcript back with nothing added.

**`applied_edits` isn't kept.** It's metadata about what the API left out of the model's view, outside `content`, and nothing in a later request depends on it.

**Compaction on demand isn't mapped.** Its block must be sent first in `messages`, in place of the turns it summarized, which is a transcript of a different shape from 0031's: an input and a summary in one user turn. It could later write 0031's summary on Claude, if T4's numbers show a reason.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Drop the turns before a compaction block or item when mapping | Both providers allow it, and it makes requests smaller, but the request would no longer be the run's transcript, and a mapping that depends on where the last compaction was is one more thing to get the same on replay. The API reads nothing from before the block either way |
| Clearing settings in camelCase, checked field by field | The edit is in beta, and its fields already differ between the docs and the SDK: the docs' table gives `clear_tool_inputs` as a boolean, and the SDK's type also takes a list of tool names. Passing the API's own names through, as `serverTools` and `thinking` do, can't go stale |
| Reject compaction and clearing together | The docs don't forbid it and the SDK's type allows it, so refusing would be a guess. The API's own error is the authority |
| Report Anthropic's top-level usage alone | The summarizing call is billed and can be large, so a token budget that left it out wouldn't bound what a run spends |
| Map OpenAI's `/responses/compact` endpoint | It returns a new context window to send in place of the old one, which isn't append-only, so open question 10 rules it out |

## Evidence

In `test/anthropic/context-management.test.ts` and `test/openai/context-management.test.ts`, with fake clients and recorded responses, no network (T3, 2026-12-05):

- **Each option's request.** `compact: true`, a trigger with instructions, `clearToolResults: true`, clearing's own fields, and both together each send the edits and betas above, beside the fallback beta or without it, streamed or not. A caller's later change to their objects changes nothing. Every bad option throws when the adapter is made. OpenAI's sends `context_management: [{ type: 'compaction' }]`, with `compact_threshold` when a trigger is set, still with `store: false`.
- **Journaled verbatim, sent back unchanged.** A run on `anthropicModel` whose first response opens with a `compaction` block journals that content as `raw`, with the compaction iteration's tokens in its usage, and the second and third requests send it back unchanged. A run on `openaiModel` does the same with a `compaction` item, sending everything before it too.
- **The cached prefix holds.** Each request begins with the one before it, unchanged, and the compaction turn is the very array the response kept, so nothing in it can drift.
- **Usage.** A compaction iteration's input, output and cache tokens are added, a `message` iteration's aren't, and a bad iteration is a `ModelError`.

Each was checked by breaking it: sending no context betas (5 tests failed), adding `cache_control` to a resent compaction block (4), ignoring the iterations (5), putting compaction before clearing (2), leaving the `compaction` stop reason unmapped (1), dropping OpenAI items before the compaction item (1), and sending OpenAI no `context_management` (4).

## Consequences

- A run on Claude can keep old tool results out of the model's view without invalidating its thinking, which Steadfast's own compaction can't, and nothing in the run, the journal, replay or the rehearsal changes: a compaction block is a block like any other.
- The options are betas. Their TSDoc names each beta, and a change to one is a change to the adapter, with this record superseded.
- The journal still holds everything, so a run's journal grows as it always did, and so does the request sent: the API, not the request, drops what a compaction replaced. A provider that charged for, or limited, the request's size rather than what the model reads would need dropping, under a record of its own.
- `inputTokens` on a response that compacted counts the summarizing call, so it isn't the size of the context the model read. A run that sets both its own `compactAt` and the provider's compaction compacts sooner after a provider's compaction.
