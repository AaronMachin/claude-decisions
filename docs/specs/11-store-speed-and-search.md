# 11 store speed and search: spec

This document outlines how the store keeps up with a large folder of decisions, how the ring follows a draw instead of a timer, and the read-only tools agents get for finding decisions across sessions.

## Why

Measured in a real session against a copy of a 530-decision store (74 sessions, the busiest with 51):

| What | 530 decisions | 5,000 decisions |
| --- | --- | --- |
| `readAll` today, one file after another | 338ms | 3,478ms |
| Cache, first read in a process | 106ms | 761ms |
| Cache, every read after | 10ms | 84ms |

`$.fs.read` is an engine call that other plugins' hooks can sit in front of, so each read costs about half a millisecond. Answering one decision reads the whole folder about five times (status line, pane, band, back to the list, first row). In a tmux run, Enter to open a decision and Enter again 300ms later lost the second key: the list was still on screen, so the decision opened twice. With the cache, the same keys worked.

The pane also moves the ring 80ms after asking for a draw (`focusLater`, `leaveToList`, `ringBackLater`). When the draw takes longer, the engine refuses the move ("no element of its own is drawn under that key") and nothing tries again. Even with the cache, the first draw after start-up lost that race.

## What changes

### The store reads only what changed

- `$.fs.list` returns each file's `size` and `mtimeMs`. The store keeps each parsed decision in memory with those two values and rereads a file only when either differs. Files are reread all at once, not one after another.
- An entry with no `mtimeMs` (an older engine, a fake in a test) is always reread.
- A file that doesn't parse is remembered as unreadable until its size or time changes, and still counts in `unreadable`.
- Reads of one folder that start while another is running share its answer.
- A write by this process forgets that file's entry and any read in progress, so the next read sees it.
- Callers get the cached objects. Nothing in the mod changes a decision in place (every change spreads into a new object), and a test says so for the store's own functions.
- One file per decision stays the record. Nothing on disk changes; floatterm's reader is unaffected.

### Adding a decision checks it kept its number

The engine has no exclusive create, rename or lock, so two sessions in one repository can both pick the next number. After writing, `create` reads the file back. If it holds another decision (a different session or `createdAt`), it tries the next number. This catches a clash whenever the other write lands before the read-back. It can't catch one where the other session's write lands after it, as nothing the engine offers can.

### The ring moves once the draw is in

`focusLater(key)` records the key as wanted and tries to move the ring to it 80ms later. When the engine refuses because the key isn't drawn yet, it tries again after the next draw of the pane, and on a timer, up to two seconds in all. A newer `focusLater` replaces the wanted key, and any other move of the ring drops it: the person's arrow or click, the mod's own arrow handling, a digit, or a direct move such as `a`. Without that, a retry still waiting could pull the ring back after the person had moved it (`tests/real/run.sh` caught this). `leaveToList` and `ringBackLater` use the same mechanism.

### Search, get and related

Three tools, read-only, open to subagents too. They share one `tool.call` matcher, a regular expression, because the API's typed list of tool names is written when the mod loads and lags behind tools just added:

`decisions_search` `{ text?, group?, repo?, session?, state?, limit? }`
- `text`: words matched, case ignored, in the title, problem, scenario, group, option labels and changes, recommendation reason and the answer's text and condition. Ranked by how many of the words match, then newest first. A decision matching none is left out.
- `group`: exact group, case ignored.
- `repo`: `this` (default), `all`, or a repository's name (the folder name, with or without its hash). Folders made by test runs (`tmp-`, `replay-`) are skipped.
- `session`: `any` (default) or `this`.
- `state`: a list of states to keep.
- `limit`: default 20, at most 100.
- Each result is one line: id, repository (when not this one), state, title, group, the answer in a few words, `this session` or the other session's title from its session record (else `another session`), and the date it last changed.

`decisions_get` `{ id, repo? }`: the whole decision as JSON, thread and revisions included. Marked read-only when it isn't this session's.

`decisions_related` `{ id, repo? }`: one-line rows, under headings, for what it depends on, what depends on it, what it supersedes and what supersedes it, others in the same group (any session), and others that share a source path.

Updating and answering stay this session's only.

### Supersedes

`decisions_add` takes an optional `supersedes`: the id of one of this session's decisions that the new one replaces. It is refused for an unknown id, the new decision itself, or one that is already superseded or withdrawn. On add, the old decision's state becomes `superseded` with `supersededBy` set and a thread line saying which decision replaced it; the new one keeps `supersedes`. A decision from another session can't be superseded (it would mean writing another session's decision), so the agent adds the new one and names the old in its sources.

### The rules reach Claude without the prompt hooks

Another plugin can run before this one on `prompt.compose` and `prompt.context` and pass the event on past it, so the rules section never arrives. The note the mod appends at session start, after `/clear` and after compaction now carries the rules themselves, and names the search tools. The prompt hooks stay as they are, for engines where they run.

## Out of scope

A per-repository index file, SQLite and anything else that changes what's on disk. Reaching the open-decisions block at the start of a conversation when another plugin skips `prompt.context`.
