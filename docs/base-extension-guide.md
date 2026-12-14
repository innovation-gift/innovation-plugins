# `@innovation/base` Extension Surface Guide

This guide documents the live extension surface exposed by `@innovation/base` on top of `@innovation/engine` (`engineApi: "^0.1"`) and `@innovation/card-sdk`. Every identifier in the reference tables below is verified by automated tests against `basePlugin().manifest` and `packages/base/src/`.

---

## 1. Reference: `@innovation/base` Extension Surface

### Base Zones
<!-- GUIDE-SECTION: base-zones -->
| Zone ID | Owner | Keyed | Cards | Count | Notes |
|---|---|---|---|---|---|
| `deck` | `shared` | `true` (age `"1"`..`"11"`) | `none` | `all` | Age supply decks |
| `achievementPool` | `shared` | `true` (age `"1"`..`"10"`) | `none` | `all` | Available standard achievements |
| `hand` | `seat` | `false` | `owner` | `all` | Player hand |
| `board` | `seat` | `true` (color) | `all` | `all` | Public color piles; attr `splay` (`"none"`) |
| `score` | `seat` | `false` | `owner` | `all` | Player score pile |
| `achievements` | `seat` | `true` (age) | `none` | `all` | Claimed standard achievements |
| `junk` | `shared` | `true` (age) | `none` | `all` | Junked cards by age |

### Base Store Entries
<!-- GUIDE-SECTION: base-store -->
| Store ID | Scope | Visibility | Purpose |
|---|---|---|---|
| `turn` | `shared` | `all` | `{ phase: "setup" \| "playing", active, actionsRemaining, turnNumber, turnsStarted }` |
| `target` | `shared` | `all` | Achievement count required to win |
| `specialPool` | `shared` | `all` | Unclaimed special achievement IDs |
| `specials` | `seat` | `all` | Claimed special achievement IDs per seat |
| `meldCommit` | `seat` | `owner` | Hidden card chosen during simultaneous `initial_meld` |
| `meldCommitted` | `seat` | `all` | Boolean flag indicating seat committed its initial meld |
| `junkedSpecials` | `shared` | `all` | Special achievement IDs moved to junk |
| `eliminated` | `shared` | `all` | Eliminated seats |
| `subGameState` | `shared` | `none` | Internal nested sub-game lifecycle state (`{ epoch, depth, skipAdvance }` + private snapshots) |

### Base Actions
<!-- GUIDE-SECTION: base-actions -->
| Action ID | Handler | Validator |
|---|---|---|
| `initial_meld` | `actInitialMeld` | `valInitialMeld` |
| `draw` | `actDraw` | `valDraw` |
| `meld` | `actMeld` | `valMeld` |
| `achieve` | `actAchieve` | `valAchieve` |
| `dogma` | `actDogma` | `valDogma` |

