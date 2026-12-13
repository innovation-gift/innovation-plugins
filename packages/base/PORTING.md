# Porting legacy base cards to `CardCtx`

How the 115 base cards moved from the legacy step handlers
(`src/cards/base-age*.ts`) to linear code in
`packages/base/src/cards/ageN.ts`, and how to write a card against `CardCtx`.
All 115 are ported. The legacy engine, its tests and the two-engine parity
harness were deleted after phase 1; the last commit that has them is tagged
`legacy-final`, so a legacy path cited here or in a code comment reads as
`git show legacy-final:src/cards/base-age1-3.ts`. What was proven equal to
legacy is now pinned by the golden replays (see Checks).

## Where and what

| Ages | Legacy source | New file |
|---|---|---|
| 1-3 | `src/cards/base-age1-3.ts` | `packages/base/src/cards/age1.ts` ... `age3.ts` |
| 4-6 | `src/cards/base-age4-6.ts` | `age4.ts` ... `age6.ts` |
| 7-9 | `src/cards/base-age7-9.ts` | `age7.ts` ... `age9.ts` |
| 10-11 | `src/cards/base-age10-11.ts` | `age10.ts`, `age11.ts` |

- Edit only your own age file. Each exports `Record<string, CardEffect[]>`:
  card id to one function per effect, in ordinal order (demand effects
  included). A card with no effects gets one function (ordinal 0).
- The index (`src/card-index.ts`) merges every age file. Loading throws if a
  card sits in another age's file (so no card can sit in two), has a
  different number of functions than effects, or if any base card has no
  script.
- Comments describe behaviour, never the printed card text. One line naming
  the card and what it does, per card or per effect, as in `age1.ts`.
- Every age file holds ported examples; grep them for any capability
  below.

## The execution model (read this once)

1. **An effect function runs once per seat.** `c.me` is the executing seat,
   `c.activator` the seat that took the dogma action. In a demand, `c.me` is
   the demanded opponent. Who demands, who shares and in which order is
   decided by the dogma action, not by card code.
2. **Decisions re-run your code.** `c.chooseCards` / `c.chooseOptions` return
   the answer if it is known; otherwise they suspend the whole action, and it
   re-runs from the start once the seat answers. So card code must be
   deterministic and side-effect free outside `c`: no `Math.random`, no
   clock, no module-level mutable state, and never wrap `choose*` or a
   `c.*` change in `try/catch`.
3. **The game ending unwinds your code.** A draw past the last deck, a win or
   the last elimination ends the game and nothing after it runs. Drop every
   legacy `if (ctx.isGameFinished()) ...` guard. `draw*` never returns null.
4. **Reads are copies; every change is a `c.*` call.** Arrays you get back
   are yours to filter and loop over; a list read before a loop does not
   change while you move cards.

## Legacy call to `CardCtx`

Seats are the legacy player ids. "from" is a source zone: `"hand"` (the
default), `"score"`, `"board_top"`, `"board_bottom"`, `"board_any"`; a board
source means the pile of the card's colour. Destinations: `"hand"`,
`"score"`, `"board_top"`, `"board_bottom"`.

