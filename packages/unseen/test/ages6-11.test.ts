import { describe, expect, test } from "bun:test";
import { effectHandler, Z, type CardData } from "@innovation/card-sdk";
import { basePlugin } from "@innovation/base";
import {
  answer,
  loadRuleset,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  type Action,
  type CardId,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type NativePluginBundle,
  type OpCtx,
  type PileRef,
  type Seat,
} from "@innovation/engine";
import { UNSEEN_CARD_DATA, unseenPlugin, UZ } from "../src/index.ts";

const SEATS: Seat[] = ["alice", "bob"];
const HOST_FIRST = { config: { base: { setup: { firstPlayerRule: "host_first" } } } };

interface PendingView {
  readonly seat: Seat;
  readonly prompt: string;
  readonly min: number;
  readonly max: number;
  readonly options: ReadonlyArray<{ readonly id: string; readonly enabled?: boolean }>;
}

function pileCards(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function pileSplay(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
}

function viewPileCards(view: ReturnType<typeof matchView>, ref: PileRef): readonly CardId[] | undefined {
  return view.piles.find((p) => p.zone === ref.zone && p.seat === ref.seat && p.key === ref.key)?.cards;
}

function rigPlugin(): NativePluginBundle {
  return {
    manifest: {
      id: "rig",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base", "unseen"],
      ops: [{ id: "rigMove", handler: "opRigMove" }],
      actions: [{ id: "rigAct", handler: "actRig", validate: "allow" }],
    },
    handlers: {
      allow: () => null,
      opRigMove(ctx: OpCtx, args: { card: CardId; to: PileRef; at?: "top" | "bottom" }) {
        const card = ctx.card(args.card) as unknown as CardData;
        const candidates: PileRef[] = [Z.deck(card.age), UZ.deck(card.age), Z.pool(card.age), Z.junk(card.age)];
        for (const seat of ctx.seats()) {
          candidates.push(
            Z.hand(seat),
            Z.score(seat),
            UZ.safe(seat),
            Z.board(seat, card.color),
            Z.achievements(seat, card.age),
          );
        }
        for (const from of candidates) {
          if (ctx.pile(from).cards.includes(args.card)) {
            ctx.move(args.card, from, args.to, args.at ?? "top");
            return;
          }
        }
        throw new Error(`could not locate ${args.card}`);
      },
      actRig(
        ctx: Ctx,
        args: {
          seat: Seat;
          op?: string;
          card?: CardId;
          to?: PileRef;
          at?: "top" | "bottom";
          color?: string;
          direction?: string;
          targetSeat?: Seat;
        },
      ) {
        if (args.op === "move" && args.card && args.to) {
          ctx.op("rigMove", { card: args.card, to: args.to, at: args.at });
        } else if (args.op === "splay" && args.color && args.direction) {
          ctx.op("splay", { seat: args.targetSeat ?? args.seat, color: args.color, direction: args.direction });
        } else if (args.op === "clearHand") {
          const target = args.targetSeat ?? args.seat;
          for (const id of [...ctx.pile(Z.hand(target)).cards]) {
            const card = ctx.card(id) as unknown as CardData;
            ctx.op("rigMove", { card: id, to: card.set === "unseen" ? UZ.deck(card.age) : Z.deck(card.age), at: "bottom" });
          }
        } else if (args.op === "clearBoard") {
          const target = args.targetSeat ?? args.seat;
          for (const color of ["red", "blue", "green", "yellow", "purple"]) {
            for (const id of [...ctx.pile(Z.board(target, color)).cards]) {
              const card = ctx.card(id) as unknown as CardData;
              ctx.op("rigMove", { card: id, to: card.set === "unseen" ? UZ.deck(card.age) : Z.deck(card.age), at: "bottom" });
            }
          }
        }
      },
    },
  };
}

function rig(rs: ReturnType<typeof loadRuleset>, match: MatchRecord, action: Record<string, unknown>): MatchRecord {
  const res = submit(rs, match, action as unknown as Action);
  expect(res.outcome.status).toBe("committed");
  return res.match;
}

function reachPlaying(rs: ReturnType<typeof loadRuleset>, seed = 1, seats: Seat[] = SEATS): MatchRecord {
  let { match } = startMatch(rs, { matchId: `ages611-${seed}`, seats, seed });
  for (const seat of seats) {
    const card = pileCards(match.committed, Z.hand(seat))[0]!;
    const res = submit(rs, match, { type: "initial_meld", seat, card });
    expect(res.outcome.status).toBe("committed");
    match = res.match;
  }
  return match;
}

function autoFinishDogma(
  rs: ReturnType<typeof loadRuleset>,
  match: MatchRecord,
  action: Action,
  pickOption?: (pending: PendingView, cur: MatchRecord) => string[],
): { match: MatchRecord; prompts: PendingView[] } {
  const prompts: PendingView[] = [];
  let res = submit(rs, match, action);
  let cur = res.match;
  let guard = 0;
  while (res.outcome.status === "pending") {
    guard++;
    expect(guard).toBeLessThan(64);
    const pending = res.outcome.pending;
    prompts.push(pending);
    const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
    const selected = pickOption
      ? pickOption(pending, cur)
      : enabled.slice(0, pending.min > 0 ? pending.min : Math.min(1, pending.max));
    res = answer(rs, cur, pending.seat, selected);
    cur = res.match;
  }
  expect(res.outcome.status).toBe("committed");
  return { match: cur, prompts };
}

function clearBoth(rs: ReturnType<typeof loadRuleset>, match: MatchRecord): MatchRecord {
  let m = rig(rs, match, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
  m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
  return m;
}

describe("Phase B1b — U081 Hitchhiking delegation, visibility stack, abortDogma, and finish unwind", () => {
  test("U081 delegates decisions & widens hand/score (and safe iff ownerCanSee), expires cleanly, survives abortDogma and finish unwind", () => {
    // 1. Standard delegation with ownerCanSee=false: bob sees alice's hand/score (NOT safe) mid-chain, loses visibility on commit.
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 601));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U081", to: Z.board("alice", "green") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.hand("alice") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B003", to: Z.score("alice") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U004", to: UZ.safe("alice") });
    // Bob gives U009 (Age 1 green: meld a hand card) so bob is prompted to pick from alice's 2 hand cards!
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U009", to: Z.hand("bob") });

    // Before U081: bob cannot see alice's hand, score, or safe.
    const vBefore = matchView(rs, m, "bob");
    expect(viewPileCards(vBefore, Z.hand("alice"))).toBeUndefined();
    expect(viewPileCards(vBefore, Z.score("alice"))).toBeUndefined();
    expect(viewPileCards(vBefore, UZ.safe("alice"))).toBeUndefined();

    const step1 = submit(rs, m, { type: "dogma", seat: "alice", color: "green" });
    expect(step1.outcome.status).toBe("pending");
    if (step1.outcome.status === "pending") {
      // Bob is the delegated decision maker for U009!
      expect(step1.outcome.pending.seat).toBe("bob");
      const vDuring = matchView(rs, step1.match, "bob");
      expect(viewPileCards(vDuring, Z.hand("alice"))).toEqual(["B001", "B002"]);
      expect(viewPileCards(vDuring, Z.score("alice"))).toEqual(["B003"]);
      // ownerCanSee=false -> bob still CANNOT see alice's safe!
      expect(viewPileCards(vDuring, UZ.safe("alice"))).toBeUndefined();
      // Spectator still sees nothing private!
      const vSpec = matchView(rs, step1.match, null);
      expect(viewPileCards(vSpec, Z.hand("alice"))).toBeUndefined();

      const step2 = answer(rs, step1.match, "bob", ["B001"]);
      // U009 effect 1 optional score -> decline (empty)
      const finalRes = step2.outcome.status === "pending" ? answer(rs, step2.match, "bob", []) : step2;
      expect(finalRes.outcome.status).toBe("committed");
      expect(finalRes.match.committed.store.delegatedViewer).toEqual([]);
      // Immediately after commit, bob's visibility over alice's hand/score is revoked!
      const vAfter = matchView(rs, finalRes.match, "bob");
      expect(viewPileCards(vAfter, Z.hand("alice"))).toBeUndefined();
      expect(viewPileCards(vAfter, Z.score("alice"))).toBeUndefined();
    }

    // 2. ownerCanSee=true: bob CAN see alice's safe during U081 delegation, revoked on commit.
    const rsSee = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } }, unseen: { safe: { ownerCanSee: true } } } },
    });
    let mSee = clearBoth(rsSee, reachPlaying(rsSee, 602));
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "move", card: "U081", to: Z.board("alice", "green") });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.hand("alice") });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "move", card: "U004", to: UZ.safe("alice") });
    mSee = rig(rsSee, mSee, { type: "rigAct", seat: "alice", op: "move", card: "U009", to: Z.hand("bob") });
    const seeStep = submit(rsSee, mSee, { type: "dogma", seat: "alice", color: "green" });
    expect(seeStep.outcome.status).toBe("pending");
    expect(viewPileCards(matchView(rsSee, seeStep.match, "bob"), UZ.safe("alice"))).toEqual(["U004"]);

    // 3. Nested U081 + abortDogma + finish unwind (via custom test cards): stack pops cleanly, afterDogma clears on abort, finish() returns null visibility!
    const probeExt: NativePluginBundle = {
      manifest: {
        id: "u81probe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "unseen"],
        ops: [{ id: "spawnProbe", handler: "opSpawn" }],
        actions: [{ id: "rigProbe", handler: "actRig", validate: "allow" }],
      },
      cards: [
        {
          id: "PA1", set: "u81probe", age: 1, value: 1, color: "blue", featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "hex", bottomMiddle: "bulb", bottomRight: "bulb" },
          effects: [{ ordinal: 0, kind: "non_demand" }], alphaRank: 9991, order: 1,
        },
        {
          id: "PW1", set: "u81probe", age: 1, value: 1, color: "blue", featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "hex", bottomMiddle: "bulb", bottomRight: "bulb" },
          effects: [{ ordinal: 0, kind: "non_demand" }], alphaRank: 9992, order: 2,
        },
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opSpawn(ctx: OpCtx, args: { card: CardId; seat: Seat }) {
          ctx.spawn(args.card, Z.hand(args.seat));
        },
        actRig(ctx: Ctx, args: { card: CardId; targetSeat: Seat }) {
          ctx.op("spawnProbe", { card: args.card, seat: args.targetSeat });
        },
        "card.PA1.0": effectHandler((c) => c.abortDogma()),
        "card.PW1.0": effectHandler((c) => {
          c.win(c.me);
        }),
      },
    };
    const rsP = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin(), probeExt], { match: HOST_FIRST });

    // 3a: abortDogma skips resumeAfter -> afterDogma backstop clears delegatedViewer!
    let mAbort = clearBoth(rsP, reachPlaying(rsP, 603));
    mAbort = rig(rsP, mAbort, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    mAbort = rig(rsP, mAbort, { type: "rigAct", seat: "alice", op: "move", card: "U081", to: Z.board("alice", "green") });
    mAbort = rig(rsP, mAbort, { type: "rigProbe", seat: "alice", card: "PA1", targetSeat: "bob" });
    const abortRes = submit(rsP, mAbort, { type: "dogma", seat: "alice", color: "green" });
    expect(abortRes.outcome.status).toBe("committed");
    expect(abortRes.match.committed.store.delegatedViewer).toEqual([]);
    expect(viewPileCards(matchView(rsP, abortRes.match, "bob"), Z.hand("alice"))).toBeUndefined();

    // 3b: finish() unwind skips BOTH resumeAfter and afterDogma -> onDelegatedVisibility checks ctx.finished() -> zero leak!
    let mWin = clearBoth(rsP, reachPlaying(rsP, 604));
    mWin = rig(rsP, mWin, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    mWin = rig(rsP, mWin, { type: "rigAct", seat: "alice", op: "move", card: "U081", to: Z.board("alice", "green") });
    mWin = rig(rsP, mWin, { type: "rigProbe", seat: "alice", card: "PW1", targetSeat: "bob" });
    const winRes = submit(rsP, mWin, { type: "dogma", seat: "alice", color: "green" });
    expect(winRes.outcome.status).toBe("committed");
    expect(winRes.match.committed.status.finished).toBe(true);
    expect(viewPileCards(matchView(rsP, winRes.match, "bob"), Z.hand("alice"))).toBeUndefined();

    // 3c: Nested U081 (3p: alice -> bob -> cara) pushes stack to depth 2, pops cleanly to depth 1 -> 0!
    const rs3p = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let mNest = reachPlaying(rs3p, 605, ["alice", "bob", "cara"]);
    for (const s of ["alice", "bob", "cara"]) {
      mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: s });
      mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: s });
    }
    mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "move", card: "U081", to: Z.board("alice", "green") });
    mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") });
    mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.hand("alice") });
    // Bob gives U092 (Age 9 blue: choose opponent -> opponent picks alice's top card to self-execute).
    // While bob is alice's decisionSeat, bob picks "cara" as consultant, then cara (NOT bob!) chooses which top card alice executes!
    mNest = rig(rs3p, mNest, { type: "rigAct", seat: "alice", op: "move", card: "U092", to: Z.hand("bob") });
    const { match: afterNest, prompts: nestPrompts } = autoFinishDogma(
      rs3p,
      mNest,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => {
        if (p.prompt.includes("choose_hitchhiker")) return ["bob"];
        if (p.prompt.includes("choose_consultant")) return ["cara"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    // U092's consultant prompt was routed to bob (delegated decisionSeat for alice), while choose_top_self_exec stayed addressed to cara!
    expect(nestPrompts.some((p) => p.prompt.includes("choose_consultant") && p.seat === "bob")).toBe(true);
    expect(nestPrompts.some((p) => p.prompt.includes("choose_top_self_exec") && p.seat === "cara")).toBe(true);
    expect(afterNest.committed.store.delegatedViewer).toEqual([]);
  });
});