### Base Ops
<!-- GUIDE-SECTION: base-ops -->
| Op ID | Purpose |
|---|---|
| `prepareSupply` | Spawn and shuffle age supply decks |
| `setAsideAchievements` | Move top card of each standard age deck to `achievementPool` |
| `deal` | Deal starting hands to all seats |
| `commitMeld` | Record hidden `initial_meld` choice |
| `revealMelds` | Meld all committed initial cards and start turn 1 |
| `startTurn` | Initialize active seat's turn state and fire `turnStart` |
| `spendAction` | Decrement `actionsRemaining` |
| `draw` | Draw top card of target age deck (`purpose`, optional `set`, optional `to`; returns `CardId \| null` so interceptors may cancel/divert) |
| `meld` | Place card from a shorthand zone or `PileRef` on top of board color pile and fire `meldTriggers` |
| `tuck` | Place card from a shorthand zone or `PileRef` on bottom of board color pile |
| `score` | Move card from a shorthand zone or `PileRef` into seat's score pile |
| `return` | Return card to bottom of its set's age deck (routed via `base.deckForCard`) |
| `placeOnTopOfDeck` | Place card on top of its set's age deck (routed via `base.deckForCard`) |
| `transfer` | Move card between seat shorthand zones or explicit `PileRef`s |
| `splay` | Update `board` pile `splay` attribute (optional `actor?: Seat` passed by `card-sdk` on cross-seat splays) |
| `achieve` | Claim a standard achievement from `achievementPool` |
| `achieveCard` | Achieve a specific card from a shorthand zone or `PileRef` into `seat`'s achievements |
| `claimSpecial` | Claim a special achievement from `specialPool` |
| `registerSpecial` | Add an expansion special achievement ID into `specialPool` |
| `reveal` | Emit a `reveal` event for a card in a shorthand zone or `PileRef` (optional `audience`) |
| `revealZone` | Emit `reveal` events for every card in a seat's hand/score or explicit `PileRef` |
| `flipCoin` | Deterministic coin flip via `OpCtx.randomInt(2) === 1` |
| `junk` | Move a card from a shorthand zone or `PileRef` into `junk` |
| `junkDeck` | Move all cards of deck(s) resolved by `base.decksForAge` (optional `set`) into `junk` |
| `junkAchievement` | Move a standard achievement card from `achievementPool` into `junk` |
| `junkSpecial` | Move a special achievement from `specialPool` into `junkedSpecials` |
| `restoreSpecial` | Return a junked special achievement back to `specialPool` |
| `exchange` | Swap cards between two piles |
| `chainAchieve` | Award a chain-rule achievement when eligible |
| `eliminate` | Eliminate a seat and fire `onEliminate` |
| `endGame` | Pass victory through `victoryCheck` and call `ctx.finish()` |
| `subGameBegin` | Snapshot and reset `base` turn/specials/splays for a nested sub-game (`epoch++`, `depth++`, `skipAdvance = true`) |
| `subGameEnd` | Restore parent `base` state snapshot from a nested sub-game (`epoch++`, `depth--`, `skipAdvance = false`), transferring single-winner sub-game specials |
| `clearSubGameSkipAdvance` | Clear `subGameState.skipAdvance` after an action that opened a sub-game skips turn advance |

### Base Rule Slots (Exclusive)
<!-- GUIDE-SECTION: base-slots -->
| Slot ID | Default Handler | Purpose |
|---|---|---|
| `setup.deal` | `slotSetupDeal` | Deal starting hands |
| `setup.achievements` | `slotSetupAchievements` | Set aside standard achievements |
| `turn.actionBudget` | `slotTurnActionBudget` | Actions granted at turn start |
| `draw.selectDeck` | `slotDrawSelectDeck` | Pick age deck for a requested draw age |
| `draw.onEmptyDeck` | `slotDrawOnEmptyDeck` | Handle drawing above max age / empty decks |
| `achieve.eligibility` | `slotAchieveEligibility` | Check whether a seat may claim a standard achievement |
| `achieve.cost` | `slotAchieveCost` | Compute score cost for claiming a standard achievement |
| `dogma.eligibility` | `slotDogmaEligibility` | Check whether a seat may dogma a board pile (rejects zero-effect cards with `NO_DOGMA_EFFECTS`; supports `boardOwner`) |
| `dogma.shareBonus` | `slotDogmaShareBonus` | Award share-bonus draw after a dogma |
| `victory.achievementTarget` | `slotVictoryAchievementTarget` | Compute required achievements to win |
| `victory.deckExhaustion` | `slotVictoryDeckExhaustion` | Determine winner(s) on deck exhaustion |

### Base Queries (Read-Only, Modifiable)
<!-- GUIDE-SECTION: base-queries -->
| Query ID | Default Handler | Purpose |
|---|---|---|
| `base.config` | `qConfig` | Read-only merged `base` plugin config (used by `@innovation/card-sdk` and expansions) |
| `base.deckForCard` | `qDeckForCard` | Additive deck lookup `{ set, age } -> PileRef` used by `return` and `placeOnTopOfDeck` |
| `base.decksForAge` | `qDecksForAge` | Additive deck list `{ age, set? } -> PileRef[]` used by `junkDeck` and set-scoped `draw` |
| `base.iconCount` | `qIconCount` | Count visible icons of one type on a seat's board |
| `base.scoreTotal` | `qScoreTotal` | Sum card ages in a seat's score pile |
| `base.achievementCount` | `qAchievementCount` | Total standard + special achievements for a seat |
| `base.achieveCost` | `qAchieveCost` | Score required to claim a given standard age |
| `base.achieveMaxAge` | `qAchieveMaxAge` | Maximum standard achievement age a seat's board qualifies for |
| `base.achievementTarget` | `qAchievementTarget` | Achievement target required for victory |
| `base.drawAge` | `qDrawAge` | Default draw age for a seat (highest top card age, min 1) |
| `base.effectiveHand` | `qEffectiveHand` | Effective hand cards accessible to a seat (defaults to `hand` pile; modifiable by expansions) |
| `base.specialAchievementDelta` | `qSpecialAchievementDelta` | Reduction applied to numeric special-achievement thresholds for a seat (defaults to `0`) |
| `base.bookkeepingChanges` | `qBookkeepingChanges` | Internal hidden bookkeeping store-write count excluded from dogma mutation / share-bonus detection (defaults to `0`) |
| `base.isDistant` | `qIsDistant` | True when two active seats are non-adjacent in a 4+ active-player game (Parley applies) |

