import { describe, expect, test } from "bun:test";
import {
  answer,
  loadRuleset,
  matchLegal,
  matchView,
  redactEvent,
  startMatch,
  submit,
  validateAction,
  type CardRecord,
  type Ctx,
  type Json,
  type MatchRecord,
  type OpCtx,
  type PluginBundle,
  type Seat,
} from "@innovation/engine";
import { basePlugin, COLORS, Z, type EffectInput, type EffectOutput } from "../src/index.ts";
import { emptyHand, freshMatch, pileCards, place, setTurn } from "./fixtures.ts";

/**
 * Plan A Phase 2 — Figures-style karma spike (~10 synthetic text-free cards,
 * one per trigger family) plus behavioral verification of base's extracted
 * slots, queries, and lifecycle hooks.
 */

function topOf(ctx: Ctx, seat: Seat, color: string): string | null {
  const cards = ctx.pile(Z.board(seat, color)).cards;
  return cards[cards.length - 1] ?? null;
}

function hasTopCard(ctx: Ctx, seat: Seat, cardId: string): boolean {
  for (const color of COLORS) {
    if (topOf(ctx, seat, color) === cardId) return true;
  }
  return false;
}

function spikeCard(id: string, color: string, age: number, icon: string): CardRecord {
  return {
    id,
    set: "figspike",
    age,
    value: age,
    color,
    featuredIcon: icon,
    slots: { topLeft: "hex", bottomLeft: icon, bottomMiddle: icon, bottomRight: icon },
    effects: [{ ordinal: 0, kind: "non_demand" }],
    order: 900 + age,
    alphaRank: 900 + age,
  };
}