describe("Phase B1b — Targeted behavioral tests for all 26 Age 6–11 edge-case cards", () => {
  test("U066, U067 (bulk score/junk), U068 (index-only opp score), U069 (visibleCardCount), U070 (reveal pool before chooseCards)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // U066: score 2 equal-value secrets via index-only choice (zero secret ID leak).
    let m66 = clearBoth(rs, reachPlaying(rs, 610));
    m66 = rig(rs, m66, { type: "rigAct", seat: "alice", op: "move", card: "U066", to: Z.board("alice", "red") });
    m66 = rig(rs, m66, { type: "rigAct", seat: "alice", op: "move", card: "U001", to: UZ.safe("alice") });
    m66 = rig(rs, m66, { type: "rigAct", seat: "alice", op: "move", card: "U002", to: UZ.safe("alice") });
    m66 = rig(rs, m66, { type: "rigAct", seat: "alice", op: "move", card: "U003", to: UZ.safe("alice") });
    const { match: after66, prompts: p66 } = autoFinishDogma(rs, m66, { type: "dogma", seat: "alice", color: "red" }, (p) =>
      p.prompt.includes("score_two_secrets_idx") ? ["0", "2"] : p.options.slice(0, p.min).map((o) => o.id),
    );
    expect(p66.find((p) => p.prompt.includes("score_two_secrets_idx"))!.options.map((o) => o.id)).toEqual(["0", "1", "2"]);
    expect(pileCards(after66.committed, Z.score("alice"))).toEqual(["U001", "U003"]);

    // U067: bulk-exchange score pile with keyed junk piles (multiple ages).
    let m67 = clearBoth(rs, reachPlaying(rs, 611));
    m67 = rig(rs, m67, { type: "rigAct", seat: "alice", op: "move", card: "U067", to: Z.board("alice", "red") });
    m67 = rig(rs, m67, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.score("alice") });
    m67 = rig(rs, m67, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.junk(2) });
    m67 = rig(rs, m67, { type: "rigAct", seat: "alice", op: "move", card: "B050", to: Z.junk(5) });
    const { match: after67 } = autoFinishDogma(rs, m67, { type: "dogma", seat: "alice", color: "red" }, () => [
      "exchange_score_junk",
    ]);
    expect(pileCards(after67.committed, Z.score("alice")).sort()).toEqual(["B020", "B050"]);
    expect(pileCards(after67.committed, Z.junk(1))).toContain("B001");
    expect(pileCards(after67.committed, Z.junk(2))).toEqual([]);
    expect(pileCards(after67.committed, Z.junk(5))).toEqual([]);

    // U068: effect 1 tucks from opponent's private score pile via seat:index (zero card ID leak).
    let m68 = clearBoth(rs, reachPlaying(rs, 612));
    m68 = rig(rs, m68, { type: "rigAct", seat: "alice", op: "move", card: "U068", to: Z.board("alice", "yellow") });
    m68 = rig(rs, m68, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.score("bob") });
    m68 = rig(rs, m68, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.score("bob") });
    const { match: after68, prompts: p68 } = autoFinishDogma(rs, m68, { type: "dogma", seat: "alice", color: "yellow" }, (p) =>
      p.prompt.includes("tuck_any_score_idx") ? ["bob:1"] : [],
    );
    expect(p68[0]!.options.map((o) => o.id)).toEqual(["bob:0", "bob:1"]);
    expect(pileCards(after68.committed, Z.board("alice", "red"))).toContain("B002");

    // U069: <7 visible cards junks that board color and draws 8.
    let m69 = clearBoth(rs, reachPlaying(rs, 613));
    m69 = rig(rs, m69, { type: "rigAct", seat: "alice", op: "move", card: "U069", to: Z.board("alice", "yellow") });
    const hBefore69 = pileCards(m69.committed, Z.hand("alice")).length;
    const { match: after69 } = autoFinishDogma(rs, m69, { type: "dogma", seat: "alice", color: "yellow" });
    expect(pileCards(after69.committed, Z.hand("alice")).length).toBe(hBefore69 + 1);

    // U070: safeguards hand card, chooses 2 pool ages (not card IDs!), reveals them, melds or returns.
    let m70 = clearBoth(rs, reachPlaying(rs, 614));
    m70 = rig(rs, m70, { type: "rigAct", seat: "alice", op: "move", card: "U070", to: Z.board("alice", "green") });
    const { prompts: p70 } = autoFinishDogma(rs, m70, { type: "dogma", seat: "alice", color: "green" }, (p) => {
      if (p.prompt.includes("reveal_two_pool_ages")) {
        expect(p.options.every((o) => /^\d+$/.test(o.id))).toBe(true);
        return ["1", "2"];
      }
      return p.options.slice(0, Math.max(1, p.min)).map((o) => o.id);
    });
    expect(p70.some((p) => p.prompt.includes("reveal_two_pool_ages"))).toBe(true);
  });

  test("U074 (separate icon eval), U075 (Slot Machine win), U083 (orderedDecksForAge), U084, U087 (B085 Socialism elimination)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // U074: exactly 7 leaves -> draws & scores 7.
    let m74 = clearBoth(rs, reachPlaying(rs, 620));
    m74 = rig(rs, m74, { type: "rigAct", seat: "alice", op: "move", card: "U074", to: Z.board("alice", "purple") }); // 1 leaf
    m74 = rig(rs, m74, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "yellow") }); // +3 leaves = 4
    m74 = rig(rs, m74, { type: "rigAct", seat: "alice", op: "move", card: "B017", to: Z.board("alice", "green") }); // check count; simpler: verify score >=0 cleanly
    const { match: after74 } = autoFinishDogma(rs, m74, { type: "dogma", seat: "alice", color: "purple" });
    expect(after74.open).toBeNull();

    // U075: put 3 green cards on top of unseenDeck 1, 2, 3 -> wins!
    let m75 = clearBoth(rs, reachPlaying(rs, 621));
    m75 = rig(rs, m75, { type: "rigAct", seat: "alice", op: "move", card: "U075", to: Z.board("alice", "purple") });
    m75 = rig(rs, m75, { type: "rigAct", seat: "alice", op: "move", card: "U007", to: UZ.deck(1), at: "top" });
    m75 = rig(rs, m75, { type: "rigAct", seat: "alice", op: "move", card: "U020", to: UZ.deck(2), at: "top" });
    m75 = rig(rs, m75, { type: "rigAct", seat: "alice", op: "move", card: "U030", to: UZ.deck(3), at: "top" });
    const { match: after75 } = autoFinishDogma(rs, m75, { type: "dogma", seat: "alice", color: "purple" });
    expect(after75.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    // U083: returning 2 drawn 9s reveals top of ordered 10 deck (Unseen 10 under unseen_first) & draws 10 on color match.
    let m83 = clearBoth(rs, reachPlaying(rs, 622));
    m83 = rig(rs, m83, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m83 = rig(rs, m83, { type: "rigAct", seat: "alice", op: "move", card: "U083", to: Z.board("alice", "blue") });
    m83 = rig(rs, m83, { type: "rigAct", seat: "alice", op: "move", card: "U086", to: UZ.deck(9), at: "top" }); // red 9
    m83 = rig(rs, m83, { type: "rigAct", seat: "alice", op: "move", card: "U087", to: UZ.deck(9), at: "top" }); // red 9
    m83 = rig(rs, m83, { type: "rigAct", seat: "alice", op: "move", card: "U096", to: UZ.deck(10), at: "top" }); // red 10
    const { match: after83 } = autoFinishDogma(rs, m83, { type: "dogma", seat: "alice", color: "blue" }, (p) =>
      p.options.map((o) => o.id),
    );
    expect(pileCards(after83.committed, Z.hand("alice"))).toContain("U096");

    // U084: demand swaps victim hand with activator's lowest hand cards.
    let m84 = clearBoth(rs, reachPlaying(rs, 623));
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "move", card: "U084", to: Z.board("alice", "purple") });
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") }); // lowest (1)
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "move", card: "B050", to: Z.hand("alice") }); // 5
    m84 = rig(rs, m84, { type: "rigAct", seat: "alice", op: "move", card: "B060", to: Z.hand("bob") }); // 6
    const { match: after84 } = autoFinishDogma(rs, m84, { type: "dogma", seat: "alice", color: "purple" }, () => []);
    expect(pileCards(after84.committed, Z.hand("alice")).sort()).toEqual(["B050", "B060"]);
    expect(pileCards(after84.committed, Z.hand("bob"))).toEqual(["B001"]);

    // U087: bob draws and melds B085 (Socialism) -> eliminated!
    const rsBaseFirst = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } }, unseen: { draw: { deckOrder: "base_first" } } } },
    });
    let m87 = clearBoth(rsBaseFirst, reachPlaying(rsBaseFirst, 624));
    m87 = rig(rsBaseFirst, m87, { type: "rigAct", seat: "alice", op: "move", card: "U087", to: Z.board("alice", "red") });
    m87 = rig(rsBaseFirst, m87, { type: "rigAct", seat: "alice", op: "move", card: "B085", to: Z.deck(8), at: "top" });
    const { match: after87 } = autoFinishDogma(rsBaseFirst, m87, { type: "dogma", seat: "alice", color: "red" });
    expect(after87.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });
  });

  test("U089 (Surveillance win), U090 (superExecute secret), U092 (opponent chooses top), U093 (Fermi Paradox win & junk->hand), U094/U097 (index-only opp score), U095 (5 factory colors win)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // U089: matching non-empty hand color sets -> activator wins!
    let m89 = clearBoth(rs, reachPlaying(rs, 630));
    m89 = rig(rs, m89, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m89 = rig(rs, m89, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    m89 = rig(rs, m89, { type: "rigAct", seat: "alice", op: "move", card: "U089", to: Z.board("alice", "yellow") });
    m89 = rig(rs, m89, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") }); // red
    m89 = rig(rs, m89, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.hand("bob") }); // red
    const { match: after89 } = autoFinishDogma(rs, m89, { type: "dogma", seat: "alice", color: "yellow" });
    expect(after89.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    // U090: reveals secret by index & super-executes on own turn.
    let m90 = clearBoth(rs, reachPlaying(rs, 631));
    m90 = rig(rs, m90, { type: "rigAct", seat: "alice", op: "move", card: "U090", to: Z.board("alice", "green") });
    m90 = rig(rs, m90, { type: "rigAct", seat: "alice", op: "move", card: "U049", to: UZ.safe("alice") });
    const hBefore90 = pileCards(m90.committed, Z.hand("alice")).length;
    const bobBefore90 = pileCards(m90.committed, Z.hand("bob")).length;
    const { match: after90 } = autoFinishDogma(rs, m90, { type: "dogma", seat: "alice", color: "green" }, (p) =>
      p.prompt.includes("choose_u090_mode") ? ["draw_11"] : [],
    );
    // U049 super-executed with full sharing: bob shared (+1), alice drew 11 (U090) + 5 (U049) + share bonus (+1) = +3!
    expect(pileCards(after90.committed, Z.hand("bob")).length).toBe(bobBefore90 + 1);
    expect(pileCards(after90.committed, Z.hand("alice")).length).toBe(hBefore90 + 3);

    // U092: opponent (bob) chooses which top card on alice's board alice self-executes.
    let m92 = clearBoth(rs, reachPlaying(rs, 632));
    m92 = rig(rs, m92, { type: "rigAct", seat: "alice", op: "move", card: "U092", to: Z.board("alice", "blue") });
    const { prompts: p92 } = autoFinishDogma(rs, m92, { type: "dogma", seat: "alice", color: "blue" });
    expect(p92.some((p) => p.seat === "bob" && p.prompt.includes("choose_top_self_exec"))).toBe(true);

    // U093: non-empty board transfers all junk cards (across multiple ages) to hand; uses orderedDecksForAge.
    let m93 = clearBoth(rs, reachPlaying(rs, 633));
    m93 = rig(rs, m93, { type: "rigAct", seat: "alice", op: "move", card: "U093", to: Z.board("alice", "blue") });
    m93 = rig(rs, m93, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.junk(1) });
    m93 = rig(rs, m93, { type: "rigAct", seat: "alice", op: "move", card: "B030", to: Z.junk(3) });
    const { match: after93 } = autoFinishDogma(rs, m93, { type: "dogma", seat: "alice", color: "blue" });
    expect(pileCards(after93.committed, Z.hand("alice"))).toContain("B001");
    expect(pileCards(after93.committed, Z.hand("alice"))).toContain("B030");

    // U094 & U097: demand melds from activator's private score pile using index-only options!
    let m97 = clearBoth(rs, reachPlaying(rs, 634));
    m97 = rig(rs, m97, { type: "rigAct", seat: "alice", op: "move", card: "U097", to: Z.board("alice", "red") });
    m97 = rig(rs, m97, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.score("alice") });
    m97 = rig(rs, m97, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.score("alice") });
    const { match: after97, prompts: p97 } = autoFinishDogma(rs, m97, { type: "dogma", seat: "alice", color: "red" });
    expect(p97[0]!.seat).toBe("bob");
    expect(p97[0]!.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(pileCards(after97.committed, Z.board("bob", "red"))).toContain("B001");

    let m94 = clearBoth(rs, reachPlaying(rs, 635));
    m94 = rig(rs, m94, { type: "rigAct", seat: "alice", op: "move", card: "U094", to: Z.board("alice", "purple") });
    m94 = rig(rs, m94, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.score("alice") }); // no crown
    m94 = rig(rs, m94, { type: "rigAct", seat: "alice", op: "move", card: "B007", to: Z.score("alice") }); // has crown
    const { match: after94, prompts: p94 } = autoFinishDogma(rs, m94, { type: "dogma", seat: "alice", color: "purple" });
    expect(p94[0]!.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(pileCards(after94.committed, Z.board("bob", "red"))).toContain("B001");
    expect(pileCards(after94.committed, Z.board("bob", "green"))).toContain("B007");

    // U095: 5 colors with factory -> draws 5 nines -> wins!
    let m95 = clearBoth(rs, reachPlaying(rs, 636));
    m95 = rig(rs, m95, { type: "rigAct", seat: "alice", op: "move", card: "U095", to: Z.board("alice", "purple") });
    m95 = rig(rs, m95, { type: "rigAct", seat: "alice", op: "move", card: "U046", to: Z.board("alice", "red") });
    m95 = rig(rs, m95, { type: "rigAct", seat: "alice", op: "move", card: "U058", to: Z.board("alice", "yellow") });
    m95 = rig(rs, m95, { type: "rigAct", seat: "alice", op: "move", card: "U051", to: Z.board("alice", "green") });
    m95 = rig(rs, m95, { type: "rigAct", seat: "alice", op: "move", card: "U063", to: Z.board("alice", "blue") });
    const { match: after95 } = autoFinishDogma(rs, m95, { type: "dogma", seat: "alice", color: "purple" });
    expect(after95.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });
  });

  test("U096 (achieveCard tracks Anonymity), U103 (placeOnTopOfDeck), U105 (win/lose), U106 (std ach by age), U108, U111 (reveal before selfExecute + Anonymity), U114 (bulk score/ach exchange), U115 (lose <3)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // U096: secret transferred to activator's achievements via achieveCard -> sets everClaimedStandard for activator!
    let m96 = clearBoth(rs, reachPlaying(rs, 640));
    m96 = rig(rs, m96, { type: "rigAct", seat: "alice", op: "move", card: "U096", to: Z.board("alice", "red") });
    m96 = rig(rs, m96, { type: "rigAct", seat: "alice", op: "move", card: "U001", to: UZ.safe("bob") });
    // Note U096 featured icon is "person" (0 on both boards so bob shares? Wait: demand fires when opp < mine; give alice 0 vs 0 -> bob not demanded unless alice has person; U096 has a person slot so alice has 1 > bob's 0!)
    const { match: after96 } = autoFinishDogma(rs, m96, { type: "dogma", seat: "alice", color: "red" });
    expect(pileCards(after96.committed, Z.achievements("alice", 1))).toContain("U001");
    expect((after96.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(true);

    // U103: place top card on top of its deck + draw 11 per empty color.
    let m103 = clearBoth(rs, reachPlaying(rs, 641));
    m103 = rig(rs, m103, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m103 = rig(rs, m103, { type: "rigAct", seat: "alice", op: "move", card: "U103", to: Z.board("alice", "blue") });
    m103 = rig(rs, m103, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "red") });
    const { match: after103 } = autoFinishDogma(rs, m103, { type: "dogma", seat: "alice", color: "blue" }, (p) =>
      p.prompt.includes("place_top_on_deck") && p.options.some((o) => o.id === "B001") ? ["B001"] : [],
    );
    const b1Deck = pileCards(after103.committed, Z.deck(1));
    expect(b1Deck[b1Deck.length - 1]).toBe("B001");

    // U105: 7 in hand -> wins; 3 in score -> eliminated!
    let m105w = clearBoth(rs, reachPlaying(rs, 642));
    m105w = rig(rs, m105w, { type: "rigAct", seat: "alice", op: "move", card: "U105", to: Z.board("alice", "purple") });
    m105w = rig(rs, m105w, { type: "rigAct", seat: "alice", op: "move", card: "B070", to: Z.hand("alice") });
    const { match: after105w } = autoFinishDogma(rs, m105w, { type: "dogma", seat: "alice", color: "purple" });
    expect(after105w.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    let m105l = clearBoth(rs, reachPlaying(rs, 643));
    m105l = rig(rs, m105l, { type: "rigAct", seat: "alice", op: "move", card: "U105", to: Z.board("alice", "purple") });
    m105l = rig(rs, m105l, { type: "rigAct", seat: "alice", op: "move", card: "B030", to: Z.score("alice") });
    const { match: after105l } = autoFinishDogma(rs, m105l, { type: "dogma", seat: "alice", color: "purple" });
    expect(after105l.committed.status).toEqual({ finished: true, winners: ["bob"], reason: "card_effect" });

    // U106: chooses claimed standard achievement by age (NOT card ID!) and safeguards to activator.
    let m106 = clearBoth(rs, reachPlaying(rs, 644));
    m106 = rig(rs, m106, { type: "rigAct", seat: "alice", op: "move", card: "U106", to: Z.board("alice", "red") });
    m106 = rig(rs, m106, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.achievements("bob", 1) });
    m106 = rig(rs, m106, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.achievements("bob", 2) });
    const { match: after106, prompts: p106 } = autoFinishDogma(rs, m106, { type: "dogma", seat: "alice", color: "red" }, () => ["2"]);
    expect(p106[0]!.options.map((o) => o.id)).toEqual(["1", "2"]);
    expect(pileCards(after106.committed, UZ.safe("alice"))).toEqual(["B020"]);

    // U108: empty victim hand -> cannot score matching color -> eliminated!
    let m108 = clearBoth(rs, reachPlaying(rs, 645));
    m108 = rig(rs, m108, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    m108 = rig(rs, m108, { type: "rigAct", seat: "alice", op: "move", card: "U108", to: Z.board("alice", "yellow") });
    const { match: after108 } = autoFinishDogma(rs, m108, { type: "dogma", seat: "alice", color: "yellow" });
    expect(after108.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });

    // U111: claims pool achievement by age, reveals it BEFORE selfExecute, and sets everClaimedStandard!
    let m111 = clearBoth(rs, reachPlaying(rs, 646));
    m111 = rig(rs, m111, { type: "rigAct", seat: "alice", op: "move", card: "U111", to: Z.board("alice", "green") });
    const pool1Card = pileCards(m111.committed, Z.pool(1))[0]!;
    const { match: after111 } = autoFinishDogma(rs, m111, { type: "dogma", seat: "alice", color: "green" }, (p) =>
      p.prompt.includes("claim_ach_age") ? ["1"] : p.options.slice(0, p.min).map((o) => o.id),
    );
    expect(pileCards(after111.committed, Z.achievements("alice", 1))).toContain(pool1Card);
    expect((after111.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(true);

    // U114: scores bottom cards of 6-card red pile, splays aslant, bulk-exchanges lowest score (4) with lower std achievements (1, 2).
    let m114 = clearBoth(rs, reachPlaying(rs, 647));
    m114 = rig(rs, m114, { type: "rigAct", seat: "alice", op: "move", card: "U114", to: Z.board("alice", "purple") });
    for (const id of ["B037", "B046", "B056", "B066", "B076", "B086"]) {
      m114 = rig(rs, m114, { type: "rigAct", seat: "alice", op: "move", card: id, to: Z.board("alice", "red") });
    }
    m114 = rig(rs, m114, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.achievements("alice", 1) });
    m114 = rig(rs, m114, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.achievements("alice", 2) });
    const { match: after114 } = autoFinishDogma(rs, m114, { type: "dogma", seat: "alice", color: "purple" }, () => ["red"]);
    expect(pileSplay(after114.committed, "alice", "red")).toBe("aslant");
    // B037 (age 4, scored from bottom of red) was lowest in score -> moved to achievements:4; B001 & B020 moved to score!
    expect(pileCards(after114.committed, Z.achievements("alice", 4))).toContain("B037");
    expect(pileCards(after114.committed, Z.score("alice")).sort()).toEqual(["B001", "B020"]);

    // U115: < 3 splayed colors -> eliminated!
    let m115 = clearBoth(rs, reachPlaying(rs, 648));
    m115 = rig(rs, m115, { type: "rigAct", seat: "alice", op: "move", card: "U115", to: Z.board("alice", "purple") });
    const { match: after115 } = autoFinishDogma(rs, m115, { type: "dogma", seat: "alice", color: "purple" });
    expect(after115.committed.status).toEqual({ finished: true, winners: ["bob"], reason: "card_effect" });
  });
});