### Base Additive Hooks (`ctx.hook`)
<!-- GUIDE-SECTION: base-hooks -->
| Hook Point | Fired When |
|---|---|
| `prepareSupply` | `base` setup spawns its supply decks, before `setup.achievements` and `setup.deal` |
| `turnStart` | A seat's turn begins (`opStartTurn`) |
| `meldTriggers` | A card is melded via `opMeld` (not during `opRevealMelds` initial setup); input includes `fromAction: boolean` (`true` only from the Meld action), `prevCount: number`, `prevSplay: Splay`, `prevTopCard: CardId \| null`, and `startEpoch: number` |
| `afterExecuteRepeats` | All `extraRepeats` copies (and their nested self/super-executions) scheduled by `beforeExecuteEffect` finish executing (`{ card, ordinal, actor, activator }`) |
| `afterDogma` | A dogma action completes (`actDogma`) |
| `afterAction` | An action completes (`advanceTurn`), right before `checkSpecials` / `checkVictory` |
| `specialCheck` | Special achievement eligibility is evaluated (`checkSpecials`) |
| `onEliminate` | A seat is eliminated (`opEliminate`) |

### Base Reducer Hooks (`ctx.reduceHook`)
<!-- GUIDE-SECTION: base-reduce-hooks -->
| Hook Point | Threaded Value / Purpose |
|---|---|
| `beforeDogma` | `{ cancel?, seat, color, card, boardOwner, valueDelta?, soleMajoritySeat? }` — inspect, redirect, or cancel dogma |
| `beforeSharingEligibility` | `{ mine, opponents: [{ seat, icons, forceShare? }] }` — adjust sharing/demand icon comparisons |
| `dogmaBuildFrames` | `DogmaFrame[]` — append or transform effect frames (`mode: "dogma" \| "selfExecute" \| "superExecute"`, `endorsed: boolean`) |
| `beforeDemandAgainst` | `{ skip? }` — skip or alter a demand against a target seat |
| `beforeExecuteEffect` | `{ skip?, extraRepeats?, valueDelta? }` — skip, repeat, or adjust values on an individual effect execution |
| `victoryCheck` | `{ winners, reason, cancel?, forceCancel? }` — redirect winners, cancel non-exhaustion wins, or unwind a nested sub-game even on `deck_exhaustion` (`forceCancel: true`) |

### Base Callable Lifecycle Handlers (`ctx.invoke("base", ...)`)
<!-- GUIDE-SECTION: base-lifecycle -->
| Handler Name | Input | Purpose |
|---|---|---|
| `assertTurnAction` | `{ seat }` | Enforce turn phase & active seat on custom turn actions |
| `checkSpecials` | `undefined` | Run special achievement checks + `specialCheck` hook |
| `checkVictory` | `undefined` | Evaluate achievement victory condition |
| `advanceTurn` | `undefined` | Check specials/victory and advance turn if `actionsRemaining <= 0` or active seat eliminated (**does not** call `spendAction` — call `ctx.op("spendAction")` first) |
| `finishAction` | `undefined` | Alias for `advanceTurn` at the end of a custom turn action (still requires calling `ctx.op("spendAction")` first) |
| `payParleyDogma` | `{ seat, card? }` | Prompts (if hand > 1) and returns 1 card from `seat`'s hand to pay the Parley cost for dogmaing a distant top card (`card` scopes the prompt key as `base.parley_dogma:<card>`) |
| `runDogma` | `{ seat, color, card, boardOwner?, foreseen?, endorsed?, auspice? }` | Validate and run a full dogma execution without spending an action or advancing the turn (`foreseen`, `endorsed`, `auspice` mark root scope only) |
| `runSelfExecute` | `{ seat, card, nonDemandIndex?, forceOptional?, decisionSeat? }` | Run a standalone self-execution of a card's non-demand effects with full `subGameState.epoch` safety |
| `runSuperExecute` | `{ seat, card }` | Run a standalone super-execution (demands + sharing + non-demand effects) with full `subGameState.epoch` safety |
| `runCardEffect` | `{ seat, activator?, card, ordinal, demand?, sharing? }` | Run a single named dogma effect frame with full `subGameState.epoch` safety |