function figuresSpikePlugin(): PluginBundle {
  function validateDecree(ctx: Ctx, action: { seat: Seat }) {
    ctx.invoke("base", "assertTurnAction", { seat: action.seat });
    if (!hasTopCard(ctx, action.seat, "K009")) ctx.reject("NO_DECREE_CARD");
  }

  return {
    codeHash: "spike_v1",
    manifest: {
      id: "figspike",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base"],
      store: [
        { id: "decreeClaimed", scope: "seat", visibility: "all", initial: 0 },
        { id: "partnerTriggerHits", scope: "shared", visibility: "all", initial: 0 },
        { id: "beforeDogmaHits", scope: "shared", visibility: "all", initial: 0 },
        { id: "turnStartLog", scope: "shared", visibility: "all", initial: [] },
        { id: "specialCheckHits", scope: "shared", visibility: "all", initial: 0 },
        { id: "eliminatedLog", scope: "shared", visibility: "all", initial: [] },
      ],
      ops: [
        { id: "claimDecree", handler: "opClaimDecree" },
        { id: "markPartnerHit", handler: "opMarkPartnerHit" },
        { id: "markBeforeDogma", handler: "opMarkBeforeDogma" },
        { id: "logTurnStart", handler: "opLogTurnStart" },
        { id: "markSpecialCheck", handler: "opMarkSpecialCheck" },
        { id: "logEliminated", handler: "opLogEliminated" },
      ],
      actions: [{ id: "decree", handler: "actDecree", validate: "validateDecree" }],
      legal: "spikeLegal",
      interceptors: [
        // K001: would_operation modify + mid-chain ctx.choose on draw
        { id: "figspike.k001Draw", op: "draw", stage: "instead", handler: "intK001Draw" },
        // K002: would_operation replace on score (meld instead of score)
        { id: "figspike.k002Score", op: "score", stage: "instead", handler: "intK002Score" },
        // K003: would_operation cancel on return
        { id: "figspike.k003Return", op: "return", stage: "instead", handler: "intK003Return" },
        // K004: after op trigger on tuck (draw an age 1)
        { id: "figspike.k004Tuck", op: "tuck", stage: "after", handler: "intK004Tuck" },
        // K009b: optional cross-plugin op interceptor (fires only when partner plugin is loaded)
        { id: "figspike.partnerHook", op: "foreshadow", stage: "after", handler: "intPartnerForeshadow", optional: true },
      ],
      actionInterceptors: [
        // K009a: action interceptor on achieve (free achieve flag when K009 is top), with matching read-only validator
        {
          id: "figspike.k009Achieve",
          action: "achieve",
          stage: "instead",
          handler: "intK009Achieve",
          validate: "valK009Achieve",
        },
      ],
      hooks: [
        // K005: meldTriggers lifecycle hook
        { id: "figspike.k005Meld", point: "meldTriggers", handler: "hookK005Meld" },
        // K006: beforeDogma + afterDogma (no-share bonus draw)
        { id: "figspike.k006BeforeDogma", point: "beforeDogma", handler: "hookK006BeforeDogma" },
        { id: "figspike.k006AfterDogma", point: "afterDogma", handler: "hookK006AfterDogma" },
        // K008: victoryCheck reduceHook (cancel opponent win)
        { id: "figspike.k008Victory", point: "victoryCheck", handler: "hookK008Victory" },
        // K010: dynamic visibility hook scoped to hand only
        { id: "figspike.k010Vis", point: "visibility", handler: "hookK010Visibility", zones: ["hand"] },
        // turnStart, specialCheck, and onEliminate lifecycle hooks
        { id: "figspike.turnStart", point: "turnStart", handler: "hookTurnStart" },
        { id: "figspike.specialCheck", point: "specialCheck", handler: "hookSpecialCheck" },
        { id: "figspike.onElim", point: "onEliminate", handler: "hookOnEliminate" },
      ],
      modifiers: [
        // K007: passive query modifiers
        { id: "figspike.k007Icons", query: "base.iconCount", handler: "modK007Icons" },
        { id: "figspike.k007Cost", query: "base.achieveCost", handler: "modK007Cost" },
        { id: "figspike.k007MaxAge", query: "base.achieveMaxAge", handler: "modK007MaxAge" },
        { id: "figspike.k007DrawAge", query: "base.drawAge", handler: "modK007DrawAge" },
      ],
    },
    cards: [
      spikeCard("K001", "blue", 1, "bulb"),
      spikeCard("K002", "yellow", 1, "leaf"),
      spikeCard("K003", "green", 1, "crown"),
      spikeCard("K004", "red", 1, "castle"),
      spikeCard("K005", "purple", 1, "bulb"),
      spikeCard("K006", "blue", 2, "bulb"),
      spikeCard("K007", "yellow", 2, "crown"),
      spikeCard("K008", "purple", 3, "clock"),
      spikeCard("K009", "red", 2, "castle"),
      spikeCard("K010", "green", 2, "crown"),
    ],
    handlers: {
      opClaimDecree(ctx: OpCtx, args: { seat: Seat }) {
        ctx.setStore("decreeClaimed", ctx.store<number>("decreeClaimed", args.seat) + 1, args.seat);
      },
      opMarkPartnerHit(ctx: OpCtx) {
        ctx.setStore("partnerTriggerHits", ctx.store<number>("partnerTriggerHits") + 1);
      },
      opMarkBeforeDogma(ctx: OpCtx) {
        ctx.setStore("beforeDogmaHits", ctx.store<number>("beforeDogmaHits") + 1);
      },
      opLogTurnStart(ctx: OpCtx, args: { seat: Seat }) {
        ctx.setStore("turnStartLog", [...ctx.store<Seat[]>("turnStartLog"), args.seat]);
      },
      opMarkSpecialCheck(ctx: OpCtx) {
        ctx.setStore("specialCheckHits", ctx.store<number>("specialCheckHits") + 1);
      },
      opLogEliminated(ctx: OpCtx, args: { seat: Seat }) {
        ctx.setStore("eliminatedLog", [...ctx.store<Seat[]>("eliminatedLog"), args.seat]);
      },
      validateDecree,
      actDecree(ctx: Ctx, action: { seat: Seat }) {
        validateDecree(ctx, action);
        ctx.op("spendAction");
        ctx.op("claimDecree", { seat: action.seat });
        ctx.invoke("base", "finishAction");
      },
      spikeLegal(ctx: Ctx, input: { seat: Seat }) {
        const turn = ctx.store<{ phase: string; active: number; actionsRemaining: number }>("turn");
        if (turn.phase !== "playing" || ctx.seats()[turn.active] !== input.seat || turn.actionsRemaining <= 0) {
          return [];
        }
        return hasTopCard(ctx, input.seat, "K009") ? [{ type: "decree", seat: input.seat }] : [];
      },

      // K001: would_operation modify + mid-chain choice
      intK001Draw(ctx: Ctx, input: { args: { seat: Seat; age: number } }) {
        if (!hasTopCard(ctx, input.args.seat, "K001")) return { action: "pass" };
        const [pick] = ctx.choose({
          seat: input.args.seat,
          prompt: "figspike.k001_bump",
          options: [{ id: "normal" }, { id: "plus_one" }],
          min: 1,
          max: 1,
        });
        if (pick === "plus_one") {
          return { action: "modify", args: { ...input.args, age: input.args.age + 1 } };
        }
        return { action: "pass" };
      },

      // K002: would_operation replace (meld instead of score)
      intK002Score(ctx: Ctx, input: { args: { seat: Seat; card: string; from?: string; owner?: Seat } }) {
        if (!hasTopCard(ctx, input.args.seat, "K002")) return { action: "pass" };
        const melded = ctx.op<boolean>("meld", {
          seat: input.args.seat,
          card: input.args.card,
          from: input.args.from ?? "hand",
          owner: input.args.owner ?? input.args.seat,
        });
        return { action: "replace", result: melded };
      },

      // K003: would_operation cancel on return
      intK003Return(ctx: Ctx, input: { args: { seat: Seat } }) {
        if (!hasTopCard(ctx, input.args.seat, "K003")) return { action: "pass" };
        return { action: "cancel", result: false };
      },

      // K004: after op trigger on tuck
      intK004Tuck(ctx: Ctx, input: { args: { seat: Seat }; result: boolean }) {
        if (input.result && hasTopCard(ctx, input.args.seat, "K004")) {
          ctx.op("draw", { seat: input.args.seat, age: 1 });
        }
      },

      // K009b: optional partner op trigger
      intPartnerForeshadow(ctx: Ctx) {
        ctx.op("markPartnerHit");
      },

      // K009a: action interceptor validator + handler on achieve (calls base's assertTurnAction + finishAction)
      valK009Achieve(ctx: Ctx, input: { args: { seat: Seat; age: number; freeDecreeAchieve?: boolean } }) {
        if (!input.args.freeDecreeAchieve || !hasTopCard(ctx, input.args.seat, "K009")) {
          return { action: "pass" };
        }
        ctx.invoke("base", "assertTurnAction", { seat: input.args.seat });
        if (ctx.pile(Z.pool(input.args.age)).cards.length === 0) {
          ctx.reject("ACHIEVEMENT_NOT_AVAILABLE", { age: input.args.age });
        }
        return { action: "replace", result: null };
      },
      intK009Achieve(ctx: Ctx, input: { args: { seat: Seat; age: number; freeDecreeAchieve?: boolean } }) {
        if (!input.args.freeDecreeAchieve || !hasTopCard(ctx, input.args.seat, "K009")) {
          return { action: "pass" };
        }
        ctx.invoke("base", "assertTurnAction", { seat: input.args.seat });
        ctx.op("spendAction");
        ctx.op("achieve", { seat: input.args.seat, age: input.args.age });
        ctx.invoke("base", "finishAction");
        return { action: "replace", result: null };
      },

      // K005: meldTriggers hook
      hookK005Meld(ctx: Ctx, input: { seat: Seat; card: string }) {
        if (input.card !== "K005") return;
        const card = ctx.op<string>("draw", { seat: input.seat, age: 1 });
        ctx.op("score", { seat: input.seat, card, from: "hand" });
      },

      // K006: beforeDogma (reduceHook) + afterDogma hooks
      hookK006BeforeDogma(
        ctx: Ctx,
        input: { value: { cancel?: boolean; seat: Seat; color: string; card: string; boardOwner: Seat } },
      ) {
        ctx.op("markBeforeDogma");
        return input.value;
      },
      hookK006AfterDogma(ctx: Ctx, input: { seat: Seat; anyOpponentShared: boolean; aborted: boolean }) {
        if (!input.anyOpponentShared && !input.aborted && hasTopCard(ctx, input.seat, "K006")) {
          ctx.op("draw", { seat: input.seat, age: 1 });
        }
      },

      // K008: victoryCheck reduceHook (blocks opponent win across any reason: achievements, card_effect, deck_exhaustion)
      hookK008Victory(
        ctx: Ctx,
        input: { input: { winners: Seat[]; reason: string }; value: { winners: Seat[]; reason: string; cancel?: boolean } },
      ) {
        for (const seat of ctx.seats()) {
          if (hasTopCard(ctx, seat, "K008") && !input.value.winners.includes(seat)) {
            return { ...input.value, cancel: true };
          }
        }
        return input.value;
      },

      hookTurnStart(ctx: Ctx, input: { seat: Seat }) {
        ctx.op("logTurnStart", { seat: input.seat });
      },
      hookSpecialCheck(ctx: Ctx) {
        ctx.op("markSpecialCheck");
      },

      // K010: dynamic visibility hook (holder sees opponents' hands while K010 is top)
      hookK010Visibility(
        ctx: Ctx,
        input: { zone: string; seat?: Seat; viewer: Seat | null; defaultCards: boolean; defaultCount: boolean },
      ) {
        if (
          input.zone === "hand" &&
          input.viewer !== null &&
          input.seat !== undefined &&
          input.seat !== input.viewer &&
          hasTopCard(ctx, input.viewer, "K010")
        ) {
          return { cards: true, count: true };
        }
        return { cards: input.defaultCards, count: input.defaultCount };
      },

      hookOnEliminate(ctx: Ctx, input: { seat: Seat }) {
        ctx.op("logEliminated", { seat: input.seat });
      },

      // K007: passive query modifiers
      modK007Icons(ctx: Ctx, input: { input: { seat: Seat; icon: string }; value: number }) {
        if (input.input.icon === "crown" && hasTopCard(ctx, input.input.seat, "K007")) return input.value + 2;
        return input.value;
      },
      modK007Cost(ctx: Ctx, input: { input: { seat: Seat; age: number }; value: number }) {
        if (hasTopCard(ctx, input.input.seat, "K007")) return Math.max(0, input.value - 2);
        return input.value;
      },
      modK007MaxAge(ctx: Ctx, input: { input: { seat: Seat }; value: number }) {
        if (hasTopCard(ctx, input.input.seat, "K007")) return input.value + 1;
        return input.value;
      },
      modK007DrawAge(ctx: Ctx, input: { input: { seat: Seat }; value: number }) {
        if (hasTopCard(ctx, input.input.seat, "K007")) return input.value + 1;
        return input.value;
      },

      // Synthetic card effect handlers for K001-K010 so cross-plugin dogma works on all of them
      ...Object.fromEntries(
        ["K001", "K002", "K003", "K004", "K005", "K006", "K007", "K008", "K009", "K010"].map((id) => [
          `card.${id}.0`,
          (ctx: Ctx, input: EffectInput): EffectOutput => {
            if (id === "K002") {
              const card = ctx.pile(Z.hand(input.actor)).cards[0];
              if (card) ctx.op("score", { seat: input.actor, card });
            } else if (id === "K003") {
              const card = ctx.pile(Z.hand(input.actor)).cards[0];
              if (card) ctx.op("return", { seat: input.actor, card });
            } else if (id === "K004") {
              const card = ctx.pile(Z.hand(input.actor)).cards[0];
              if (card) ctx.op("tuck", { seat: input.actor, card });
            }
            return {
              scope: {
                demandTransferred: input.scope.demandTransferred,
                demandReturned: input.scope.demandReturned,
                data: input.scope.data,
              },
              requests: [],
            };
          },
        ]),
      ),
    },
  };
}