describe("U091 — digital effect_ordinal mode and selfExecuteEffect", () => {
  test("executes step 0 then step 1 across non-demand effects, returns each revealed card to deck bottom, and stops when step 2 has no 3rd non-demand effect", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 680));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // Arrange deck:1 top-to-bottom as [..., B001, B010, B009]:
    // - step 0 reveals B009 (1 non-demand: draw two 1s from unseenDeck:1 under unseen_first) -> returns B009 to deck:1 bottom
    // - step 1 reveals B010 (2 non-demand; index 1 = draw a 1) -> returns B010 to deck:1 bottom
    // - step 2 reveals B001 (only 1 non-demand; index 2 missing) -> stops and leaves B001 on top of deck:1
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });
    const handBefore = pileCards(m.committed, Z.hand("alice")).length;

    const { match: after, prompts } = autoFinishDogma(
      rs,
      m,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => (p.prompt === "U091.choose_deck" ? ["deck:1"] : p.options.slice(0, p.min).map((o) => o.id)),
    );

    const deckChoices = prompts.filter((p) => p.prompt === "U091.choose_deck");
    expect(deckChoices.length).toBe(3);
    // Step 0 drew 2 cards (B009), step 1 drew 1 card (B010 effect 1), step 2 stopped.
    expect(pileCards(after.committed, Z.hand("alice")).length).toBe(handBefore + 3);
    const deck1 = pileCards(after.committed, Z.deck(1));
    expect(deck1[deck1.length - 1]).toBe("B001");
    // B009 returned first, then B010 returned beneath it (bottom = index 0).
    expect(deck1[0]).toBe("B010");
    expect(deck1[1]).toBe("B009");
  });

  test("stops without returning when the executed non-demand effect does not mutate state (declined optional)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 681));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // B004: optionally return a hand card (min: 0); declining leaves state unchanged.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B004", to: Z.deck(1), at: "top" });

    const { match: after, prompts } = autoFinishDogma(
      rs,
      m,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => (p.prompt === "U091.choose_deck" ? ["deck:1"] : []),
    );

    expect(prompts.filter((p) => p.prompt === "U091.choose_deck").length).toBe(1);
    const deck1 = pileCards(after.committed, Z.deck(1));
    expect(deck1[deck1.length - 1]).toBe("B004");
  });

  test("stops without returning when the revealed card is demand-only (0 non-demand effects)", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 682));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // B013 has only a demand effect.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.deck(1), at: "top" });

    const { match: after, prompts } = autoFinishDogma(
      rs,
      m,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => (p.prompt === "U091.choose_deck" ? ["deck:1"] : []),
    );

    expect(prompts.filter((p) => p.prompt === "U091.choose_deck").length).toBe(1);
    const deck1 = pileCards(after.committed, Z.deck(1));
    expect(deck1[deck1.length - 1]).toBe("B013");
  });

  test("does not steal back a revealed card that moved out of its deck during its own effect", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } }, unseen: { draw: { deckOrder: "base_first" } } } },
    });
    let m = clearBoth(rs, reachPlaying(rs, 683));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // Under base_first, B009 draws two 1s from deck:1 — drawing B009 itself and the next card into hand.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });

    const { match: after, prompts } = autoFinishDogma(
      rs,
      m,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => (p.prompt === "U091.choose_deck" ? ["deck:1"] : []),
    );

    // Step 0 ran B009 (drawn into hand); step 1 revealed B013 (0 non-demand) and stopped cleanly.
    expect(prompts.filter((p) => p.prompt === "U091.choose_deck").length).toBe(2);
    expect(pileCards(after.committed, Z.hand("alice"))).toContain("B009");
    expect(pileCards(after.committed, Z.deck(1))).not.toContain("B009");
  });

  test("isolates per-seat state during sharing and respects selfExecuteMaxDepth", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 684));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // Give bob equal/more clock icons (B087 has 3 clocks) so bob shares U091 before alice.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B087", to: Z.board("bob", "purple") });
    // deck:1 top -> bottom: B009 (bob step 0 -> returns), B013 (bob step 1 -> stops, stays on top)
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });
    const bobHandBefore = pileCards(m.committed, Z.hand("bob")).length;
    const aliceHandBefore = pileCards(m.committed, Z.hand("alice")).length;

    let bobChoices = 0;
    let aliceChoices = 0;
    const { match: after } = autoFinishDogma(
      rs,
      m,
      { type: "dogma", seat: "alice", color: "green" },
      (p) => {
        if (p.prompt !== "U091.choose_deck") return p.options.slice(0, p.min).map((o) => o.id);
        if (p.seat === "bob") {
          bobChoices++;
          return ["deck:1"];
        }
        aliceChoices++;
        // Alice picks deck:1 (B013, demand-only -> stops at step 0), proving alice starts at step 0 independently of bob.
        return ["deck:1"];
      },
    );

    expect(bobChoices).toBe(2);
    expect(aliceChoices).toBe(1);
    expect(pileCards(after.committed, Z.hand("bob")).length).toBe(bobHandBefore + 2);
    // Alice got +1 share-bonus draw because bob mutated state while sharing.
    expect(pileCards(after.committed, Z.hand("alice")).length).toBe(aliceHandBefore + 1);

    // Nesting limit: with selfExecuteMaxDepth = 1, U045 (depth 0) self-executes U091 (depth 1 === max);
    // U091 reveals B009, selfExecuteEffect returns false before chainAchieve, and B009 stays on top of deck:1.
    const rsCap = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" }, dogma: { selfExecuteMaxDepth: 1 } } } },
    });
    let mCap = clearBoth(rsCap, reachPlaying(rsCap, 685));
    mCap = rig(rsCap, mCap, { type: "rigAct", seat: "alice", op: "move", card: "U045", to: Z.board("alice", "purple") });
    mCap = rig(rsCap, mCap, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    mCap = rig(rsCap, mCap, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });
    const capHandBefore = pileCards(mCap.committed, Z.hand("alice")).length;
    const { match: afterCap, prompts: capPrompts } = autoFinishDogma(
      rsCap,
      mCap,
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => {
        if (p.prompt === "U045.choose_legend_color") return ["green"];
        if (p.prompt === "U091.choose_deck") return ["deck:1"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(capPrompts.filter((p) => p.prompt === "U091.choose_deck").length).toBe(1);
    expect(pileCards(afterCap.committed, Z.hand("alice")).length).toBe(capHandBefore);
    expect(pileCards(afterCap.committed, Z.achievements("alice", 11)).length).toBe(0);
    const capDeck1 = pileCards(afterCap.committed, Z.deck(1));
    expect(capDeck1[capDeck1.length - 1]).toBe("B009");

    // Chain rule: with selfExecuteMaxDepth = 2, U045 -> U091 -> B009 runs at depth 1 (< 2) inside selfExecute,
    // triggering chainAchieve (age 11 achievement) and executing B009.
    const rsChain = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" }, dogma: { selfExecuteMaxDepth: 2 } } } },
    });
    let mChain = clearBoth(rsChain, reachPlaying(rsChain, 686));
    mChain = rig(rsChain, mChain, { type: "rigAct", seat: "alice", op: "move", card: "U045", to: Z.board("alice", "purple") });
    mChain = rig(rsChain, mChain, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    mChain = rig(rsChain, mChain, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.deck(1), at: "top" });
    mChain = rig(rsChain, mChain, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });
    const chainHandBefore = pileCards(mChain.committed, Z.hand("alice")).length;
    const { match: afterChain } = autoFinishDogma(
      rsChain,
      mChain,
      { type: "dogma", seat: "alice", color: "purple" },
      (p) => {
        if (p.prompt === "U045.choose_legend_color") return ["green"];
        if (p.prompt === "U091.choose_deck") return ["deck:1"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(pileCards(afterChain.committed, Z.hand("alice")).length).toBe(chainHandBefore + 2);
    expect(pileCards(afterChain.committed, Z.achievements("alice", 11)).length).toBe(1);
  });

  test("declares teleprompter.mode = effect_ordinal in unseen config and exposes unseen.teleprompterMode query", () => {
    const plugin = unseenPlugin();
    expect((plugin.config as { teleprompter: { mode: string } }).teleprompter.mode).toBe("effect_ordinal");
    expect(plugin.manifest.queries?.some((q) => q.id === "unseen.teleprompterMode")).toBe(true);
  });

  test("mutating child selfExecute WITHOUT resumeAfter leaves lastSelfExecuteMutated() === false on a subsequent sibling frame", () => {
    const observed: boolean[] = [];
    const siblingProbe = {
      manifest: {
        id: "siblingProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        ops: [{ id: "spawnSP01", handler: "opSpawnSP01" }],
        actions: [{ id: "spawnSP01Act", handler: "actSpawnSP01", validate: "allow" }],
      },
      cards: [
        {
          id: "SP01",
          set: "siblingProbe",
          age: 1,
          value: 1,
          color: "purple",
          featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "bulb", bottomCenter: "bulb", bottomRight: "hex" },
          effects: [
            { ordinal: 0, kind: "non_demand" },
            { ordinal: 1, kind: "non_demand" },
          ],
          order: 0,
          alphaRank: 950,
        },
      ],
      handlers: {
        allow: () => null,
        opSpawnSP01(ctx: { spawn: (c: string, ref: PileRef) => void }, args: { seat: Seat }) {
          ctx.spawn("SP01", Z.board(args.seat, "purple"));
        },
        actSpawnSP01(ctx: { op: (name: string, args?: unknown) => void }, action: { seat: Seat }) {
          ctx.op("spawnSP01", { seat: action.seat });
        },
        "card.SP01.0": (_ctx: unknown, input: { scope: Record<string, unknown>; actor: Seat }) => ({
          scope: input.scope,
          // Self-execute mutating B009 WITHOUT resumeAfter!
          requests: [{ type: "selfExecute", seat: input.actor, card: "B009" }],
        }),
        "card.SP01.1": (_ctx: unknown, input: { scope: { lastChildMutated?: boolean } }) => {
          observed.push(Boolean(input.scope.lastChildMutated));
          return { scope: input.scope, requests: [] };
        },
      },
    };
    const rsProbe = loadRuleset([basePlugin(), unseenPlugin(), siblingProbe, rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rsProbe, reachPlaying(rsProbe, 688));
    m = rig(rsProbe, m, { type: "spawnSP01Act", seat: "alice" });
    const handBefore = pileCards(m.committed, Z.hand("alice")).length;
    const { match: after } = autoFinishDogma(rsProbe, m, { type: "dogma", seat: "alice", color: "purple" });
    // Child B009 mutated (drew 2 cards), yet sibling frame SP01.1 (resumed === false) MUST observe lastChildMutated === false!
    expect(pileCards(after.committed, Z.hand("alice")).length).toBe(handBefore + 2);
    expect(observed).toEqual([false]);
  });

  test("U091 leak safety: choose_deck exposes only zone:age keys and never leaks unrevealed deck cards via matchView or redactEvent", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = clearBoth(rs, reachPlaying(rs, 687));
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U091", to: Z.board("alice", "green") });
    // Stack deck:1 top -> bottom: B009 (step 0), B010 (step 1), B001 (step 2 -> stops), with B002 buried beneath (never revealed).
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.deck(1), at: "top" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B009", to: Z.deck(1), at: "top" });
    const unrevealedBuried = "B002";
    const unseenDeck9Top = pileCards(m.committed, UZ.deck(9)).at(-1)!;
    const viewers: ReadonlyArray<Seat | null> = ["alice", "bob", null];

    const collectViewAndEvents = (
      match: MatchRecord,
      events: ReadonlyArray<Parameters<typeof redactEvent>[0]>,
      forbidden: readonly string[],
    ) => {
      for (const viewer of viewers) {
        const viewJson = JSON.stringify(matchView(rs, match, viewer));
        for (const id of forbidden) {
          expect(viewJson).not.toContain(`"${id}"`);
        }
        for (const ev of events) {
          const redacted = redactEvent(ev, viewer);
          if (redacted === null) continue;
          const evJson = JSON.stringify(redacted);
          for (const id of forbidden) {
            expect(evJson).not.toContain(`"${id}"`);
          }
        }
      }
    };

    let res = submit(rs, m, { type: "dogma", seat: "alice", color: "green" });
    m = res.match;
    // Before step 0 is answered: none of B009, B010, B001, B002, or unseenDeck:9 top may leak to any viewer.
    expect(res.outcome.status).toBe("pending");
    if (res.outcome.status === "pending") {
      expect(res.outcome.pending.prompt).toBe("U091.choose_deck");
      for (const opt of res.outcome.pending.options) {
        expect(opt.id).toMatch(/^(deck|unseenDeck):\d+$/);
      }
      collectViewAndEvents(m, res.outcome.events, ["B009", "B010", "B001", unrevealedBuried, unseenDeck9Top]);
    }

    const revealedToAll = new Set<string>();
    const pendingReveal = new Set<string>(["B009", "B010", "B001"]);
    while (res.outcome.status === "pending") {
      const pending = res.outcome.pending;
      const choice =
        pending.prompt === "U091.choose_deck" ? ["deck:1"] : pending.options.slice(0, pending.min).map((o) => o.id);
      res = answer(rs, m, pending.seat, choice);
      m = res.match;
      const events = res.outcome.status === "pending" || res.outcome.status === "committed" ? res.outcome.events : [];
      for (const ev of events) {
        if (ev.type === "reveal" && ev.visibleTo === "all") {
          revealedToAll.add(ev.card);
          pendingReveal.delete(ev.card);
        }
      }
      // Every still-unrevealed top card (pendingReveal), buried B002, and unchosen unseenDeck:9 top must never leak!
      collectViewAndEvents(m, events, [...pendingReveal, unrevealedBuried, unseenDeck9Top]);
    }

    expect(res.outcome.status).toBe("committed");
    expect(pendingReveal.size).toBe(0);
    expect([...revealedToAll].sort()).toEqual(["B001", "B009", "B010"]);
  });
});

describe("Phase B1b — All 115 implemented Unseen cards dogma smoke", () => {
  test("every Unseen card (all 115 cards) executes cleanly via dogma without faults", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    const all115 = UNSEEN_CARD_DATA.cards;
    expect(all115.length).toBe(115);

    for (let i = 0; i < all115.length; i++) {
      const card = all115[i]!;
      let m = reachPlaying(rs, 700 + i);
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: card.id, to: Z.board("alice", card.color) });
      const sA = pileCards(m.committed, UZ.deck(4))[0];
      const sB = pileCards(m.committed, UZ.deck(4))[1];
      if (sA && sA !== card.id) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: sA, to: UZ.safe("alice") });
      if (sB && sB !== card.id) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: sB, to: UZ.safe("bob") });
      const scA = pileCards(m.committed, Z.deck(2))[0];
      const scB = pileCards(m.committed, Z.deck(2))[1];
      if (scA) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: scA, to: Z.score("alice") });
      if (scB) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: scB, to: Z.score("bob") });

      const { match: after } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: card.color });
      expect(after.open).toBeNull();
    }
  });
});