| Legacy | `CardCtx` |
|---|---|
| `ctx.frame.actorId` | `c.me` |
| `ctx.frame.activatorId` | `c.activator` |
| `ctx.frame.step`, `ctx.frame.data`, `ctx.choiceResult`, `DONE`, `{status:"continue"}` | gone: linear code, local variables, the return value of `choose*`, `return` |
| the card's own id literal (`"B049"`) | `c.card` |
| `ctx.getCard(id).faceUpValue` | `c.value(id)` |
| `ctx.getCard(id).deckAge` | `c.age(id)` |
| `ctx.getCard(id).color` | `c.colorOf(id)` |
| `ctx.cardHasIcon(id, icon)` | `c.hasIcon(id, icon)` |
| `ctx.cardHasDemandEffect(id)` | `c.hasDemand(id)` |
| `ctx.catalog.colors` | `c.colors()` |
| `ctx.catalog.icons` filtered to `kind === "core"` | `c.coreIcons()` (legacy order, food included) |
| `ctx.state.rules.maxAge` | `c.maxAge()` |
| `ctx.getHand(p)` / `ctx.getScore(p)` | `c.hand(p)` / `c.scorePile(p)` |
| `ctx.getBoardStack(p, color)` | `c.pile(p, color)` (`{ cards, splay }`, bottom card first) |
| `ctx.getTopCards(p)` | `c.topCards(p)` (`{ color, card }[]`: note `card`, not `cardId`) |
| `ctx.getTopCard(p, color)` | `c.topCard(p, color)` |
| `ctx.getAchievements(p).length` | `c.achievementCount(p)` |
| `ctx.getAchievements(p)` standard ages / special ids | `c.achievements(p).standardAges` / `.specials` |
| `ctx.getActivePlayers()` | `c.activePlayers()` |
| `ctx.getOpponents(p)` | `c.opponents(p)` (turn order, eliminated seats skipped) |
| `ctx.isEliminated(p)` | `c.isEliminated(p)` |
| `ctx.getScoreTotal(p)` | `c.scoreTotal(p)` |
| `ctx.getHighestTopValue(p)` | `c.highestTop(p)` |
| `ctx.visibleIconCount(p, icon)` | `c.iconCount(p, icon)` |
| `ctx.countColorsWithIcon(p, icon)` | `c.countColorsWithIcon(p, icon)` |
| `ctx.canSplay(p, color, dir)` | `c.canSplay(p, color, dir)` |
| `ctx.getAvailableStandardAchievementAges()` | `c.availableAchievementAges()` |
| `ctx.getAvailableSpecialAchievements()` / `getJunkedSpecialAchievements()` | `c.availableSpecials()` / `c.junkedSpecials()` |
| `ctx.draw(p, age)` | `c.draw(p, age)` |
| `ctx.drawAndReveal / drawAndMeld / drawAndTuck / drawAndScore(p, age)` | `c.drawAndReveal / drawAndMeld / drawAndTuck / drawAndScore(p, age)` |
| `ctx.meldFromHand(p, id)` / `ctx.meldCard(p, id, from, owner?)` | `c.meld(p, id)` / `c.meld(p, id, from, owner)` |
| `ctx.tuckFromHand(p, id)` / `ctx.tuckCard(p, id, from, owner?)` | `c.tuck(p, id)` / `c.tuck(p, id, from, owner)` |
| `ctx.scoreFromHand(p, id, revealed?)` | `c.score(p, id, "hand", p, revealed)` |
| `ctx.scoreCard(p, id, from, owner?, revealed?)` | `c.score(p, id, from, owner, revealed)` (`revealed` only matters for hand and score sources) |
| `ctx.returnFromHand(p, id)` / `ctx.returnCard(owner, id, from)` | `c.returnCard(p, id)` / `c.returnCard(owner, id, from)` |
| `ctx.junkFromHand(p, id)` / `ctx.junkCard(owner, id, from)` | `c.junk(p, id)` / `c.junk(owner, id, from)` |
| `ctx.transferFromHand(a, b, id, dest)` | `c.transfer({ from: a, to: b, card: id, source: "hand", dest })` |
| `ctx.transferCard(a, b, id, from, dest)` | `c.transfer({ from: a, to: b, card: id, source: from, dest })` |
| `ctx.transferTopCard(a, b, color, dest)` | `c.transferTopCard(a, b, color, dest)` (card or null) |
| `ctx.exchangeCards(a, zA, cardsA, b, zB, cardsB)` | `c.exchange({ seat: a, zone: zA, cards: cardsA }, { seat: b, zone: zB, cards: cardsB })` |
| `ctx.revealCard(p, id)` | `c.reveal(p, id)` |
| `ctx.revealZone(p, "hand")` | `for (const id of c.hand(p)) c.reveal(p, id)` |
| `ctx.splay(p, color, dir)` | `c.splay(p, color, dir)` |
| `ctx.claimSpecialAchievement(p, id)` | `c.claimSpecial(p, id)` |
| `ctx.junkSupplyDeck(age)` | `c.junkDeck(age)` |
| `ctx.junkAvailableAchievement(age)` | `c.junkAchievement(age)` |
| `ctx.junkSpecialAchievement(id)` / `junkAllAvailableSpecialAchievements()` | `c.junkSpecial(id)` / `c.junkAllSpecials()` |
| `ctx.restoreSpecialAchievementFromJunk(id)` | `c.restoreSpecial(id)` |
| `ctx.markDemandTransferred()` / `didDemandTransfer()` | `c.markDemandTransferred()` / `c.demandTransferred()` |
| `ctx.markDemandReturned()` / `didDemandReturn()` | `c.markDemandReturned()` / `c.demandReturned()` |
| `ctx.getScopeData(key)` / `setScopeData(key, v)` | `c.scopeData(key)` / `c.setScopeData(key, v)` (JSON values) |
| `ctx.selfExecute(p, id)` | `c.selfExecute(p, id)` |
| `ctx.abortDogma()` | `c.abortDogma()` |
| `ctx.eliminatePlayer(p, reason)` | `c.eliminate(p)` |
| `ctx.declareCardEffectWin(p, reason)` | `c.win(p)` |
| `ctx.isGameFinished()` | delete it (see the execution model) |

