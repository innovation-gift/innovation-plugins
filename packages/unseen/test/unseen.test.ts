import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CARD_SDK_CODE_HASH, Z, type CardData } from "@innovation/card-sdk";
import { collectTsSourceFiles, computePluginCodeHash } from "@innovation/card-sdk/tooling";
import { basePlugin } from "@innovation/base";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type MatchView,
  type NativePluginBundle,
  type OpCtx,
  type PileRef,
  type PileView,
  type Seat,
} from "@innovation/engine";
import { createServer, PluginRegistry, SqliteMatchStore, verifyReplayBundle, type ReplayBundle } from "@innovation/server";
import { unseenPlugin, UZ } from "../src/index.ts";

const SEATS: Seat[] = ["alice", "bob"];
const HOST_FIRST = { config: { base: { setup: { firstPlayerRule: "host_first" } } } };

function pileCards(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function pileSplay(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
}

function findPile(view: MatchView, ref: PileRef): PileView {
  const found = view.piles.find(
    (p) => p.zone === ref.zone && p.seat === ref.seat && p.key === ref.key,
  );
  if (!found) throw new Error(`missing pile ${pileKey(ref)} in view`);
  return found;
}

function rig(rs: ReturnType<typeof loadRuleset>, match: MatchRecord, action: Record<string, unknown>) {
  const res = submit(rs, match, action as unknown as Action);
  expect(res.outcome.status).toBe("committed");
  return res;
}

function reachPlaying(rs: ReturnType<typeof loadRuleset>, seed = 1, seats: Seat[] = SEATS) {
  let { match } = startMatch(rs, { matchId: `unseen-${seed}`, seats, seed });
  for (const seat of seats) {
    const card = pileCards(match.committed, Z.hand(seat))[0]!;
    const res = submit(rs, match, { type: "initial_meld", seat, card });
    expect(res.outcome.status).toBe("committed");
    match = res.match;
  }
  return match;
}

/** Test-only rigging helper plugin for setting up deterministic Unseen scenarios. */
function rigPlugin(): NativePluginBundle {
  return {
    manifest: {
      id: "rig",
      version: "0.1.0",
      engineApi: "^0.1",
      requires: ["base", "unseen"],
      store: [{ id: "rigCoin", scope: "shared", visibility: "all", initial: [] }],
      ops: [
        { id: "rigMove", handler: "opRigMove" },
        { id: "rigSetCoins", handler: "opRigSetCoins" },
        { id: "rigPopCoin", handler: "opRigPopCoin" },
      ],
      actions: [{ id: "rigAct", handler: "actRig", validate: "allow" }],
      interceptors: [{ id: "rig.coin", op: "flipCoin", stage: "instead", handler: "intCoin" }],
    },
    handlers: {
      allow: () => null,
      opRigMove(ctx: OpCtx, args: { card: CardId; to: PileRef }) {
        const card = ctx.card(args.card) as unknown as CardData;
        const candidates: PileRef[] = [Z.deck(card.age), UZ.deck(card.age), Z.pool(card.age), Z.junk(card.age)];
        for (const seat of ctx.seats()) {
          candidates.push(Z.hand(seat), Z.score(seat), UZ.safe(seat), Z.board(seat, card.color), Z.achievements(seat, card.age));
        }
        for (const from of candidates) {
          if (ctx.pile(from).cards.includes(args.card)) {
            if (pileKey(from) === pileKey(args.to)) return;
            ctx.move(args.card, from, args.to);
            return;
          }
        }
        throw new Error(`could not locate ${args.card}`);
      },
      opRigSetCoins(ctx: OpCtx, args: { flips: boolean[] }) {
        ctx.setStore("rigCoin", args.flips);
      },
      opRigPopCoin(ctx: OpCtx): boolean | null {
        const flips = ctx.store<boolean[]>("rigCoin");
        if (flips.length === 0) return null;
        const [head, ...rest] = flips;
        ctx.setStore("rigCoin", rest);
        return head!;
      },
      intCoin(ctx: Ctx) {
        const rigged = ctx.op<boolean | null>("rigPopCoin", {});
        if (rigged === null) return { action: "pass" };
        return { action: "replace", result: rigged };
      },
      actRig(
        ctx: Ctx,
        args: {
          seat: Seat;
          op?: string;
          card?: CardId;
          to?: PileRef;
          from?: PileRef | string;
          owner?: Seat;
          age?: number;
          set?: string;
          color?: string;
          direction?: string;
          flips?: boolean[];
          targetSeat?: Seat;
        },
      ) {
        if (args.op === "move" && args.card && args.to) {
          ctx.op("rigMove", { card: args.card, to: args.to });
        } else if (args.op === "safeguard" && args.card) {
          ctx.op("safeguard", { seat: args.targetSeat ?? args.seat, card: args.card, from: args.from ?? "hand", owner: args.owner });
        } else if (args.op === "drawAndSafeguard" && args.age !== undefined) {
          ctx.op("drawAndSafeguard", { seat: args.targetSeat ?? args.seat, age: args.age, ...(args.set ? { set: args.set } : {}) });
        } else if (args.op === "splay" && args.color && args.direction) {
          ctx.op("splay", { seat: args.targetSeat ?? args.seat, color: args.color, direction: args.direction });
        } else if (args.op === "eliminate") {
          ctx.op("eliminate", { seat: args.targetSeat ?? args.seat });
        } else if (args.op === "junkDeck" && args.age !== undefined) {
          ctx.op("junkDeck", { age: args.age, ...(args.set ? { set: args.set } : {}) });
        } else if (args.op === "setCoins" && args.flips) {
          ctx.op("rigSetCoins", { flips: args.flips });
        } else if (args.op === "return" && args.card) {
          ctx.op("return", { seat: args.targetSeat ?? args.seat, card: args.card, from: args.from ?? "hand" });
        } else if (args.op === "draw" && args.age !== undefined) {
          ctx.op("draw", { seat: args.targetSeat ?? args.seat, age: args.age, purpose: "draw", ...(args.set ? { set: args.set } : {}) });
        } else if (args.op === "achieve" && args.age !== undefined) {
          ctx.op("achieve", { seat: args.targetSeat ?? args.seat, age: args.age });
        } else if (args.op === "achieveCard" && args.card) {
          ctx.op("achieveCard", { seat: args.targetSeat ?? args.seat, card: args.card, from: args.from ?? "hand", owner: args.owner });
        } else if (args.op === "chainAchieve" && args.age !== undefined) {
          ctx.op("chainAchieve", { seat: args.targetSeat ?? args.seat, age: args.age, ...(args.set ? { set: args.set } : {}) });
        } else if (args.op === "checkSpecials") {
          ctx.invoke("base", "checkSpecials");
        }
      },
    },
  };
}

describe("Phase B0b — @innovation/unseen core mechanics, codeHash, and config", () => {
  test("unseenPlugin().codeHash binds CARD_SDK_CODE_HASH and packages/unseen/src and changes ruleset.hash", () => {
    const u1 = unseenPlugin();
    const u2 = unseenPlugin();
    expect(typeof u1.codeHash).toBe("string");
    expect(u1.codeHash!.length).toBe(64);
    expect(u1.codeHash).toBe(u2.codeHash);

    const unseenSrcDir = join(import.meta.dir, "../src");
    const files = collectTsSourceFiles(unseenSrcDir, "unseen/");
    expect(files.some(([p]) => p === "unseen/rules.ts")).toBe(true);
    expect(files.some(([p]) => p === "unseen/cards.ts")).toBe(true);
    expect(u1.codeHash).toBe(computePluginCodeHash(unseenSrcDir, "unseen", CARD_SDK_CODE_HASH));

    const rs1 = loadRuleset([basePlugin(), u1]);
    const rs2 = loadRuleset([basePlugin(), { ...u2, codeHash: computePluginCodeHash(unseenSrcDir, "unseen", "0".repeat(64)) }]);
    expect(rs1.hash).not.toBe(rs2.hash);
  });

  test("supply setup, +1 achievement target, deck routing, safe capacity by splay, board unsplay on safeguard, and onEliminate cleanup", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 101);

    // 1. All 115 Unseen cards (minus 2 dealt at setup = 113) spawned; 2p target bumped from 6 -> 7.
    let unseenDeckTotal = 0;
    for (let age = 1; age <= 11; age++) {
      unseenDeckTotal += pileCards(match.committed, UZ.deck(age)).length;
    }
    expect(unseenDeckTotal).toBe(113);
    expect(match.committed.store.target).toBe(7);

    // 2. drawAndSafeguard draws from unseenDeck when set: "unseen" and caps at 5 (best splay = none).
    for (let i = 0; i < 6; i++) {
      match = submit(rs, match, { type: "rigAct", seat: "alice", op: "drawAndSafeguard", age: 1, set: "unseen" }).match;
    }
    expect(pileCards(match.committed, UZ.safe("alice")).length).toBe(5);
    // 6th call did not leak a card into alice's hand because capacity check blocked draw.
    expect(pileCards(match.committed, Z.hand("alice")).length).toBe(1);

    // 3. Splaying a board color up lowers safeLimit to 2; existing 5 secrets stay, further safeguards fail.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "red") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.board("alice", "red") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "splay", color: "red", direction: "up" }).match;
    expect(pileSplay(match.committed, "alice", "red")).toBe("up");
    expect(pileCards(match.committed, UZ.safe("alice")).length).toBe(5);
    // Attempt another safeguard from hand: refused (safe remains 5, hand untouched).
    const hCard = pileCards(match.committed, Z.hand("alice"))[0]!;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "safeguard", card: hCard, from: "hand" }).match;
    expect(pileCards(match.committed, UZ.safe("alice")).length).toBe(5);
    expect(pileCards(match.committed, Z.hand("alice"))).toContain(hCard);

    // 4. Returning an Unseen secret routes back to unseenDeck (not base deck).
    const secret0 = pileCards(match.committed, UZ.safe("alice"))[0]!;
    const baseDeck1Before = pileCards(match.committed, Z.deck(1)).length;
    const unseenDeck1Before = pileCards(match.committed, UZ.deck(1)).length;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "return", card: secret0, from: UZ.safe("alice") }).match;
    expect(pileCards(match.committed, Z.deck(1)).length).toBe(baseDeck1Before);
    expect(pileCards(match.committed, UZ.deck(1)).length).toBe(unseenDeck1Before + 1);
    expect(pileCards(match.committed, UZ.deck(1))[0]).toBe(secret0);

    // 5. Safeguarding from a 2-card splayed board pile unsplays the board pile cleanly (base owns board attr).
    let mSplay = reachPlaying(rs, 102);
    mSplay = rig(rs, mSplay, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "red") }).match;
    mSplay = rig(rs, mSplay, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.board("alice", "red") }).match;
    mSplay = rig(rs, mSplay, { type: "rigAct", seat: "alice", op: "splay", color: "red", direction: "left" }).match;
    expect(pileSplay(mSplay.committed, "alice", "red")).toBe("left");
    mSplay = rig(rs, mSplay, { type: "rigAct", seat: "alice", op: "safeguard", card: "B002", from: "board_top" }).match;
    expect(pileCards(mSplay.committed, UZ.safe("alice"))).toContain("B002");
    expect(pileSplay(mSplay.committed, "alice", "red")).toBe("none");

    // 6. Set-scoped junkDeck(age, "unseen") junks only unseenDeck, leaving base deck intact.
    const baseDeck2Before = pileCards(mSplay.committed, Z.deck(2)).length;
    mSplay = rig(rs, mSplay, { type: "rigAct", seat: "alice", op: "junkDeck", age: 2, set: "unseen" }).match;
    expect(pileCards(mSplay.committed, UZ.deck(2))).toEqual([]);
    expect(pileCards(mSplay.committed, Z.deck(2)).length).toBe(baseDeck2Before);

    // 7. onEliminate junks every card in the eliminated seat's safe.
    const rs3p = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m3 = reachPlaying(rs3p, 103, ["alice", "bob", "cara"]);
    expect(m3.committed.store.target).toBe(6); // 3p base 5 + 1 unseen
    m3 = rig(rs3p, m3, { type: "rigAct", seat: "alice", targetSeat: "bob", op: "drawAndSafeguard", age: 1, set: "unseen" }).match;
    const bobSecret = pileCards(m3.committed, UZ.safe("bob"))[0]!;
    m3 = rig(rs3p, m3, { type: "rigAct", seat: "alice", targetSeat: "bob", op: "eliminate" }).match;
    expect(pileCards(m3.committed, UZ.safe("bob"))).toEqual([]);
    expect(pileCards(m3.committed, Z.junk(1))).toContain(bobSecret);

    // 8. Config schema refuses invalid overrides.
    expect(() =>
      loadRuleset([basePlugin(), unseenPlugin()], {
        match: { config: { unseen: { safe: { ownerCanSee: "yes" } } } },
      }),
    ).toThrow("INVALID_CONFIG");
  });

  test("achieve from safe: additive legal + actionInterceptors.instead with strict validateAction vs resolve parity", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 110);

    // Put an age-1 secret (U001) and an age-3 secret (U030) in alice's safe.
    // Give alice a top age-2 card and score 5 (enough for age 1, too low for age 3 both in top age and score).
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U001", to: UZ.safe("alice") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U030", to: UZ.safe("alice") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B016", to: Z.board("alice", "red") }).match; // age 2
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B046", to: Z.score("alice") }).match; // age 5

    // Legal actions include achieve from safe index 0 (age 1, cost 5) AND standard pool age 1, but NOT index 1 (age 3).
    const legal = matchLegal(rs, match, "alice") as Array<{
      type: string;
      seat?: Seat;
      age?: number;
      fromSafeIndex?: number;
      required?: number;
    }>;
    expect(legal).toContainEqual({ type: "achieve", seat: "alice", age: 1, fromSafeIndex: 0, required: 5 });
    expect(legal.some((a) => a.type === "achieve" && a.fromSafeIndex === 1)).toBe(false);
    expect(legal.some((a) => a.type === "achieve" && a.age === 1 && a.fromSafeIndex === undefined)).toBe(true);

    // Bidirectional validateAction === submit parity across invalid cases.
    const invalidCases: Array<{ action: Record<string, unknown>; code: string }> = [
      { action: { type: "achieve", seat: "alice", age: 1, fromSafeIndex: -1 }, code: "INVALID_SAFE_INDEX" },
      { action: { type: "achieve", seat: "alice", age: 1, fromSafeIndex: 2 }, code: "INVALID_SAFE_INDEX" },
      { action: { type: "achieve", seat: "alice", age: 1, fromSafeIndex: 0.5 }, code: "INVALID_SAFE_INDEX" },
      { action: { type: "achieve", seat: "alice", age: 1, fromSafeIndex: "0" }, code: "INVALID_SAFE_INDEX" },
      { action: { type: "achieve", seat: "alice", age: 1, fromSafeIndex: null }, code: "INVALID_SAFE_INDEX" },
      { action: { type: "achieve", seat: "alice", age: 2, fromSafeIndex: 0 }, code: "SAFE_AGE_MISMATCH" },
      { action: { type: "achieve", seat: "alice", age: -1, fromSafeIndex: 0 }, code: "INVALID_AGE" },
      { action: { type: "achieve", seat: "alice", age: 3, fromSafeIndex: 1 }, code: "TOP_CARD_TOO_LOW" },
      { action: { type: "achieve", seat: "bob", age: 1, fromSafeIndex: 0 }, code: "NOT_YOUR_TURN" },
    ];
    for (const { action, code } of invalidCases) {
      const val = validateAction(rs, match, action as never);
      expect(val.ok).toBe(false);
      if (!val.ok) expect(val.error.code).toBe(code);
      const sub = submit(rs, match, action as never);
      expect(sub.outcome.status).toBe("rejected");
      if (sub.outcome.status === "rejected") expect(sub.outcome.error.code).toBe(code);
    }

    // Score too low case: give alice an age-3 top card so TOP_CARD_TOO_LOW passes, leaving SCORE_TOO_LOW (cost 15 > 5).
    const mHighTop = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B026", to: Z.board("alice", "blue") }).match;
    const lowVal = validateAction(rs, mHighTop, { type: "achieve", seat: "alice", age: 3, fromSafeIndex: 1 });
    expect(lowVal.ok).toBe(false);
    if (!lowVal.ok) expect(lowVal.error.code).toBe("SCORE_TOO_LOW");
    const lowSub = submit(rs, mHighTop, { type: "achieve", seat: "alice", age: 3, fromSafeIndex: 1 });
    expect(lowSub.outcome.status).toBe("rejected");
    if (lowSub.outcome.status === "rejected") expect(lowSub.outcome.error.code).toBe("SCORE_TOO_LOW");

    // Valid achieve from safe index 0 passes validateAction and commits via submit!
    const validAct = { type: "achieve", seat: "alice", age: 1, fromSafeIndex: 0 };
    expect(validateAction(rs, match, validAct)).toEqual({ ok: true });
    const achieved = submit(rs, match, validAct);
    expect(achieved.outcome.status).toBe("committed");
    expect(pileCards(achieved.match.committed, Z.achievements("alice", 1))).toContain("U001");
    expect(pileCards(achieved.match.committed, UZ.safe("alice"))).toEqual(["U030"]);
    // Standard pool age 1 was untouched.
    expect(pileCards(achieved.match.committed, Z.pool(1)).length).toBe(1);

    // Standard achieve (without fromSafeIndex) still claims from achievementPool normally.
    const stdAct = { type: "achieve", seat: "alice", age: 1 };
    expect(validateAction(rs, match, stdAct)).toEqual({ ok: true });
    const stdRes = submit(rs, match, stdAct);
    expect(stdRes.outcome.status).toBe("committed");
    expect(pileCards(stdRes.match.committed, Z.pool(1)).length).toBe(0);
    expect(pileCards(stdRes.match.committed, UZ.safe("alice"))).toEqual(["U001", "U030"]);
  });
});

