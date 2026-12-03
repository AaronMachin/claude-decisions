# 11 store speed and search: plan

**Goal:** the pane keeps up with a large store, the ring lands after a draw however long it takes, and agents can find decisions from any session.

**Spec:** `docs/specs/11-store-speed-and-search.md`.

## Global constraints

- Test first for every behaviour: red, then green.
- After each task: `claude plugin test .`, `npx -y -p typescript@5 tsc -p .`, `claude plugin validate .`.
- Public repository: no local paths, company names, tickets or artifact links in anything committed. The leak check prints nothing before each commit. Commit only when the person says.
- UK English, no em dashes.

## Task 1: cache and shared reads in the store

**Files:** `hooks/store.ts`, `hooks/store.test.ts`.

- [ ] Tests: a second read with unchanged `size` and `mtimeMs` reads no file; a changed time rereads only that file; an entry with no `mtimeMs` is always reread; an unparseable file counts as unreadable on every read until it changes; two reads started together list the folder once; a `write` from this process is seen by the next read even with the same time; `readEvery` shares the cache; nothing returned changes the cache when a caller sorts the array.
- [ ] Implement `readFolder` behind `readAll` and `readEvery`; `write` and `create` forget the entry and the read in progress.

## Task 2: adding checks it kept its number

**Files:** `hooks/store.ts`, `hooks/store.test.ts`.

- [ ] Tests: when the read-back holds another session's decision, `create` takes the next number and the other file is left alone; five clashes in a row still reject as today.
- [ ] Implement the read-back in `allocate`.

## Task 3: the ring follows the draw

**Files:** `hooks/pane/decision.tsx`, `hooks/pane/render.tsx`, `hooks/register.tsx`, tests beside them.

- [ ] Tests: a `focusLater` whose key is refused is tried again after the next pane draw and lands; a newer `focusLater` replaces it; a move by the person drops it; it gives up after two seconds; `leaveToList` lands on the first row when the list draws late.
- [ ] Implement a wanted key with retries in `decision.tsx`; `renderPane` tries it after each draw; the `ui.focus` hook drops it on a person's move.
- [ ] Run `tests/real/run.sh` and note what it printed.

## Task 4: supersedes

**Files:** `hooks/store.ts` (types), `hooks/tool.ts`, `hooks/tool.test.ts`.

- [ ] Tests: `supersedes` marks the old decision superseded with `supersededBy` and a thread line; refused for an unknown id, a superseded or withdrawn one, and another session's.
- [ ] Implement in `addDecision` and the input schema.

## Task 5: search, get and related

**Files:** create `hooks/search.ts`, `hooks/search.test.ts`; `hooks/tool.ts`, `hooks/register.tsx`, `hooks/register.test.tsx`.

- [ ] Tests: text ranking and fields; group, state and session filters; `repo` this, all, by name with and without hash, test folders skipped; another session's title from its record; `get` marks read-only; `related` lists each relation; subagents may call all three; a missing id is answered, not thrown.
- [ ] Implement and register the three tools.

## Task 6: rules in the note

**Files:** `hooks/integrate.ts`, `hooks/integrate.test.ts`.

- [ ] Tests: the note carries every phrase in `RULE_PHRASES` and names `decisions_search`; it is still appended once.
- [ ] Implement.

## Task 7: version and docs

- [ ] README's tool list and storage note, version 0.6.0. No `docs/decisions.md` rows unless asked for.