---

## 2. Minimal Example Expansion Plugin

The example below adds a custom action (`bonus_draw`), discounts achievement costs by a configurable amount via a `base.achieveCost` query modifier, logs meld counts in its own store via `meldTriggers`, and exposes a deterministic `codeHash`:

```ts
import { hashData, type Action, type Ctx, type OpCtx, type PluginBundle, type Seat } from "@innovation/engine";

interface DiscountConfig {
  achieveDiscount: number;
}

export function discountExpansionPlugin(): PluginBundle {
  return {
    manifest: {
      id: "discount",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base"],
      store: [{ id: "meldsSeen", scope: "seat", visibility: "all", initial: 0 }],
      ops: [{ id: "bumpMelds", handler: "opBumpMelds" }],
      actions: [{ id: "bonus_draw", handler: "actBonusDraw", validate: "valBonusDraw" }],
      legal: "legalBonusDraw",
      hooks: [{ id: "discount.onMeld", point: "meldTriggers", handler: "hOnMeld" }],
      modifiers: [{ id: "discount.cost", query: "base.achieveCost", handler: "modCost" }],
    },
    config: { achieveDiscount: 1 },
    configSchema: {
      type: "object",
      additionalProperties: false,
      required: ["achieveDiscount"],
      properties: {
        achieveDiscount: { type: "integer", minimum: 0, maximum: 5 },
      },
    },
    codeHash: hashData("discount-expansion-v1"),
    handlers: {
      opBumpMelds(ctx: OpCtx, args: { seat: Seat }) {
        const prev = Number(ctx.store("meldsSeen", args.seat) ?? 0);
        ctx.setStore("meldsSeen", prev + 1, args.seat);
      },
      hOnMeld(ctx: Ctx, input: { seat: Seat }) {
        ctx.op("bumpMelds", { seat: input.seat });
      },
      modCost(ctx: Ctx, input: { value: number }) {
        const cfg = ctx.config<DiscountConfig>();
        return Math.max(0, input.value - cfg.achieveDiscount);
      },
      legalBonusDraw(ctx: Ctx, input: { seat: Seat }): Action[] {
        const { seat } = input;
        const turn = ctx.store("turn") as { phase: "setup" | "playing"; active: number };
        if (turn.phase !== "playing" || ctx.seats()[turn.active] !== seat) return [];
        const melds = Number(ctx.store("meldsSeen", seat) ?? 0);
        return melds >= 1 ? [{ type: "bonus_draw", seat }] : [];
      },
      valBonusDraw(ctx: Ctx, action: Action) {
        ctx.invoke("base", "assertTurnAction", { seat: action.seat });
        if (Number(ctx.store("meldsSeen", action.seat) ?? 0) < 1) {
          ctx.reject("NO_MELDS_YET");
        }
      },
      actBonusDraw(ctx: Ctx, action: Action) {
        ctx.invoke("base", "assertTurnAction", { seat: action.seat });
        if (Number(ctx.store("meldsSeen", action.seat) ?? 0) < 1) {
          ctx.reject("NO_MELDS_YET");
        }
        ctx.op("spendAction", {});
        const drawAge = ctx.query<number>("base.drawAge", { seat: action.seat });
        ctx.op("draw", { seat: action.seat, age: drawAge });
        ctx.invoke("base", "finishAction");
      },
    },
  };
}
```