describe("Phase B0b — 4 Unseen boundary cards (U002, U030, U071, U113)", () => {
  test("U002 (demand): reveals hands and either scores matching colors or swaps victim hand with activator score pile", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 120);

    // Put U002 (Age 1 red, castle) on alice's board + extra castles so bob is demanded.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U002", to: Z.board("alice", "red") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "blue") }).match;
    // Empty alice's hand and put 1 blue card (B010) in alice's hand + 1 card (B020) in alice's score pile.
    for (const c of pileCards(match.committed, Z.hand("alice"))) {
      match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.deck(1) }).match;
    }
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.hand("alice") }).match; // blue
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.score("alice") }).match;

    // Empty bob's hand and put 1 green card (B008, no blue -> shortfall triggers hand <-> score exchange!).
    for (const c of pileCards(match.committed, Z.hand("bob"))) {
      match = rig(rs, match, { type: "rigAct", seat: "bob", op: "move", card: c, to: Z.deck(1) }).match;
    }
    match = rig(rs, match, { type: "rigAct", seat: "bob", op: "move", card: "B008", to: Z.hand("bob") }).match;

    const res = submit(rs, match, { type: "dogma", seat: "alice", color: "red" });
    expect(res.outcome.status).toBe("committed");
    if (res.outcome.status !== "committed") throw new Error("expected committed");
    // Both hands were revealed via revealZone.
    const revEvents = res.outcome.events.filter((e) => e.type === "reveal");
    expect(revEvents.some((e) => e.type === "reveal" && e.card === "B010" && e.pile.zone === "hand")).toBe(true);
    expect(revEvents.some((e) => e.type === "reveal" && e.card === "B008" && e.pile.zone === "hand")).toBe(true);
    // Victim's hand (B008) swapped with activator's score pile (B020).
    expect(pileCards(res.match.committed, Z.hand("bob"))).toEqual(["B020"]);
    expect(pileCards(res.match.committed, Z.score("alice"))).toEqual(["B008"]);

    // Non-shortfall branch: bob HAS a blue card (B011) -> scores it and does NOT swap hand/score!
    let mMatch = reachPlaying(rs, 121);
    mMatch = rig(rs, mMatch, { type: "rigAct", seat: "alice", op: "move", card: "U002", to: Z.board("alice", "red") }).match;
    mMatch = rig(rs, mMatch, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "blue") }).match;
    for (const c of pileCards(mMatch.committed, Z.hand("alice"))) {
      mMatch = rig(rs, mMatch, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.deck(1) }).match;
    }
    mMatch = rig(rs, mMatch, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.hand("alice") }).match; // blue
    mMatch = rig(rs, mMatch, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.score("alice") }).match;
    for (const c of pileCards(mMatch.committed, Z.hand("bob"))) {
      mMatch = rig(rs, mMatch, { type: "rigAct", seat: "bob", op: "move", card: c, to: Z.deck(1) }).match;
    }
    mMatch = rig(rs, mMatch, { type: "rigAct", seat: "bob", op: "move", card: "B011", to: Z.hand("bob") }).match; // blue
    const resMatch = submit(rs, mMatch, { type: "dogma", seat: "alice", color: "red" });
    expect(resMatch.outcome.status).toBe("committed");
    expect(pileCards(resMatch.match.committed, Z.score("bob"))).toContain("B011");
    expect(pileCards(resMatch.match.committed, Z.score("alice"))).toEqual(["B020"]);

    // Cancelled-score branch: if a score interceptor cancels bob's score, shortfall becomes true and swaps hand/score!
    const cancelScorePlugin: NativePluginBundle = {
      manifest: {
        id: "cancelScore",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        interceptors: [{ id: "cancelScore.int", op: "score", stage: "instead", handler: "intScore" }],
      },
      handlers: {
        intScore: () => ({ action: "cancel", result: false }),
      },
    };
    const rsCancel = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin(), cancelScorePlugin], { match: HOST_FIRST });
    let mCancel = reachPlaying(rsCancel, 122);
    mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "alice", op: "move", card: "U002", to: Z.board("alice", "red") }).match;
    mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "blue") }).match;
    for (const c of pileCards(mCancel.committed, Z.hand("alice"))) {
      mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.deck(1) }).match;
    }
    mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.hand("alice") }).match; // blue
    mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "alice", op: "move", card: "B020", to: Z.score("alice") }).match;
    for (const c of pileCards(mCancel.committed, Z.hand("bob"))) {
      mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "bob", op: "move", card: c, to: Z.deck(1) }).match;
    }
    mCancel = rig(rsCancel, mCancel, { type: "rigAct", seat: "bob", op: "move", card: "B011", to: Z.hand("bob") }).match; // blue (score cancelled!)
    const resCancel = submit(rsCancel, mCancel, { type: "dogma", seat: "alice", color: "red" });
    expect(resCancel.outcome.status).toBe("committed");
    expect(pileCards(resCancel.match.committed, Z.hand("bob"))).toEqual(["B020"]);
    expect(pileCards(resCancel.match.committed, Z.score("alice"))).toEqual(["B011"]);
  });

  test("U030: index-based choice on safe value-4 cards (zero secret ID leak), color branches including achieveCard, and empty fallback", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 130);

    // Put U030 (Age 3 green, leaf) on alice's board + give alice lots of leaves so bob doesn't share.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U030", to: Z.board("alice", "green") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "yellow") }).match;

    // Case A: no 4 in safe -> safeguards top card of age-4 deck.
    const emptyRes = submit(rs, match, { type: "dogma", seat: "alice", color: "green" });
    expect(emptyRes.outcome.status).toBe("committed");
    expect(pileCards(emptyRes.match.committed, UZ.safe("alice")).length).toBe(1);

    // Case B: two age-4 cards in safe (B037 red at index 0, B040 green at index 1) -> suspends with index options ["0", "1"]!
    let mChoice = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B037", to: UZ.safe("alice") }).match; // red age 4
    mChoice = rig(rs, mChoice, { type: "rigAct", seat: "alice", op: "move", card: "B040", to: UZ.safe("alice") }).match; // green age 4
    const pending = submit(rs, mChoice, { type: "dogma", seat: "alice", color: "green" });
    expect(pending.outcome.status).toBe("pending");
    if (pending.outcome.status !== "pending") throw new Error("expected pending");
    // Options are slot indices "0" and "1" — NEVER raw card IDs "B037" / "B040"!
    expect(pending.outcome.pending.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(JSON.stringify(pending.outcome.pending)).not.toContain("B037");
    expect(JSON.stringify(pending.outcome.pending)).not.toContain("B040");

    // Pick index "0" (B037, red) -> achieved directly via achieveCard regardless of eligibility!
    const redDone = answer(rs, pending.match, "alice", ["0"]);
    expect(redDone.outcome.status).toBe("committed");
    expect(pileCards(redDone.match.committed, Z.achievements("alice", 4))).toContain("B037");

    // Pick index "1" (B040, green) -> tucked onto bottom of alice's green board pile!
    const greenDone = answer(rs, pending.match, "alice", ["1"]);
    expect(greenDone.outcome.status).toBe("committed");
    expect(pileCards(greenDone.match.committed, Z.board("alice", "green"))[0]).toBe("B040");

    // Case C: remaining 3 color branches (purple meld, yellow score, blue draw 5) with single age-4 secret each.
    const mPurple = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B044", to: UZ.safe("alice") }).match;
    const purpleRes = submit(rs, mPurple, { type: "dogma", seat: "alice", color: "green" });
    expect(purpleRes.outcome.status).toBe("committed");
    expect(pileCards(purpleRes.match.committed, Z.board("alice", "purple"))).toContain("B044");

    const mYellow = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B038", to: UZ.safe("alice") }).match;
    const yellowRes = submit(rs, mYellow, { type: "dogma", seat: "alice", color: "green" });
    expect(yellowRes.outcome.status).toBe("committed");
    expect(pileCards(yellowRes.match.committed, Z.score("alice"))).toContain("B038");

    const mBlue = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B042", to: UZ.safe("alice") }).match;
    const handBeforeBlue = pileCards(mBlue.committed, Z.hand("alice")).length;
    const blueRes = submit(rs, mBlue, { type: "dogma", seat: "alice", color: "green" });
    expect(blueRes.outcome.status).toBe("committed");
    expect(pileCards(blueRes.match.committed, Z.hand("alice")).length).toBe(handBeforeBlue + 1);
  });

  test("U071: melds from score, safeguards lowest achievement, and calls superExecute on own turn vs selfExecute when sharing", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 140);

    // Put U071 (Age 7 green) on alice's board, and put B003 (Oars: age 1 red, has demand + non-demand) in alice's score.
    // Give alice plenty of bulbs + castles so bob does not share U071 and bob is demanded when B003 super-executes.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U071", to: Z.board("alice", "green") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B025", to: Z.board("alice", "purple") }).match;
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "B003", to: Z.score("alice") }).match;
    // Give bob a single crown card (B007) in hand so Oars' demand fires measurably when super-executed!
    for (const c of pileCards(match.committed, Z.hand("bob"))) {
      match = rig(rs, match, { type: "rigAct", seat: "bob", op: "move", card: c, to: Z.deck(1) }).match;
    }
    match = rig(rs, match, { type: "rigAct", seat: "bob", op: "move", card: "B007", to: Z.hand("bob") }).match;

    const pool1Before = pileCards(match.committed, Z.pool(1))[0]!;
    const res = submit(rs, match, { type: "dogma", seat: "alice", color: "green" });
    expect(res.outcome.status).toBe("committed");
    // B003 was melded from alice's score pile onto alice's red board pile.
    expect(pileCards(res.match.committed, Z.board("alice", "red"))).toContain("B003");
    // Lowest standard achievement (age 1) was safeguarded into alice's safe.
    expect(pileCards(res.match.committed, UZ.safe("alice"))).toContain(pool1Before);
    expect(pileCards(res.match.committed, Z.pool(1))).toEqual([]);
    // Because it was alice's turn, B003 was super-executed -> Oars' demand transferred bob's crown card (B007) to alice's score!
    expect(pileCards(res.match.committed, Z.score("alice"))).toContain("B007");

    // Sharing branch (isMyTurn === false): bob has >= bulbs on board so bob shares U071 -> bob self-executes (NOT super-executes!) B003,
    // so B003's demand does NOT take alice's crown card (B007), while B003's non-demand draws a 1 for bob!
    let mShare = reachPlaying(rs, 141);
    mShare = rig(rs, mShare, { type: "rigAct", seat: "alice", op: "move", card: "U071", to: Z.board("alice", "green") }).match;
    mShare = rig(rs, mShare, { type: "rigAct", seat: "bob", op: "move", card: "B025", to: Z.board("bob", "purple") }).match; // 3 bulbs -> bob shares U071!
    mShare = rig(rs, mShare, { type: "rigAct", seat: "bob", op: "move", card: "B042", to: Z.board("bob", "blue") }).match; // +3 bulbs -> strictly >= alice!
    mShare = rig(rs, mShare, { type: "rigAct", seat: "bob", op: "move", card: "B003", to: Z.score("bob") }).match;
    for (const c of pileCards(mShare.committed, Z.hand("alice"))) {
      mShare = rig(rs, mShare, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.deck(1) }).match;
    }
    mShare = rig(rs, mShare, { type: "rigAct", seat: "alice", op: "move", card: "B007", to: Z.hand("alice") }).match; // crown
    const bobHandBefore = pileCards(mShare.committed, Z.hand("bob")).length;
    const shareRes = submit(rs, mShare, { type: "dogma", seat: "alice", color: "green" });
    expect(shareRes.outcome.status).toBe("committed");
    expect(pileCards(shareRes.match.committed, Z.board("bob", "red"))).toContain("B003");
    // B003 was self-executed by bob (not super-executed): alice kept B007 in hand, bob drew a 1 from B003's non-demand!
    expect(pileCards(shareRes.match.committed, Z.hand("alice"))).toContain("B007");
    expect(pileCards(shareRes.match.committed, Z.hand("bob")).length).toBe(bobHandBefore + 1);
  });

  test("U113: deterministic flipCoin demand elimination and non-demand secret-return loop", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let match = reachPlaying(rs, 150);

    // Put U113 (Age 11 blue, clock) on alice's board; alice has more clocks than bob -> bob is demanded on ordinal 0.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U113", to: Z.board("alice", "blue") }).match;
    // Put an unseen secret (U005) in alice's safe.
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "move", card: "U005", to: UZ.safe("alice") }).match;

    // Coin flips: [true (bob survives demand), false (alice loses round 1 -> returns U005), true (alice wins round 2 -> stops)].
    match = rig(rs, match, { type: "rigAct", seat: "alice", op: "setCoins", flips: [true, false, true] }).match;
    const res = submit(rs, match, { type: "dogma", seat: "alice", color: "blue" });
    expect(res.outcome.status).toBe("committed");
    expect(res.match.committed.status.finished).toBe(false);
    expect(pileCards(res.match.committed, UZ.safe("alice"))).toEqual([]);
    // U005 returned to bottom of unseenDeck:1 (not base deck:1!).
    expect(pileCards(res.match.committed, UZ.deck(1))[0]).toBe("U005");

    // Coin flip loss on demand eliminates bob -> game ends immediately with alice winning!
    let mElim = reachPlaying(rs, 151);
    mElim = rig(rs, mElim, { type: "rigAct", seat: "alice", op: "move", card: "U113", to: Z.board("alice", "blue") }).match;
    mElim = rig(rs, mElim, { type: "rigAct", seat: "alice", op: "setCoins", flips: [false] }).match;
    const elimRes = submit(rs, mElim, { type: "dogma", seat: "alice", color: "blue" });
    expect(elimRes.outcome.status).toBe("committed");
    expect(elimRes.match.committed.status.finished).toBe(true);
    expect(elimRes.match.committed.status.winners).toEqual(["alice"]);

    // Coin flip loss on non-demand with empty safe eliminates alice -> bob wins!
    let mSelfElim = reachPlaying(rs, 152);
    mSelfElim = rig(rs, mSelfElim, { type: "rigAct", seat: "alice", op: "move", card: "U113", to: Z.board("alice", "blue") }).match;
    mSelfElim = rig(rs, mSelfElim, { type: "rigAct", seat: "alice", op: "setCoins", flips: [true, false] }).match;
    const selfElimRes = submit(rs, mSelfElim, { type: "dogma", seat: "alice", color: "blue" });
    expect(selfElimRes.outcome.status).toBe("committed");
    expect(selfElimRes.match.committed.status.finished).toBe(true);
    expect(selfElimRes.match.committed.status.winners).toEqual(["bob"]);
  });
});