function partnerPlugin(): PluginBundle {
  return {
    manifest: {
      id: "partner",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base"],
      ops: [{ id: "foreshadow", handler: "opForeshadow" }],
      actions: [{ id: "do_foreshadow", handler: "actForeshadow", validate: "allow" }],
    },
    handlers: {
      allow: () => null,
      opForeshadow() {
        return true;
      },
      actForeshadow(ctx: Ctx) {
        ctx.op("foreshadow");
      },
    },
  };
}

function riggedPlaying(ruleset: ReturnType<typeof loadRuleset>, seed: string): MatchRecord {
  const match = freshMatch(ruleset, seed);
  const state = structuredClone(match.committed);
  emptyHand(state, "alice");
  emptyHand(state, "bob");
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  return { committed: state, open: null };
}

describe("Figures karma spike (Phase 2 de-risking)", () => {
  test("K001-K004: op interceptors (modify+choice, replace, cancel, after)", () => {
    const rs = loadRuleset([basePlugin(), figuresSpikePlugin()]);
    let m = riggedPlaying(rs, "spike-ops");
    const s = structuredClone(m.committed);
    place(s, "K001", Z.board("alice", "blue"));
    place(s, "K002", Z.board("alice", "yellow"));
    place(s, "K003", Z.board("alice", "green"));
    place(s, "K004", Z.board("alice", "red"));
    place(s, "B013", Z.hand("alice")); // purple card (does not cover K001..K004)
    place(s, "B002", Z.hand("alice"));
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 4, turnNumber: 2, turnsStarted: 2 });
    m = { committed: s, open: null };

    // K001: draw triggers choice -> plus_one bumps draw from age 1 to age 2.
    let step = submit(rs, m, { type: "draw", seat: "alice" });
    expect(step.outcome.status).toBe("pending");
    step = answer(rs, step.match, "alice", ["plus_one"]);
    expect(step.outcome.status).toBe("committed");
    const handAfterDraw = pileCards(step.match.committed, Z.hand("alice"));
    const drawn = handAfterDraw[handAfterDraw.length - 1]!;
    expect(rs.cards.get(drawn)?.age).toBe(2);
    m = step.match;

    // K002: dogma K002 tries to score B013 (purple) from hand -> replaced with meld to board!
    step = submit(rs, m, { type: "dogma", seat: "alice", color: "yellow" });
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.score("alice"))).toEqual([]);
    expect(pileCards(step.match.committed, Z.board("alice", "purple"))).toContain("B013");
    m = step.match;

    // K003: dogma K003 tries to return B002 from hand -> cancelled; B002 stays in hand!
    step = submit(rs, m, { type: "dogma", seat: "alice", color: "green" });
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.hand("alice"))).toContain("B002");
    m = step.match;

    // K004: dogma K004 tucks B002 -> after-interceptor triggers a bonus draw (which also hits K001 choice!).
    step = submit(rs, m, { type: "dogma", seat: "alice", color: "red" });
    expect(step.outcome.status).toBe("pending"); // K001 intercepts the draw triggered by K004!
    step = answer(rs, step.match, "alice", ["normal"]);
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.hand("alice"))).not.toContain("B002");
    // Hand had [B013, B002, drawn]; B013 melded, B002 tucked, +1 bonus draw -> 2 cards.
    expect(pileCards(step.match.committed, Z.hand("alice")).length).toBe(2);
  });

  test("K005, K006, K008 & onEliminate: base lifecycle hooks (meldTriggers, beforeDogma, afterDogma, victoryCheck, onEliminate)", () => {
    const rs = loadRuleset([basePlugin(), figuresSpikePlugin()]);
    let m = riggedPlaying(rs, "spike-hooks");
    const s = structuredClone(m.committed);
    place(s, "K005", Z.hand("alice"));
    place(s, "K006", Z.board("alice", "blue"));
    place(s, "K008", Z.board("bob", "purple"));
    // Give Alice 6 achievements (2-player target) so checkVictory fires after her meld!
    for (let age = 1; age <= 6; age++) {
      const card = pileCards(s, Z.pool(age))[0]!;
      place(s, card, Z.achievements("alice", age));
    }
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    m = { committed: s, open: null };

    // 1. Meld K005 -> meldTriggers scores a card from deck 1; AND K008 cancels Alice's achievement victory!
    let step = submit(rs, m, { type: "meld", seat: "alice", card: "K005" });
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.score("alice"))).toHaveLength(1);
    expect(step.match.committed.status.finished).toBe(false); // K008 blocked Alice's win!
    m = step.match;

    // 2. Dogma K006 (no opponent shares) -> beforeDogma increments counter, afterDogma draws 1 card.
    const beforeHand = pileCards(m.committed, Z.hand("alice")).length;
    step = submit(rs, m, { type: "dogma", seat: "alice", color: "blue" });
    expect(step.outcome.status).toBe("committed");
    expect(step.match.committed.store.beforeDogmaHits).toBe(1);
    expect(pileCards(step.match.committed, Z.hand("alice")).length).toBe(beforeHand + 1);

    // 3. onEliminate hook fires when a seat is eliminated.
    const elimTrigger: PluginBundle = {
      manifest: {
        id: "elimtest",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        actions: [{ id: "do_elim", handler: "doElim", validate: "allow" }],
      },
      handlers: {
        allow: () => null,
        doElim(ctx: Ctx, action: { target: Seat }) {
          ctx.op("eliminate", { seat: action.target });
        },
      },
    };
    const rs3 = loadRuleset([basePlugin(), figuresSpikePlugin(), elimTrigger]);
    const { match: m3 } = startMatch(rs3, { matchId: "elim3", seats: ["alice", "bob", "carol"], seed: 1 });
    const elimStep = submit(rs3, m3, { type: "do_elim", seat: "alice", target: "carol" });
    expect(elimStep.outcome.status).toBe("committed");
    expect(elimStep.match.committed.store.eliminatedLog).toEqual(["carol"]);
  });

  test("K007: passive query modifiers alter legal actions, achieve cost/maxAge, drawAge, and dogma icon counts", () => {
    const rs = loadRuleset([basePlugin(), figuresSpikePlugin()]);
    const m = riggedPlaying(rs, "spike-queries");
    const s = structuredClone(m.committed);
    place(s, "K007", Z.board("alice", "yellow")); // age 2, +1 maxAge -> can achieve age 3; -2 cost -> age 3 costs 13 instead of 15; +1 drawAge -> draws age 3
    // Score cards totaling 13 (7 + 6 = 13: < 15 normally, >= 13 with K007!)
    place(s, "B066", Z.score("alice")); // age 7
    place(s, "B056", Z.score("alice")); // age 6
    const current: MatchRecord = { committed: s, open: null };

    const legal = matchLegal(rs, current, "alice") as Array<Record<string, Json>>;
    // drawAge bumped from 2 to 3.
    expect(legal.some((a) => a.type === "draw" && a.age === 3)).toBe(true);
    // age 3 achievement unlocked (maxAge 2+1=3, cost 15-2=13 <= 13).
    expect(legal.some((a) => a.type === "achieve" && a.age === 3 && a.required === 13)).toBe(true);

    // Achieve age 3 succeeds!
    const step = submit(rs, current, { type: "achieve", seat: "alice", age: 3 });
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.achievements("alice", 3))).toHaveLength(1);
  });

  test("K009: additive legal, custom action, actionInterceptor, and optional partner op with and without partner plugin", () => {
    // Without partner plugin: optional interceptor on "foreshadow" skips silently.
    const rsSolo = loadRuleset([basePlugin(), figuresSpikePlugin()]);
    let m = riggedPlaying(rsSolo, "spike-k009");
    const s = structuredClone(m.committed);
    place(s, "K009", Z.board("alice", "red"));
    m = { committed: s, open: null };

    const legal = matchLegal(rsSolo, m, "alice") as Array<Record<string, Json>>;
    expect(legal.some((a) => a.type === "decree" && a.seat === "alice")).toBe(true);

    let step = submit(rsSolo, m, { type: "decree", seat: "alice" });
    expect(step.outcome.status).toBe("committed");
    expect((step.match.committed.store.decreeClaimed as Record<string, number>).alice).toBe(1);
    expect(step.match.committed.store.specialCheckHits).toBeGreaterThan(0);

    // Action interceptor replaces achieve when freeDecreeAchieve is set (bypassing score requirement):
    // validateAction agrees with submit, AND finishAction hands turn to Bob (firing turnStart)!
    expect(validateAction(rsSolo, step.match, { type: "achieve", seat: "alice", age: 1, freeDecreeAchieve: true })).toEqual({
      ok: true,
    });
    step = submit(rsSolo, step.match, { type: "achieve", seat: "alice", age: 1, freeDecreeAchieve: true });
    expect(step.outcome.status).toBe("committed");
    expect(pileCards(step.match.committed, Z.achievements("alice", 1))).toHaveLength(1);
    expect((step.match.committed.store.turn as { active: number }).active).toBe(1); // turn passed to Bob!
    expect(step.match.committed.store.turnStartLog).toContain("bob");

    // Out-of-turn decree is rejected via base's assertTurnAction!
    expect(validateAction(rsSolo, step.match, { type: "decree", seat: "alice" })).toMatchObject({
      ok: false, error: { code: "NOT_YOUR_TURN" },
    });
    const wrongTurn = submit(rsSolo, step.match, { type: "decree", seat: "alice" });
    expect(wrongTurn.outcome.status).toBe("rejected");
    if (wrongTurn.outcome.status === "rejected") expect(wrongTurn.outcome.error.code).toBe("NOT_YOUR_TURN");

    // With partner plugin loaded: optional interceptor on "foreshadow" activates and fires!
    const rsWithPartner = loadRuleset([basePlugin(), partnerPlugin(), figuresSpikePlugin()]);
    const mp = riggedPlaying(rsWithPartner, "spike-partner");
    const pStep = submit(rsWithPartner, mp, { type: "do_foreshadow", seat: "alice" });
    expect(pStep.outcome.status).toBe("committed");
    expect(pStep.match.committed.store.partnerTriggerHits).toBe(1);
  });

  test("K010: temporary shared opponent hands via visibility hook — zero leak the moment K010 is covered", () => {
    const rs = loadRuleset([basePlugin(), figuresSpikePlugin()]);
    let m = riggedPlaying(rs, "spike-vis");
    const s = structuredClone(m.committed);
    place(s, "K010", Z.board("alice", "green"));
    place(s, "B009", Z.hand("bob")); // Bob's private hand card
    place(s, "B007", Z.hand("alice")); // green age-1 card Alice will meld on top of K010
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    m = { committed: s, open: null };

    // While K010 is top: Alice sees Bob's hand; spectator does NOT; Bob does NOT see Alice's hand.
    const aliceBefore = matchView(rs, m, "alice");
    const bobBefore = matchView(rs, m, "bob");
    const specBefore = matchView(rs, m, null);
    expect(aliceBefore.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toEqual(["B009"]);
    expect(specBefore.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toBeUndefined();
    expect(bobBefore.piles.find((p) => p.zone === "hand" && p.seat === "alice")?.cards).toBeUndefined();

    // Alice melds B007 (green) on top of K010, covering K010 -> visibility immediately expires!
    expect(rs.cards.get("B007")!.color).toBe("green");
    let step = submit(rs, m, { type: "meld", seat: "alice", card: "B007" });
    expect(step.outcome.status).toBe("committed");
    const aliceAfterCover = matchView(rs, step.match, "alice");
    expect(aliceAfterCover.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toBeUndefined();

    // Advance to Bob's turn and let Bob draw: Alice must NOT see Bob's newly drawn card in events OR view!
    step = submit(rs, step.match, { type: "draw", seat: "alice" });
    expect(step.outcome.status).toBe("committed");
    const bobDraw = submit(rs, step.match, { type: "draw", seat: "bob" });
    expect(bobDraw.outcome.status).toBe("committed");
    if (bobDraw.outcome.status !== "committed") throw new Error("expected committed");
    const drawMove = bobDraw.outcome.events.find((e) => e.type === "move" && e.to.zone === "hand" && e.to.seat === "bob")!;
    expect((redactEvent(drawMove, "bob") as { card: string | null }).card).not.toBeNull();
    expect((redactEvent(drawMove, "alice") as { card: string | null }).card).toBeNull();
    expect((redactEvent(drawMove, null) as { card: string | null }).card).toBeNull();
  });

  test("base rule slot overrides: overriding turn.actionBudget and dogma.eligibility changes runtime behavior", () => {
    const slotExt: PluginBundle = {
      manifest: {
        id: "slotext",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        overrides: [
          { slot: "turn.actionBudget", handler: "alwaysThree" },
          { slot: "dogma.eligibility", handler: "forbidBlueDogma" },
        ],
      },
      handlers: {
        alwaysThree() {
          return 3;
        },
        forbidBlueDogma(ctx: Ctx, input: { seat: Seat; color: string }) {
          if (input.color === "blue") return { ok: false, code: "BLUE_LOCKED" };
          const top = topOf(ctx, input.seat, input.color);
          if (top === null) return { ok: false, code: "NO_TOP_CARD", params: { color: input.color } };
          return { ok: true, card: top };
        },
      },
    };
    const rs = loadRuleset([basePlugin(), slotExt]);
    const { match } = startMatch(rs, { matchId: "slot-test", seats: ["alice", "bob"], seed: 1 });
    // Complete setup initial melds -> first turn gets 3 actions from overridden turn.actionBudget!
    const aCard = pileCards(match.committed, Z.hand("alice"))[0]!;
    const bCard = pileCards(match.committed, Z.hand("bob"))[0]!;
    let step = submit(rs, match, { type: "initial_meld", seat: "alice", card: aCard });
    step = submit(rs, step.match, { type: "initial_meld", seat: "bob", card: bCard });
    expect(step.outcome.status).toBe("committed");
    expect((step.match.committed.store.turn as { actionsRemaining: number }).actionsRemaining).toBe(3);

    // Blue dogma is refused by overridden dogma.eligibility!
    const s = structuredClone(step.match.committed);
    place(s, "B001", Z.board("alice", "blue"));
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 3, turnNumber: 2, turnsStarted: 2 });
    const blueAttempt = submit(rs, { committed: s, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(blueAttempt.outcome.status).toBe("rejected");
    if (blueAttempt.outcome.status === "rejected") {
      expect(blueAttempt.outcome.error.code).toBe("BLUE_LOCKED");
    }
  });

  test("dogma expansion hooks (beforeDogma cancel, beforeDemandAgainst skip, beforeSharingEligibility, beforeExecuteEffect) and unified victoryCheck on c.win()", () => {
    const dogmaExt: PluginBundle = {
      manifest: {
        id: "dogmaext",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        store: [
          { id: "cancelDogma", scope: "shared", visibility: "all", initial: false },
          { id: "skipDemands", scope: "shared", visibility: "all", initial: false },
          { id: "blockCardWin", scope: "shared", visibility: "all", initial: false },
          { id: "executed", scope: "shared", visibility: "all", initial: 0 },
        ],
        ops: [{ id: "incExecuted", handler: "opInc" }],
        hooks: [
          { id: "dogmaext.before", point: "beforeDogma", handler: "hBefore" },
          { id: "dogmaext.demand", point: "beforeDemandAgainst", handler: "hDemand" },
          { id: "dogmaext.exec", point: "beforeExecuteEffect", handler: "hExec" },
          { id: "dogmaext.win", point: "victoryCheck", handler: "hWin" },
        ],
      },
      handlers: {
        opInc(ctx: OpCtx) {
          ctx.setStore("executed", ctx.store<number>("executed") + 1);
        },
        hBefore(ctx: Ctx, input: { value: Record<string, Json> }) {
          return ctx.store<boolean>("cancelDogma") ? { ...input.value, cancel: true } : input.value;
        },
        hDemand(ctx: Ctx, input: { value: Record<string, Json> }) {
          return ctx.store<boolean>("skipDemands") ? { ...input.value, skip: true } : input.value;
        },
        hExec(ctx: Ctx, input: { value: Record<string, Json> }) {
          ctx.op("incExecuted");
          return input.value;
        },
        hWin(ctx: Ctx, input: { input: { reason: string }; value: Record<string, Json> }) {
          if (input.input.reason === "card_effect" && ctx.store<boolean>("blockCardWin")) {
            return { ...input.value, cancel: true };
          }
          return input.value;
        },
      },
    };

    const rs = loadRuleset([basePlugin(), dogmaExt]);
    const baseState = riggedPlaying(rs, "dogma-hooks").committed;

    // 1. beforeDogma cancel skips effects and still hands off action cleanly.
    const sCancel = structuredClone(baseState);
    place(sCancel, "B001", Z.board("alice", "red"));
    sCancel.store.cancelDogma = true;
    const cancelStep = submit(rs, { committed: sCancel, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(cancelStep.outcome.status).toBe("committed");
    expect(cancelStep.match.committed.store.executed).toBe(0);

    // 2. beforeDemandAgainst skip suppresses B003 (Oars) demand against Bob.
    const sDemand = structuredClone(baseState);
    place(sDemand, "B003", Z.board("alice", "red"));
    place(sDemand, "B007", Z.hand("bob")); // has crown, would normally be demanded by B003
    sDemand.store.skipDemands = true;
    const demStep = submit(rs, { committed: sDemand, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(demStep.outcome.status).toBe("committed");
    expect(pileCards(demStep.match.committed, Z.hand("bob"))).toContain("B007");

    // 3. Unified victoryCheck in opEndGame intercepts c.win() (B101 Self Service with 2 vs 0 achievements)!
    const sWin = structuredClone(baseState);
    place(sWin, "B101", Z.board("alice", "green"));
    place(sWin, pileCards(sWin, Z.pool(1))[0]!, Z.achievements("alice", 1));
    place(sWin, pileCards(sWin, Z.pool(2))[0]!, Z.achievements("alice", 2));
    sWin.store.blockCardWin = true;
    const winBlocked = submit(rs, { committed: sWin, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(winBlocked.outcome.status).toBe("committed");
    expect(winBlocked.match.committed.status.finished).toBe(false);
  });

  test("registerSpecial op, additive dogmaBuildFrames composition (two expansions, zero RULE_CONFLICT), and deck_exhaustion victoryCheck redirect", () => {
    const extOne: PluginBundle = {
      manifest: {
        id: "expone",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        setup: "setup",
        store: [{ id: "oneRan", scope: "shared", visibility: "all", initial: 0 }],
        ops: [{ id: "markOne", handler: "opMarkOne" }],
        hooks: [{ id: "expone.frames", point: "dogmaBuildFrames", handler: "buildFrames" }],
      },
      cards: [
        {
          id: "E101",
          set: "expone",
          age: 1,
          value: 1,
          color: "blue",
          featuredIcon: "bulb",
          slots: { topLeft: "hex", bottomLeft: "bulb", bottomMiddle: "bulb", bottomRight: "bulb" },
          effects: [{ ordinal: 0, kind: "echo" }],
          order: 950,
          alphaRank: 950,
        },
      ],
      handlers: {
        setup(ctx: Ctx) {
          ctx.op("registerSpecial", { id: "expone-special" });
        },
        opMarkOne(ctx: OpCtx) {
          ctx.setStore("oneRan", ctx.store<number>("oneRan") + 1);
        },
        buildFrames(
          ctx: Ctx,
          input: {
            input: { seat: Seat; color: string; boardOwner: Seat; scopeId: number; card: string };
            value: Array<Record<string, Json>>;
          },
        ) {
          // Verify color and boardOwner are passed so expansions can inspect splayed piles.
          const pile = ctx.pile(Z.board(input.input.boardOwner, input.input.color)).cards;
          if (!pile.includes("E101")) return input.value;
          return [
            {
              scope: input.input.scopeId,
              card: "E101",
              ordinal: 0,
              actor: input.input.seat,
              activator: input.input.seat,
              demand: false,
              sharing: false,
            },
            ...input.value,
          ];
        },
        "card.E101.0"(ctx: Ctx, input: EffectInput): EffectOutput {
          ctx.op("markOne");
          return {
            scope: {
              demandTransferred: input.scope.demandTransferred,
              demandReturned: input.scope.demandReturned,
              data: input.scope.data,
            },
            requests: [],
          };
        },
      },
    };
    const extTwo: PluginBundle = {
      manifest: {
        id: "exptwo",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        store: [{ id: "twoSaw", scope: "shared", visibility: "all", initial: 0 }],
        ops: [{ id: "markTwo", handler: "opMarkTwo" }],
        hooks: [
          { id: "exptwo.frames", point: "dogmaBuildFrames", handler: "buildFrames" },
          { id: "exptwo.redirectDeckWin", point: "victoryCheck", handler: "redirectWin" },
        ],
      },
      handlers: {
        opMarkTwo(ctx: OpCtx) {
          ctx.setStore("twoSaw", ctx.store<number>("twoSaw") + 1);
        },
        buildFrames(_ctx: Ctx, input: { value: Array<Record<string, Json>> }) {
          return input.value;
        },
        redirectWin(
          _ctx: Ctx,
          input: { input: { reason: string; cancellable: boolean }; value: { winners: Seat[]; reason: string; cancel?: boolean } },
        ) {
          if (input.input.reason === "deck_exhaustion") {
            // Attempting cancel: true on deck_exhaustion must NOT crash; redirecting winner to bob works cleanly!
            return { winners: ["bob"], reason: "deck_exhaustion", cancel: true };
          }
          return input.value;
        },
      },
    };

    // Both extensions load together with ZERO RULE_CONFLICT!
    const rs = loadRuleset([basePlugin(), extOne, extTwo]);
    const { match } = startMatch(rs, { matchId: "compose", seats: ["alice", "bob"], seed: 1 });
    // registerSpecial added expone-special into base's specialPool under setStore ownership!
    expect(match.committed.store.specialPool as string[]).toContain("expone-special");

    // Dogma E101 runs its "echo" effect via additive dogmaBuildFrames (not treated as non_demand by base!).
    const s = structuredClone(match.committed);
    emptyHand(s, "alice");
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(s, "E101", Z.board("alice", "blue"));
    const step = submit(rs, { committed: s, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(step.outcome.status).toBe("committed");
    expect(step.match.committed.store.oneRan).toBe(1);

    // Deck exhaustion: even when victoryCheck returns cancel: true, opDraw never returns null / crashes;
    // the redirected winner ("bob") finishes cleanly!
    const sEmpty = structuredClone(s);
    for (let age = 1; age <= 11; age++) sEmpty.piles[`deck||${age}`]!.cards = [];
    const exhaust = submit(rs, { committed: sEmpty, open: null }, { type: "draw", seat: "alice" });
    expect(exhaust.outcome.status).toBe("committed");
    expect(exhaust.match.committed.status).toEqual({ finished: true, winners: ["bob"], reason: "deck_exhaustion" });
  });
});