Every move returns what the legacy call returned: `false` when the card is not
where `from` says. Draws return the card.

### Helpers (`./helpers.ts`)

| Legacy (`src/cards/helpers.ts`) | New |
|---|---|
| `getExtremeCards(ctx, ids, mode)` | `extremeCards(c, ids, mode)` |
| `selectTopNByValue(ctx, ids, n, mode)` | `selectTopNByValue(c, ids, n, mode)` |
| `getDistinctValues(ctx, ids)` | `distinctValues(c, ids)` |
| `findUniqueLeader(entries, mode)` | `uniqueLeader(entries, mode)` |
| `drawMany`, `drawAndScoreMany`, `drawAndTuckMany`, `drawAndMeldMany` | same names, `c` first |
| `maybeSplayHandler(colors, dir, { requiredCurrentSplay, onSplayed })` as an effect | `(c) => { maybeSplay(c, colors, dir, { requiredCurrentSplay }) }`; for `onSplayed`, test the returned colour: `if (maybeSplay(...) !== null) ...` |
| `junkAchievementInAgesHandler(ages, optional)` as an effect | `(c) => { junkAchievementInAges(c, ages, optional) }` |
| `allBoardNonAchievementCards(ctx, p)` | `allNonAchievementCards(c, p)` |
| `chooseValueOptions(min, max)` | `valueOptions(min, max)` |
| `chooseCards(ctx, {...})`, `chooseOptions({...})`, `cardOptions` | `c.chooseCards`, `c.chooseOptions` (below) |

## Decisions

```ts
c.chooseCards({ seat?, prompt, cards, min, max, ordered? }): CardId[]
c.chooseOptions({ seat?, prompt, options: [{ id, enabled? }], min, max, ordered? }): string[]
```

The parity harness compared every pending decision field by field: chooser,
`min`, `max`, `ordered`, and the option ids in order with their enabled flags,
so each port copies the legacy call exactly. The golden replays still hash
these through every seat's view and legal list.

- `seat` defaults to `c.me`. Legacy `playerId: activator` becomes
  `seat: c.activator`.
- `prompt` is a key (`[A-Za-z0-9_.:-]`, at most 64 characters with the
  `"<card>."` prefix added for you); `promptText` and option labels are
  dropped. Prompts are not compared, so any short key will do.
- `chooseCards` clamps like the legacy helper: `max = min(max, cards.length)`,
  then `min = min(min, max)`. `chooseOptions` does not clamp (nor did the
  legacy one).
- `orderMatters: true` becomes `ordered: true`; the answer comes back in the
  chosen order.
- Option ids must be the legacy ids: card ids, colours, seat ids, `String(value)`,
  `"yes"` / `"no"`, composite ids like `` `${seat}:${card}` `` or
  `` `junk:${id}` ``.
- Keep the legacy shortcuts and their absence exactly. Many legacy handlers
  skip the decision when there is one candidate
  (`list.length === 1 ? list : c.chooseCards(...)`). Some do not guard an
  empty list: `chooseCards` with no cards still asks the seat (zero options,
  `min = max = 0`), and that decision is part of the view. The ports add no
  guards the legacy code lacked and drop none it had.

## Patterns

### Multi-step choices (`frame.step` state machine)

Each `return chooseX({ nextStep })` plus the `if (ctx.frame.step === ...)`
branch that reads `ctx.choiceResult` becomes one `choose*` call whose return
value you use on the next line. `frame.data` becomes a local variable.
Climatology's demand, three legacy steps:

```ts
(c) => {
  const icons = c.coreIcons().filter((icon) => icon !== "leaf");
  const [icon] = c.chooseOptions({ seat: c.activator, prompt: "icon", options: icons.map((id) => ({ id })), min: 1, max: 1 });
  if (icon === undefined) return;
  const eligible = c.topCards(c.me).map((t) => t.card).filter((id) => c.hasIcon(id, icon));
  const chosen = eligible.length <= 2 ? eligible : c.chooseCards({ prompt: "return_two", cards: eligible, min: 2, max: 2 });
  for (const card of chosen) if (c.returnCard(c.me, card, "board_top")) c.markDemandReturned();
},
```

A legacy `{ status: "continue", step }` (jump to another step without a
decision) is just the next lines of code.

### Demands

The demanded seat is `c.me`; the demander is `c.activator`. Call
`c.markDemandTransferred()` / `c.markDemandReturned()` where the legacy code
marks; the activator's later effect reads `c.demandTransferred()` /
`c.demandReturned()` (see Mapmaking in `age2.ts`, Vaccination in `age6.ts`).
The flags belong to the dogma action (or to one self-execution, which starts
with fresh flags).

### Sharing

Nothing to write. Sharing seats run the non-demand effects before the
activator; a sharing seat that changed any state (a move, a splay, a store
change; not a reveal, not scope data) earns the activator the share-bonus
draw. Changes made by a self-execution a sharing seat started count too.

### Repeat loops

Legacy repeat steps and `for (guard...)` loops become plain loops. Keep the
legacy iteration cap (`MAX_LOOP_ITERATIONS = 32` in `base-age10-11.ts`,
`128` in Metalworking) so runaway games end the same way:

```ts
for (let round = 0; round < 32 && !c.isEliminated(c.me); round++) { ... }
```

### Game end, eliminations, self-execution, abort

- `c.win(p)`: ends the game, `p` winning (reason `card_effect`); false if
  `victory.cardEffectWins` is off or `p` is eliminated.
- `c.eliminate(p)`: junks the seat's cards, junks its special achievements;
  if at most one seat is left the game ends. Later effects of `p` in this
  dogma are skipped automatically.
- `c.selfExecute(p, card)`: queues the card's non-demand effects for `p`
  alone, to run after the current effect returns (several calls in one
  effect run last-queued first, as in legacy). Inside a self-execution the
  chain rule first draws an 11 into `p`'s achievements. A target card with no
  script refuses the action (`UNIMPLEMENTED_CARD`); with every base card
  scripted that can happen only to a card from a plugin that ships none.
- `c.abortDogma()`: once this effect returns, nothing else of the dogma
  action runs and there is no share bonus.

### Scope data

`c.scopeData<T>(key)` / `c.setScopeData(key, value)` keep JSON data across
the effects (and seats) of one dogma action; a self-execution has its own.
Democracy in `age6.ts` is the example. The key needs no card prefix.
`scopeData` returns a copy (legacy `getScopeData` returned the live object):
to change stored data, call `setScopeData` with the new value.

## Checks

```sh
bun run typecheck
bun test                                 # requires untracked objects/catalog.sqlite
CATALOG_OPTIONAL=1 bun test              # clean checkout without objects/
```

- Legacy golden replays (recorded against the deleted legacy engine at tag
  `legacy-final`) were retired in Phase 2 after fixing legacy rule bugs
  (`B101` requiring >=1 achievement, `B079` top yellow lookup). Direct
  behavioral, secrecy (`projection.test.ts`), contract, and Figures spike
  tests now guard `packages/base`.

## Pitfalls seen so far

- Mirror the legacy order of operations, including where a list is read: a
  list read once before a loop (legacy `for (const x of ctx.getHand(p))`) is
  a snapshot, so read it once too.
- Card order matters: hands, score piles and boards are compared in order.
  `c.score`, `c.meld`, ... put the card on top (end of the list); `c.tuck`
  and `"board_bottom"` at the bottom; `c.returnCard` at the bottom of its
  deck.
- A legacy move that targets another seat's card passes that seat as owner
  (`ctx.returnCard(pid, id, "board_top")` is `c.returnCard(pid, id, "board_top")`;
  `ctx.meldCard(me, id, "board_top", other)` is `c.meld(c.me, id, "board_top", other)`).
- Use `c.card` for "this card" so the effect also works when self-executed.