describe("Phase B0b — safe secrecy / leak invariants & server restart/replay", () => {
  test("safe visibility: ownerCanSee=false hides cards from owner/opponent/spectator with backInfo; ownerCanSee=true shows owner only", () => {
    // 1. ownerCanSee: false (default)
    const rsHidden = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let mHidden = reachPlaying(rsHidden, 160);
    const sgRes = submit(rsHidden, mHidden, {
      type: "rigAct",
      seat: "alice",
      op: "drawAndSafeguard",
      age: 4,
      set: "unseen",
    });
    expect(sgRes.outcome.status).toBe("committed");
    if (sgRes.outcome.status !== "committed") throw new Error("expected committed");
    mHidden = sgRes.match;
    const secret = pileCards(mHidden.committed, UZ.safe("alice"))[0]!;

    for (const viewer of ["alice", "bob", null] as const) {
      const view = matchView(rsHidden, mHidden, viewer);
      const safePile = findPile(view, UZ.safe("alice"));
      expect(safePile.cards).toBeUndefined();
      expect(safePile.count).toBe(1);
      expect(safePile.backs).toEqual([{ age: 4, set: "unseen" }]);
      // With ownerCanSee: false, NO viewer (not even alice!) sees the secret card ID in view or redacted move events!
      expect(JSON.stringify(view)).not.toContain(secret);
      const moveEvents = sgRes.outcome.events
        .map((e) => redactEvent(e, viewer))
        .filter((e) => e !== null);
      expect(JSON.stringify(moveEvents)).not.toContain(secret);
    }

    // 2. ownerCanSee: true
    const rsOwner = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: {
        config: {
          base: { setup: { firstPlayerRule: "host_first" } },
          unseen: { safe: { ownerCanSee: true } },
        },
      },
    });
    let mOwner = reachPlaying(rsOwner, 161);
    const sgOwner = submit(rsOwner, mOwner, {
      type: "rigAct",
      seat: "alice",
      op: "drawAndSafeguard",
      age: 4,
      set: "unseen",
    });
    expect(sgOwner.outcome.status).toBe("committed");
    if (sgOwner.outcome.status !== "committed") throw new Error("expected committed");
    mOwner = sgOwner.match;
    const ownerSecret = pileCards(mOwner.committed, UZ.safe("alice"))[0]!;

    // Owner sees face; opponent and spectator still see cards: undefined + backInfo only (in both view and move events)!
    const aliceView = matchView(rsOwner, mOwner, "alice");
    expect(findPile(aliceView, UZ.safe("alice")).cards).toEqual([ownerSecret]);
    for (const viewer of ["bob", null] as const) {
      const v = matchView(rsOwner, mOwner, viewer);
      const sp = findPile(v, UZ.safe("alice"));
      expect(sp.cards).toBeUndefined();
      expect(sp.backs).toEqual([{ age: 4, set: "unseen" }]);
      expect(JSON.stringify(v)).not.toContain(ownerSecret);
      const redacted = sgOwner.outcome.events.map((e) => redactEvent(e, viewer)).filter((e) => e !== null);
      expect(JSON.stringify(redacted)).not.toContain(ownerSecret);
    }
  });

  test("server restart mid-resolution and finished replay verification with [basePlugin(), unseenPlugin()]", async () => {
    const dbPath = join("/tmp", `innovation-unseen-b0b-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const registry = new PluginRegistry({ plugins: [basePlugin(), unseenPlugin(), rigPlugin()] });
    const req = async <T>(
      app: { fetch: (r: Request) => Response | Promise<Response> },
      method: string,
      path: string,
      opts: { token?: string; body?: unknown } = {},
    ): Promise<{ status: number; body: T }> => {
      const headers: Record<string, string> = {};
      if (opts.token) headers.authorization = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers["content-type"] = "application/json";
      const res = await app.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers,
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        }),
      );
      return { status: res.status, body: (await res.json()) as T };
    };

    const srv1 = createServer({ store: new SqliteMatchStore(dbPath), registry });
    let srv2: ReturnType<typeof createServer> | null = null;
    try {
    const created = await req<{ matchId: string; joinCodes: Record<string, string> }>(srv1.app, "POST", "/matches", {
      body: {
        seats: ["alice", "bob"],
        plugins: ["base", "unseen", "rig"],
        config: {
          config: {
            base: {
              setup: { firstPlayerRule: "host_first" },
              turn: { firstTurnActionRule: "two_actions" },
            },
          },
        },
      },
    });
    expect(created.status).toBe(201);
    const matchId = created.body.matchId;

    const aliceJoin = await req<{ token: string }>(srv1.app, "POST", `/matches/${matchId}/join`, {
      body: { joinCode: created.body.joinCodes.alice },
    });
    const bobJoin = await req<{ token: string }>(srv1.app, "POST", `/matches/${matchId}/join`, {
      body: { joinCode: created.body.joinCodes.bob },
    });
    const aTok = aliceJoin.body.token;
    const bTok = bobJoin.body.token;

    // Initial melds for alice & bob.
    let seq = 0;
    for (const [seat, token] of [
      ["alice", aTok],
      ["bob", bTok],
    ] as const) {
      const snap = await req<{ version: number; legalActions: Array<{ type: string; card?: string }> }>(
        srv1.app,
        "GET",
        `/matches/${matchId}`,
        { token },
      );
      const meld = snap.body.legalActions.find((a) => a.type === "initial_meld")!;
      const res = await req(srv1.app, "POST", `/matches/${matchId}/commands`, {
        token,
        body: { commandId: `c-${++seq}`, expectedVersion: snap.body.version, action: { type: "initial_meld", card: meld.card } },
      });
      expect(res.status).toBe(200);
    }

    // Rig U030 on alice's board + two value-4 cards (B037 red, B040 green) in alice's safe, then suspend on U030 choice!
    const sendRig = async (app: typeof srv1.app, action: Record<string, unknown>) => {
      const snap = await req<{ version: number }>(app, "GET", `/matches/${matchId}`, { token: aTok });
      const res = await req(app, "POST", `/matches/${matchId}/commands`, {
        token: aTok,
        body: { commandId: `c-${++seq}`, expectedVersion: snap.body.version, action },
      });
      expect(res.status).toBe(200);
    };
    await sendRig(srv1.app, { type: "rigAct", op: "move", card: "U030", to: Z.board("alice", "green") });
    await sendRig(srv1.app, { type: "rigAct", op: "move", card: "B014", to: Z.board("alice", "yellow") });
    await sendRig(srv1.app, { type: "rigAct", op: "move", card: "B037", to: UZ.safe("alice") });
    await sendRig(srv1.app, { type: "rigAct", op: "move", card: "B040", to: UZ.safe("alice") });

    const preDogma = await req<{ version: number }>(srv1.app, "GET", `/matches/${matchId}`, { token: aTok });
    const pendingRes = await req<{ resolution: { resolutionId: string; choiceIndex: number } | null }>(
      srv1.app,
      "POST",
      `/matches/${matchId}/commands`,
      {
        token: aTok,
        body: { commandId: `c-${++seq}`, expectedVersion: preDogma.body.version, action: { type: "dogma", color: "green" } },
      },
    );
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.body.resolution).not.toBeNull();
    const { resolutionId, choiceIndex } = pendingRes.body.resolution!;

    // Simulate hard server restart while U030 choice is open!
    srv1.close();
    srv2 = createServer({ store: new SqliteMatchStore(dbPath), registry });
    await srv2.service.rehydrateOpenMatches();

    // Answer suspended U030 choice after restart -> commits cleanly!
    const ansRes = await req<{ resolution: null }>(srv2.app, "POST", `/matches/${matchId}/commands`, {
      token: aTok,
      body: { commandId: `c-${++seq}`, resolutionId, choiceIndex, selected: ["0"] },
    });
    expect(ansRes.status).toBe(200);
    expect(ansRes.body.resolution).toBeNull();

    // Finish the game via U113 coin-flip elimination, then fetch and verify replay bundle!
    await sendRig(srv2.app, { type: "rigAct", op: "move", card: "U113", to: Z.board("alice", "blue") });
    await sendRig(srv2.app, { type: "rigAct", op: "setCoins", flips: [false] });
    const preFinish = await req<{ version: number }>(srv2.app, "GET", `/matches/${matchId}`, { token: aTok });
    const finishRes = await req<{ view: { status: { finished: boolean; winners: string[] } } }>(
      srv2.app,
      "POST",
      `/matches/${matchId}/commands`,
      {
        token: aTok,
        body: { commandId: `c-${++seq}`, expectedVersion: preFinish.body.version, action: { type: "dogma", color: "blue" } },
      },
    );
    expect(finishRes.status).toBe(200);
    expect(finishRes.body.view.status.finished).toBe(true);
    expect(finishRes.body.view.status.winners).toEqual(["alice"]);

    const replayRes = await req<ReplayBundle>(srv2.app, "GET", `/matches/${matchId}/replay`, {
      token: aTok,
    });
    expect(replayRes.status).toBe(200);
    const verified = verifyReplayBundle(registry, replayRes.body);
    expect(verified.status.finished).toBe(true);
    expect(verified.status.winners).toEqual(["alice"]);

    // Drift detection: mutating unseen's codeHash fails closed with RULESET_MISMATCH!
    const driftedRegistry = new PluginRegistry({
      plugins: [basePlugin(), { ...unseenPlugin(), codeHash: "0".repeat(64) }, rigPlugin()],
    });
    expect(() => verifyReplayBundle(driftedRegistry, replayRes.body)).toThrow("RULESET_MISMATCH");
    } finally {
      srv1.close();
      srv2?.close();
      const { rmSync } = await import("node:fs");
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }
  });
});

describe("Phase B1a — Unseen setup.deal, draw.selectDeck, and 5 special achievements", () => {
  test("setup.deal deals configurable Age 1 Unseen cards + Base remainder, and draw.selectDeck honors explicit set before deckOrder", () => {
    // Default: dealUnseenAge1 = 1, deckOrder = "unseen_first".
    const rsDefault = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    const { match: mInit } = startMatch(rsDefault, { matchId: "b1a-deal", seats: SEATS, seed: 201 });
    for (const seat of SEATS) {
      const hand = pileCards(mInit.committed, Z.hand(seat));
      expect(hand.length).toBe(2);
      expect(hand.filter((id) => id.startsWith("U")).length).toBe(1);
      expect(hand.filter((id) => id.startsWith("B")).length).toBe(1);
    }

    // draw without set -> unseen_first draws Unseen card; explicit set: "base" overrides deckOrder!
    let m = reachPlaying(rsDefault, 202);
    const hand0 = pileCards(m.committed, Z.hand("alice"));
    m = rig(rsDefault, m, { type: "rigAct", seat: "alice", op: "draw", age: 3 }).match;
    const drawnDefault = pileCards(m.committed, Z.hand("alice")).find((id) => !hand0.includes(id))!;
    expect(drawnDefault.startsWith("U")).toBe(true);

    const hand1 = pileCards(m.committed, Z.hand("alice"));
    m = rig(rsDefault, m, { type: "rigAct", seat: "alice", op: "draw", age: 3, set: "base" }).match;
    const drawnBase = pileCards(m.committed, Z.hand("alice")).find((id) => !hand1.includes(id))!;
    expect(drawnBase.startsWith("B")).toBe(true);

    // Config override: dealUnseenAge1 = 0, deckOrder = "base_first" -> draws Base by default, Unseen on explicit set: "unseen".
    const rsBaseFirst = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: {
        config: {
          base: { setup: { firstPlayerRule: "host_first" } },
          unseen: { setup: { dealUnseenAge1: 0 }, draw: { deckOrder: "base_first" } },
        },
      },
    });
    const { match: mInit2 } = startMatch(rsBaseFirst, { matchId: "b1a-deal-0", seats: SEATS, seed: 203 });
    for (const seat of SEATS) {
      const hand = pileCards(mInit2.committed, Z.hand(seat));
      expect(hand.every((id) => id.startsWith("B"))).toBe(true);
    }
    let m2 = reachPlaying(rsBaseFirst, 204);
    const h2a = pileCards(m2.committed, Z.hand("alice"));
    m2 = rig(rsBaseFirst, m2, { type: "rigAct", seat: "alice", op: "draw", age: 4 }).match;
    expect(pileCards(m2.committed, Z.hand("alice")).find((id) => !h2a.includes(id))!.startsWith("B")).toBe(true);
    const h2b = pileCards(m2.committed, Z.hand("alice"));
    m2 = rig(rsBaseFirst, m2, { type: "rigAct", seat: "alice", op: "draw", age: 4, set: "unseen" }).match;
    expect(pileCards(m2.committed, Z.hand("alice")).find((id) => !h2b.includes(id))!.startsWith("U")).toBe(true);
  });

  test("registers all 5 Unseen specials (respecting base specialEnabled=false) and awards Confidence, Zen, Folklore, Mystery", () => {
    const rsOff = loadRuleset([basePlugin(), unseenPlugin()], {
      match: { config: { base: { achievements: { specialEnabled: false } } } },
    });
    const { match: mOff } = startMatch(rsOff, { matchId: "b1a-spec-off", seats: SEATS, seed: 210 });
    expect(mOff.committed.store.specialPool).toEqual([]);

    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 211);
    const pool = m.committed.store.specialPool as string[];
    for (const id of ["unseen-confidence", "unseen-zen", "unseen-anonymity", "unseen-folklore", "unseen-mystery"]) {
      expect(pool).toContain(id);
    }

    // Clear alice's initial meld so board is controlled.
    for (const color of ["red", "yellow", "green", "blue", "purple"]) {
      for (const c of pileCards(m.committed, Z.board("alice", color))) {
        m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.junk(1) }).match;
      }
    }

    // Confidence: top >= 5 + >= 4 secrets in safe.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B046", to: Z.board("alice", "red") }).match; // Age 5
    for (let i = 0; i < 4; i++) {
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "drawAndSafeguard", age: 1, set: "unseen" }).match;
    }
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    expect((m.committed.store.specials as Record<string, string[]>).alice).toContain("unseen-confidence");

    // Zen: top >= 6 and all top card values even (replace red Age 5 with Age 6 B056).
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B056", to: Z.board("alice", "red") }).match; // Age 6
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    expect((m.committed.store.specials as Record<string, string[]>).alice).toContain("unseen-zen");

    // Folklore (>=8, 0 factories) + Mystery (>=9, <5 colors) + Anonymity (>=7, never claimed standard): U113 on empty board satisfies all three.
    for (const color of ["red", "yellow", "green", "blue", "purple"]) {
      for (const c of pileCards(m.committed, Z.board("alice", color))) {
        m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: c, to: Z.junk(1) }).match;
      }
    }
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U113", to: Z.board("alice", "blue") }).match;
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    const aliceSpecials = (m.committed.store.specials as Record<string, string[]>).alice!;
    expect(aliceSpecials).toContain("unseen-folklore");
    expect(aliceSpecials).toContain("unseen-mystery");
    expect(aliceSpecials).toContain("unseen-anonymity");
  });

  test("unseen-anonymity is blocked by achieve, achieveCard, and chainAchieve, but NOT by failed/cancelled achieve ops", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // Case 1: failed achieve (empty pool for age 11) does NOT set everClaimedStandard.
    let mFail = reachPlaying(rs, 220);
    mFail = rig(rs, mFail, { type: "rigAct", seat: "alice", op: "achieve", age: 11 }).match;
    expect((mFail.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(false);
    // Failed achieveCard (card not in hand) also does NOT set everClaimedStandard.
    mFail = rig(rs, mFail, { type: "rigAct", seat: "alice", op: "achieveCard", card: "B099", from: "hand" }).match;
    expect((mFail.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(false);

    // Case 2: real achieve sets everClaimedStandard and blocks unseen-anonymity.
    let m1 = reachPlaying(rs, 221);
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "achieve", age: 1 }).match;
    expect((m1.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(true);
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "move", card: "U071", to: Z.board("alice", "green") }).match;
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    expect((m1.committed.store.specials as Record<string, string[]>).alice).not.toContain("unseen-anonymity");

    // Case 3: real achieveCard sets everClaimedStandard and blocks unseen-anonymity.
    let m2 = reachPlaying(rs, 222);
    const hCard = pileCards(m2.committed, Z.hand("alice"))[0]!;
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "achieveCard", card: hCard, from: "hand" }).match;
    expect((m2.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(true);
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "U071", to: Z.board("alice", "green") }).match;
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    expect((m2.committed.store.specials as Record<string, string[]>).alice).not.toContain("unseen-anonymity");

    // Case 4: real chainAchieve sets everClaimedStandard and blocks unseen-anonymity.
    let m3 = reachPlaying(rs, 223);
    m3 = rig(rs, m3, { type: "rigAct", seat: "alice", op: "chainAchieve", age: 11 }).match;
    expect((m3.committed.store.everClaimedStandard as Record<string, boolean>).alice).toBe(true);
    m3 = rig(rs, m3, { type: "rigAct", seat: "alice", op: "move", card: "U071", to: Z.board("alice", "green") }).match;
    m3 = rig(rs, m3, { type: "rigAct", seat: "alice", op: "checkSpecials" }).match;
    expect((m3.committed.store.specials as Record<string, string[]>).alice).not.toContain("unseen-anonymity");
  });
});
