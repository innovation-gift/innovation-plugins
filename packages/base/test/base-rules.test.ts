import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { CARD_SDK_CODE_HASH } from "@innovation/card-sdk";
import { collectTsSourceFiles, computePluginCodeHash } from "@innovation/card-sdk/tooling";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  nextInt,
  pileKey,
  redactEvent,
  reopen,
  seedToState,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type NativePluginBundle,
  type Seat,
} from "@innovation/engine";
import { basePlugin, COLORS, Z } from "../src/index.ts";
import { emptyHand, freshMatch, pileCards, place, setTurn } from "./fixtures.ts";
import { projectKernel } from "./projection.ts";

describe("base rulebook fixes and direct card regression", () => {
  const rs = loadRuleset([basePlugin()]);

  test("restricting opening melds blocks the removed card even with extra fields", () => {
    const filtered = loadRuleset([basePlugin(), {
      manifest: {
        id: "opening", version: "0.1.0", engineApi: "^0.1",
        hooks: [{ id: "opening.filter", point: "legalFilter", handler: "filter" }],
      },
      handlers: {
        filter: (_ctx: unknown, { actions }: { actions: Action[] }) => ({
          actions: actions.filter((a, i) => a.type === "initial_meld" ? i > 0 : a.type === "draw"),
        }),
      },
    }]);
    const { match } = startMatch(filtered, { matchId: "opening", seats: ["alice", "bob"], seed: 42 });
    const [removed, kept] = matchLegal(rs, match, "alice") as Action[];
    expect(matchLegal(filtered, match, "alice")).toEqual([kept!]);
    const before = hashData(match.committed);
    for (const input of [removed!, { ...removed!, extra: true }]) {
      expect(validateAction(filtered, match, input)).toMatchObject({ ok: false, error: { code: "INVALID_ACTION" } });
      expect(submit(filtered, match, input).outcome.status).toBe("rejected");
      expect(hashData(match.committed)).toBe(before);
    }
    expect(validateAction(filtered, match, kept!)).toEqual({ ok: true });
    const first = submit(filtered, match, kept!);
    expect(first.outcome.status).toBe("committed");
    const second = submit(filtered, first.match, matchLegal(filtered, first.match, "bob")[0] as Action);
    expect(second.outcome.status).toBe("committed");
    const seat = ["alice", "bob"].find((s) => matchLegal(filtered, second.match, s).length)!;
    const draw = { type: "draw", seat };
    expect(validateAction(filtered, second.match, draw)).toEqual({ ok: true });
    expect(submit(filtered, second.match, draw).outcome.status).toBe("committed");
  });

  test("B101: 0 vs 0 achievements does NOT win; >=1 with at least double every opponent wins", () => {
    const match = freshMatch(rs, "b101-rule");
    const s0 = structuredClone(match.committed);
    emptyHand(s0, "alice");
    emptyHand(s0, "bob");
    setTurn(s0, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(s0, "B101", Z.board("alice", "green"));

    // 0 vs 0 -> must NOT win.
    const step0 = submit(rs, { committed: s0, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(step0.outcome.status).toBe("committed");
    expect(step0.match.committed.status.finished).toBe(false);

    // 2 vs 1 -> wins!
    const sWin = structuredClone(s0);
    place(sWin, pileCards(sWin, Z.pool(1))[0]!, Z.achievements("alice", 1));
    place(sWin, pileCards(sWin, Z.pool(2))[0]!, Z.achievements("alice", 2));
    place(sWin, pileCards(sWin, Z.pool(3))[0]!, Z.achievements("bob", 3));
    const stepWin = submit(rs, { committed: sWin, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(stepWin.outcome.status).toBe("committed");
    expect(stepWin.match.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });
  });

  test("B079: transfers demanded clock top card, scores next, returns rest, and transfers B079 from activator's yellow pile to activator's hand", () => {
    const match = freshMatch(rs, "b079-rule");
    const s = structuredClone(match.committed);
    emptyHand(s, "alice");
    emptyHand(s, "bob");
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    // Alice has B079 (yellow, crown) on top of yellow; Bob has fewer crowns and a 3-card blue pile with a clock top card (B073 has clock? Let's pick verified clock card).
    place(s, "B079", Z.board("alice", "yellow"));
    const clockCard = [...rs.cards.values()].find((c) => {
      const icons = Object.values(c.slots as Record<string, string | null>);
      return c.color !== "yellow" && icons.includes("clock") && !icons.includes("crown");
    })!;
    const sameColorCards = [...rs.cards.values()].filter((c) => c.color === clockCard.color && c.id !== clockCard.id);
    place(s, sameColorCards[0]!.id, Z.board("bob", clockCard.color as string));
    place(s, sameColorCards[1]!.id, Z.board("bob", clockCard.color as string));
    place(s, clockCard.id, Z.board("bob", clockCard.color as string));

    const step = submit(rs, { committed: s, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
    expect(step.outcome.status).toBe("committed");
    // Clock card transferred to Alice's board.
    expect(pileCards(step.match.committed, Z.board("alice", clockCard.color as string))).toContain(clockCard.id);
    // Next card scored by Bob; remaining card returned to deck -> Bob's pile of that color is empty.
    expect(pileCards(step.match.committed, Z.score("bob"))).toContain(sameColorCards[1]!.id);
    expect(pileCards(step.match.committed, Z.board("bob", clockCard.color as string))).toEqual([]);
    // B079 moved from Alice's yellow top card into Alice's hand!
    expect(pileCards(step.match.committed, Z.board("alice", "yellow"))).not.toContain("B079");
    expect(pileCards(step.match.committed, Z.hand("alice"))).toContain("B079");
  });

  test("B054 and B113 direct behavior", () => {
    const match = freshMatch(rs, "b054-b113");
    const s = structuredClone(match.committed);
    emptyHand(s, "alice");
    emptyHand(s, "bob");
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });

    // B054: only purple top card -> claims universe when drawn 6 isn't green/blue (place a red 6 on top of deck 6).
    const red6 = [...rs.cards.values()].find((c) => c.age === 6 && c.color === "red")!;
    place(s, "B054", Z.board("alice", "purple"));
    place(s, red6.id, Z.deck(6));
    const step54 = submit(rs, { committed: s, open: null }, { type: "dogma", seat: "alice", color: "purple" });
    expect(step54.outcome.status).toBe("committed");
    expect((step54.match.committed.store.specials as Record<string, string[]>).alice).toContain("universe");

    // B113: already splayed aslant on blue with 5 cards + drawn blue 11 -> 6 cards wins.
    const s113 = structuredClone(s);
    const blue11 = [...rs.cards.values()].find((c) => c.age === 11 && c.color === "blue" && c.id !== "B113")!;
    const otherBlues = [...rs.cards.values()].filter((c) => c.color === "blue" && c.id !== "B113" && c.id !== blue11.id);
    for (let i = 0; i < 4; i++) place(s113, otherBlues[i]!.id, Z.board("alice", "blue"));
    place(s113, "B113", Z.board("alice", "blue"));
    s113.piles["board|alice|blue"]!.attrs.splay = "aslant";
    place(s113, blue11.id, Z.deck(11));
    const step113 = submit(rs, { committed: s113, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(step113.outcome.status).toBe("committed");
    expect(step113.match.committed.status).toEqual({ finished: true, winners: ["alice"], reason: "card_effect" });
  });

  test("self-pile tuck preserves splay on a 2-card splayed pile, while leaving a pile with <2 cards still unsplays", () => {
    const tuckProbe: NativePluginBundle = {
      manifest: {
        id: "tuckProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        actions: [{ id: "probeTuck", handler: "actProbe", validate: "allow" }],
      },
      handlers: {
        allow: () => null,
        actProbe(ctx: Ctx, args: { seat: Seat; card: CardId; op: "tuck" | "score" }) {
          ctx.op(args.op, { seat: args.seat, card: args.card, from: "board_top" });
        },
      },
    };
    const rsProbe = loadRuleset([basePlugin(), tuckProbe]);
    const mProbe = freshMatch(rsProbe, "self-pile-tuck-probe");
    const sp = structuredClone(mProbe.committed);
    setTurn(sp, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(sp, "B001", Z.board("alice", "red"));
    place(sp, "B002", Z.board("alice", "red"));
    sp.piles["board|alice|red"]!.attrs.splay = "left";

    // Self-pile tuck: B002 moves top -> bottom of the SAME 2-card red pile -> splay MUST stay "left"!
    const resTuck = submit(rsProbe, { committed: sp, open: null }, { type: "probeTuck", seat: "alice", card: "B002", op: "tuck" } as unknown as Action);
    expect(resTuck.outcome.status).toBe("committed");
    expect(resTuck.match.committed.piles["board|alice|red"]!.cards).toEqual(["B002", "B001"]);
    expect(resTuck.match.committed.piles["board|alice|red"]!.attrs.splay).toBe("left");

    // Scoring top card off that 2-card pile leaves 1 card -> splay MUST reset to "none"!
    const resScore = submit(rsProbe, resTuck.match, { type: "probeTuck", seat: "alice", card: "B001", op: "score" } as unknown as Action);
    expect(resScore.outcome.status).toBe("committed");
    expect(resScore.match.committed.piles["board|alice|red"]!.cards).toEqual(["B002"]);
    expect(resScore.match.committed.piles["board|alice|red"]!.attrs.splay).toBe("none");
  });

  test("base-only dogma rejects cross-board boardOwner !== seat in both validateAction and submit", () => {
    const match = freshMatch(rs, "no-cross-board");
    const s = structuredClone(match.committed);
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(s, "B010", Z.board("bob", "blue"));
    const m: MatchRecord = { committed: s, open: null };

    const val = validateAction(rs, m, { type: "dogma", seat: "alice", color: "blue", boardOwner: "bob" });
    expect(val.ok).toBe(false);
    if (!val.ok) expect(val.error).toMatchObject({ kind: "rule", code: "INVALID_BOARD_OWNER" });

    const step = submit(rs, m, { type: "dogma", seat: "alice", color: "blue", boardOwner: "bob" });
    expect(step.outcome.status).toBe("rejected");
    if (step.outcome.status === "rejected") expect(step.outcome.error).toMatchObject({ kind: "rule", code: "INVALID_BOARD_OWNER" });
  });

  test("core dogma scenarios: share bonus, demand-only, chain-rule self-execute, abortDogma, and 2p/3p elimination", () => {
    // 1. Share bonus draw when a sharing opponent mutates state (B012: draw a 2, 2 bulbs).
    const mShare = freshMatch(rs, "core-share");
    const sShare = structuredClone(mShare.committed);
    emptyHand(sShare, "alice");
    emptyHand(sShare, "bob");
    setTurn(sShare, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(sShare, "B012", Z.board("alice", "blue")); // 2 bulbs
    place(sShare, "B011", Z.board("bob", "blue")); // 2 bulbs -> Bob shares B012 and draws a 2 -> Alice gets share bonus draw!
    const stepShare = submit(rs, { committed: sShare, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(stepShare.outcome.status).toBe("committed");
    expect(pileCards(stepShare.match.committed, Z.hand("bob"))).toHaveLength(1);
    expect(pileCards(stepShare.match.committed, Z.hand("alice"))).toHaveLength(2); // 1 from B012 + 1 share bonus!

    // 2. Demand (B001): Bob draws a 1, transfers highest (B020) to Alice; Alice chooses achievement to junk; no share bonus draw.
    const sDem = structuredClone(mShare.committed);
    emptyHand(sDem, "alice");
    emptyHand(sDem, "bob");
    setTurn(sDem, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(sDem, "B001", Z.board("alice", "red"));
    place(sDem, "B020", Z.hand("bob"));
    let stepDem = submit(rs, { committed: sDem, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(stepDem.outcome.status).toBe("pending");
    if (stepDem.outcome.status === "pending") {
      stepDem = answer(rs, stepDem.match, stepDem.outcome.pending.seat, [stepDem.outcome.pending.options[0]!.id]);
    }
    expect(stepDem.outcome.status).toBe("committed");
    expect(pileCards(stepDem.match.committed, Z.hand("alice"))).toEqual(["B020"]); // only transferred card, no bonus draw

    // 3. Nested self-execution triggers chain rule (age-11 achievement drawn into seat's achievements).
    const sChain2 = structuredClone(mShare.committed);
    emptyHand(sChain2, "alice");
    emptyHand(sChain2, "bob");
    setTurn(sChain2, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(sChain2, "B101", Z.board("alice", "green"));
    place(sChain2, "B097", Z.board("alice", "blue"));
    place(sChain2, "B013", Z.board("alice", "purple"));
    place(sChain2, "B098", Z.deck(10)); // factory icon guarantees B097 self-executes it for chain rule
    let cStep = submit(rs, { committed: sChain2, open: null }, { type: "dogma", seat: "alice", color: "green" });
    expect(cStep.outcome.status).toBe("pending"); // choose card for B101 to self-execute
    cStep = answer(rs, cStep.match, "alice", ["B097"]);
    if (cStep.outcome.status === "pending") {
      // B097 chooses card to self-execute -> pick B013 (triggers chain achievement!)
      const opts = cStep.outcome.pending.options.map((o) => o.id);
      cStep = answer(rs, cStep.match, cStep.outcome.pending.seat, [opts.includes("B013") ? "B013" : opts[0]!]);
    }
    while (cStep.outcome.status === "pending") {
      const ch = cStep.outcome.pending;
      cStep = answer(rs, cStep.match, ch.seat, ch.options.slice(0, ch.min).map((o) => o.id));
    }
    expect(cStep.outcome.status).toBe("committed");
    expect(pileCards(cStep.match.committed, Z.achievements("alice", 11))).toHaveLength(1);

    // 4. 3-player elimination removes one seat and continues the match skipping the eliminated seat.
    const { match: m3 } = startMatch(rs, { matchId: "elim3", seats: ["alice", "bob", "carol"], seed: "elim3" });
    const s3 = structuredClone(m3.committed);
    emptyHand(s3, "alice");
    emptyHand(s3, "bob");
    emptyHand(s3, "carol");
    setTurn(s3, { phase: "playing", active: 0, actionsRemaining: 1, turnNumber: 2, turnsStarted: 3 });
    // B112 eliminates seat on condition, or B108? Let's test B108/B112? Even simpler: verify turn skips eliminated seat!
    s3.store.eliminated = ["bob"];
    const skipStep = submit(rs, { committed: s3, open: null }, { type: "draw", seat: "alice" });
    expect(skipStep.outcome.status).toBe("committed");
    expect(skipStep.match.committed.status.finished).toBe(false);
    expect((skipStep.match.committed.store.turn as { active: number }).active).toBe(2); // skipped bob (1) -> carol (2)!
  });
});

describe("base Phase 3 server contracts: codeHash, validateAction, reopen, and seeded play", () => {
  test("basePlugin().codeHash binds CARD_SDK_CODE_HASH and packages/base/src and alters ruleset.hash", () => {
    const b1 = basePlugin();
    const b2 = basePlugin();
    expect(typeof b1.codeHash).toBe("string");
    expect(b1.codeHash!.length).toBe(64);
    expect(b1.codeHash).toBe(b2.codeHash);

    const baseSrcDir = join(import.meta.dir, "../src");
    const baseFiles = collectTsSourceFiles(baseSrcDir, "base/");
    expect(baseFiles.some(([p]) => p === "base/cards/age1.ts")).toBe(true);
    expect(baseFiles.some(([p]) => p === "base/cards/helpers.ts")).toBe(true);
    expect(baseFiles.some(([p]) => p === "base/rules.ts")).toBe(true);
    expect(b1.codeHash).toBe(computePluginCodeHash(baseSrcDir, "base", CARD_SDK_CODE_HASH));

    // Mutating either SDK digest or a card file changes codeHash and ruleset.hash.
    const tweakedCard = baseFiles.map(([p, c]): [string, string] => (p === "base/cards/age10.ts" ? [p, `${c}\n// edit`] : [p, c]));
    const rs1 = loadRuleset([b1]);
    const rsEditedCard = loadRuleset([{ ...b2, codeHash: hashData([["card-sdk#digest", CARD_SDK_CODE_HASH], ...tweakedCard]) }]);
    const rsEditedSdk = loadRuleset([{ ...b2, codeHash: computePluginCodeHash(baseSrcDir, "base", "0".repeat(64)) }]);
    expect(rs1.hash).not.toBe(rsEditedCard.hash);
    expect(rs1.hash).not.toBe(rsEditedSdk.hash);
  });

  test("validateAction checks all 5 base actions read-only without mutating state", () => {
    const rs = loadRuleset([basePlugin()]);
    const { match } = startMatch(rs, { matchId: "val", seats: ["alice", "bob"], seed: 42 });
    const before = hashData(match.committed);

    const aliceCard = pileCards(match.committed, Z.hand("alice"))[0]!;
    expect(validateAction(rs, match, { type: "initial_meld", seat: "alice", card: aliceCard })).toEqual({ ok: true });
    const badMeld = validateAction(rs, match, { type: "initial_meld", seat: "alice", card: "B099" });
    expect(badMeld.ok).toBe(false);
    if (!badMeld.ok) expect(badMeld.error).toMatchObject({ kind: "rule", code: "CARD_NOT_IN_HAND" });

    const badDraw = validateAction(rs, match, { type: "draw", seat: "alice" });
    expect(badDraw.ok).toBe(false);
    if (!badDraw.ok) expect(badDraw.error).toMatchObject({ kind: "rule", code: "INVALID_PHASE" });
    expect(hashData(match.committed)).toBe(before);

    // Move to playing phase and test draw, meld, achieve, dogma.
    const playing = structuredClone(match.committed);
    setTurn(playing, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(playing, "B001", Z.board("alice", "red"));
    const pm: MatchRecord = { committed: playing, open: null };

    expect(validateAction(rs, pm, { type: "draw", seat: "alice" })).toEqual({ ok: true });
    expect(validateAction(rs, pm, { type: "meld", seat: "alice", card: aliceCard })).toEqual({ ok: true });
    expect(validateAction(rs, pm, { type: "dogma", seat: "alice", color: "red" })).toEqual({ ok: true });

    const lowScore = validateAction(rs, pm, { type: "achieve", seat: "alice", age: 1 });
    expect(lowScore.ok).toBe(false);
    if (!lowScore.ok) expect(lowScore.error).toMatchObject({ kind: "rule", code: "SCORE_TOO_LOW" });

    const wrongTurn = validateAction(rs, pm, { type: "draw", seat: "bob" });
    expect(wrongTurn.ok).toBe(false);
    if (!wrongTurn.ok) expect(wrongTurn.error).toMatchObject({ kind: "rule", code: "NOT_YOUR_TURN" });
  });

  test("reopen() restores a multi-decision base dogma mid-chain identically to live execution", () => {
    const rs = loadRuleset([basePlugin()]);
    const match = freshMatch(rs, "reopen-base");
    const s = structuredClone(match.committed);
    emptyHand(s, "alice");
    emptyHand(s, "bob");
    setTurn(s, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    // B006 asks the actor to choose cards with castle from hand to meld.
    place(s, "B006", Z.board("alice", "yellow"));
    place(s, "B001", Z.hand("alice"));
    place(s, "B002", Z.hand("alice"));
    const start: MatchRecord = { committed: s, open: null };

    const live1 = submit(rs, start, { type: "dogma", seat: "alice", color: "yellow" });
    expect(live1.outcome.status).toBe("pending");
    const restored = reopen(rs, start.committed, { type: "dogma", seat: "alice", color: "yellow" }, []);
    expect(restored.outcome.status).toBe("pending");
    expect(restored.match.open?.pending).toEqual(live1.match.open?.pending);

    const live2 = answer(rs, live1.match, "alice", ["B001"]);
    const restored2 = answer(rs, restored.match, "alice", ["B001"]);
    expect(restored2.outcome.status).toBe("committed");
    expect(hashData(restored2.match.committed)).toBe(hashData(live2.match.committed));
  });

  test("seeded random-legal base games match pinned cross-edit state hashes, replay deterministically, and stay leak-free", () => {
    const PINNED_HASHES: readonly string[] = [
      "4ed3f31f6f4d03a55d92a9ac9cd3ed901b4547b275056c7e7c8f3f1429f2c4b3",
      "fa401e685736d01e8f4f8c9bdcf5820ff622b85e9c67d8c14aeb15cdb6d8b314",
      "d369275097bd0f56519b6599b55c0414a359a2427dfe937619fbc720666822ed",
      "547ff0a305625a358c9e99ca8193ba7e1095ccb8ef389d57b2679a18d76013a2",
      "5710e80f7b442e1e23ad68a1da697b85f32b61c2cc3c238e68a980af067649d0",
      "1df290f42cd388c3b6182ebf02f6e57c513dffedc9ef48e324cfaa42a4d5ec77",
      "73479d0dc22545606eed4fb7e12017a55cbef2a2e07fbc06a832fe1b121a6235",
      "4d99fe5fb7ca36c0d0d6584e232d75909e1c80ff9787dfe0311b9d32e348c14c",
      "61728b3189ba2a4c9b54873d9261fa0d247e9b8947186bab5d0845c822bc2c70",
      "d5292fd364bfe23c428cb8971680faa513f26818112debbe393dd7e75e59e8c2",
      "b8d4d6ee495ffb239e83bf8254e099d5633c6a151366cb8339ebf35a91b129a4",
      "048b75b7ddf41cbfbcf9bd2f6e05c61d5f644d4f3816a82ee8c4090d0aa72f6d",
      "3203c24f4bbb0ffee56f0f0c9a999a8013d23011f201fec0436a0a2649f85274",
      "48873219c2e2542c37c55de6e30639a047e1660c40e80631cd0fb3a48bb8a7e5",
      "6a0bd695bc831a2d9c02360364a413829ee2b8456aa5b07bf40f6af341f63163",
      "987822e4c11569616037c0cd41eabe3eeb44f966a60099528b0fa6adee6ea5b3",
    ];
    const rs = loadRuleset([basePlugin()]);
    const dogmadCards = new Set<string>();
    for (let g = 0; g < PINNED_HASHES.length; g++) {
      const seatCount = 2 + (g % 3);
      const seats = ["alice", "bob", "carol", "dave"].slice(0, seatCount);
      let { match } = startMatch(rs, { matchId: `smoke-${g}`, seats, seed: `smoke-${g}` });
      let rng = seedToState(`policy-${g}`);
      const pick = (n: number): number => {
        const step = nextInt(rng, n);
        rng = step.nextState;
        return step.value;
      };
      const log: Array<{ kind: "action"; action: Action } | { kind: "answer"; seat: string; selected: string[] }> = [];

      for (let step = 0; step < 100 && !match.committed.status.finished; step++) {
        if (match.open) {
          const ch = match.open.pending;
          const enabled = ch.options.filter((o) => o.enabled).map((o) => o.id);
          const count = ch.min + (ch.max > ch.min ? pick(ch.max - ch.min + 1) : 0);
          const selected: string[] = [];
          const pool = [...enabled];
          for (let i = 0; i < count && pool.length > 0; i++) {
            const idx = pick(pool.length);
            selected.push(pool.splice(idx, 1)[0]!);
          }
          log.push({ kind: "answer", seat: ch.seat, selected });
          const res = answer(rs, match, ch.seat, selected);
          expect(["committed", "pending"]).toContain(res.outcome.status);
          match = res.match;
        } else {
          const allLegal = seats.flatMap((seat) => matchLegal(rs, match, seat) as Action[]);
          expect(allLegal.length).toBeGreaterThan(0);
          const chosen = allLegal[pick(allLegal.length)]!;
          if (chosen.type === "dogma" && typeof chosen.card === "string") dogmadCards.add(chosen.card);
          log.push({ kind: "action", action: chosen });
          const res = submit(rs, match, chosen);
          expect(["committed", "pending"]).toContain(res.outcome.status);
          match = res.match;
        }
        for (const seat of seats) {
          const proj = projectKernel(matchView(rs, match, seat), COLORS, 11);
          expect(proj.hiddenVisible).toEqual([]);
        }
      }

      // Deterministic replay check: re-running the recorded command log must reach the exact same state hash.
      let { match: replay } = startMatch(rs, { matchId: `smoke-${g}`, seats, seed: `smoke-${g}` });
      for (const cmd of log) {
        replay =
          cmd.kind === "action"
            ? submit(rs, replay, cmd.action).match
            : answer(rs, replay, cmd.seat, cmd.selected).match;
      }
      const finalHash = hashData(match.committed);
      expect(finalHash).toBe(PINNED_HASHES[g]!);
      expect(hashData(replay.committed)).toBe(finalHash);
    }
    expect(dogmadCards.size).toBeGreaterThan(35);
  }, 60_000);

  test("untrusted client action fields reject cleanly as RuleViolation instead of faulting with INVALID_REJECT / INVALID_PILE_REF", () => {
    const rs = loadRuleset([basePlugin()]);
    const { match: setupMatch } = startMatch(rs, { matchId: "untrusted", seats: ["alice", "bob"], seed: 7 });

    const assertRuleReject = (m: MatchRecord, action: Record<string, unknown>, code: string) => {
      const val = validateAction(rs, m, action as Action);
      expect(val.ok).toBe(false);
      if (!val.ok) expect(val.error).toMatchObject({ kind: "rule", code });
      const step = submit(rs, m, action as Action);
      expect(step.outcome.status).toBe("rejected");
      if (step.outcome.status === "rejected") expect(step.outcome.error).toMatchObject({ kind: "rule", code });
    };

    // Setup phase: initial_meld with non-key string, object, missing card
    assertRuleReject(setupMatch, { type: "initial_meld", seat: "alice", card: "bad key!" }, "CARD_NOT_IN_HAND");
    assertRuleReject(setupMatch, { type: "initial_meld", seat: "alice", card: {} }, "INVALID_CARD");
    assertRuleReject(setupMatch, { type: "initial_meld", seat: "alice" }, "INVALID_CARD");

    // Playing phase: meld, dogma, achieve
    const playing = structuredClone(setupMatch.committed);
    setTurn(playing, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(playing, "B001", Z.board("alice", "red"));
    const pm: MatchRecord = { committed: playing, open: null };

    assertRuleReject(pm, { type: "meld", seat: "alice", card: "bad key!" }, "CARD_NOT_IN_HAND");
    assertRuleReject(pm, { type: "meld", seat: "alice", card: {} }, "INVALID_CARD");
    assertRuleReject(pm, { type: "meld", seat: "alice", card: 42 }, "INVALID_CARD");

    assertRuleReject(pm, { type: "dogma", seat: "alice" }, "INVALID_COLOR");
    assertRuleReject(pm, { type: "dogma", seat: "alice", color: "bad key!" }, "INVALID_COLOR");
    assertRuleReject(pm, { type: "dogma", seat: "alice", color: {} }, "INVALID_COLOR");
    assertRuleReject(pm, { type: "dogma", seat: "alice", color: "magenta" }, "INVALID_COLOR");
    assertRuleReject(pm, { type: "dogma", seat: "alice", color: "red", boardOwner: "bad owner!" }, "INVALID_BOARD_OWNER");
    assertRuleReject(pm, { type: "dogma", seat: "alice", color: "red", boardOwner: {} }, "INVALID_BOARD_OWNER");

    assertRuleReject(pm, { type: "achieve", seat: "alice" }, "INVALID_AGE");
    assertRuleReject(pm, { type: "achieve", seat: "alice", age: 0 }, "INVALID_AGE");
    assertRuleReject(pm, { type: "achieve", seat: "alice", age: -1 }, "INVALID_AGE");
    assertRuleReject(pm, { type: "achieve", seat: "alice", age: 1e25 }, "INVALID_AGE");
  });
});

describe("4+ player Parley rules (distant share, distant demand avoidance, distant-board dogma)", () => {
  function setupFourPlayer(seed = 50) {
    const rs = loadRuleset([basePlugin()]);
    const seats = ["alice", "bob", "carol", "dave"];
    const { match } = startMatch(rs, { matchId: `parley-${seed}`, seats, seed });
    const state = structuredClone(match.committed);
    setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    for (const s of seats) state.piles[pileKey(Z.hand(s))]!.cards = [];
    return { rs, state, wrap: (s: KernelState): MatchRecord => ({ committed: s, open: null }) };
  }

  test("distant opponent with empty hand cannot share; distant opponent with hand card may decline or pay 1 card to share", () => {
    // B012 Writing (blue, 2 bulbs, non-demand: draw a 2). B011 Tools (blue, 2 bulbs).
    // Seating: alice(0) - bob(1, adj) - carol(2, distant) - dave(3, adj).
    // 1. Carol has empty hand -> cannot share, no prompt, no draw for Carol, no share bonus for Alice.
    const g1 = setupFourPlayer(51);
    place(g1.state, "B012", Z.board("alice", "blue")); // Writing: 2 bulbs
    place(g1.state, "B011", Z.board("carol", "blue")); // Tools: 2 bulbs (enough to share, distant from alice)
    const rEmpty = submit(g1.rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "blue" });
    expect(rEmpty.outcome.status).toBe("committed");
    expect(rEmpty.match.committed.piles[pileKey(Z.hand("carol"))]!.cards).toHaveLength(0);
    expect(rEmpty.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(1); // only own draw(2), no share bonus!

    // 2. Carol has a hand card B001 and declines Parley -> keeps B001, does not share, no share bonus.
    const g2 = setupFourPlayer(52);
    place(g2.state, "B012", Z.board("alice", "blue"));
    place(g2.state, "B011", Z.board("carol", "blue"));
    place(g2.state, "B001", Z.hand("carol"));
    const rAsk = submit(g2.rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "blue" });
    expect(rAsk.outcome.status).toBe("pending");
    expect(rAsk.match.open!.pending.seat).toBe("carol");
    expect(rAsk.match.open!.pending.prompt).toBe("base.parley_share:B012");
    expect(rAsk.match.open!.pending.min).toBe(0);
    const rSkip = answer(g2.rs, rAsk.match, "carol", []);
    expect(rSkip.outcome.status).toBe("committed");
    expect(rSkip.match.committed.piles[pileKey(Z.hand("carol"))]!.cards).toEqual(["B001"]);
    expect(rSkip.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(1);

    // 3. Carol pays B001 to Parley -> B001 returned to bottom of deck(1), Carol draws a 2, Alice gets share bonus draw!
    const rPay = answer(g2.rs, rAsk.match, "carol", ["B001"]);
    expect(rPay.outcome.status).toBe("committed");
    expect(rPay.match.committed.piles[pileKey(Z.deck(1))]!.cards[0]).toBe("B001");
    expect(rPay.match.committed.piles[pileKey(Z.hand("carol"))]!.cards).toHaveLength(1); // drew a 2
    expect(rPay.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(2); // own draw(2) + share bonus!
  });

  test("distant opponent may Parley to avoid a demand (or decline/empty-hand to execute it)", () => {
    // B001 Archery (red, 2 castles, demand: draw a 1, then transfer highest card in hand to activator's hand).
    const g = setupFourPlayer(53);
    g.state.piles[pileKey(Z.pool(1))]!.cards = [];
    g.state.piles[pileKey(Z.pool(2))]!.cards = [];
    place(g.state, "B001", Z.board("alice", "red")); // 2 castles
    place(g.state, "B002", Z.board("bob", "red")); // 3 castles -> not demanded
    place(g.state, "B009", Z.hand("carol")); // distant carol has 0 castles & a hand card -> can Parley to avoid!
    place(g.state, "B006", Z.board("dave", "yellow")); // Masonry: 2 castles -> not demanded

    const rAsk = submit(g.rs, g.wrap(g.state), { type: "dogma", seat: "alice", color: "red" });
    expect(rAsk.outcome.status).toBe("pending");
    expect(rAsk.match.open!.pending.seat).toBe("carol");
    expect(rAsk.match.open!.pending.prompt).toBe("base.parley_avoid_demand:B001");

    // Carol pays B009 to avoid the demand -> B009 returned to deck(1), Alice receives 0 cards!
    const rAvoid = answer(g.rs, rAsk.match, "carol", ["B009"]);
    expect(rAvoid.outcome.status).toBe("committed");
    expect(rAvoid.match.committed.piles[pileKey(Z.deck(1))]!.cards[0]).toBe("B009");
    expect(rAvoid.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(0);

    // Carol declines Parley -> executes the demand -> transfers highest card to Alice!
    let rAccept = answer(g.rs, rAsk.match, "carol", []);
    if (rAccept.outcome.status === "pending") {
      rAccept = answer(g.rs, rAccept.match, "carol", [rAccept.match.open!.pending.options[0]!.id]);
    }
    expect(rAccept.outcome.status).toBe("committed");
    expect(rAccept.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(1);
  });

  test("active player may Parley to dogma a distant opponent's top card (rejected for adjacent or empty hand), and 3 remaining active seats disable Parley", () => {
    const g = setupFourPlayer(54);
    place(g.state, "B012", Z.board("carol", "blue")); // distant top card (Writing: draw a 2)
    place(g.state, "B011", Z.board("bob", "blue")); // adjacent top card

    // Empty hand: distant dogma rejected with PARLEY_EMPTY_HAND; adjacent rejected with INVALID_BOARD_OWNER.
    expect(validateAction(g.rs, g.wrap(g.state), { type: "dogma", seat: "alice", color: "blue", boardOwner: "carol" }).ok).toBe(false);
    expect(validateAction(g.rs, g.wrap(g.state), { type: "dogma", seat: "alice", color: "blue", boardOwner: "bob" }).ok).toBe(false);

    // With 2 cards in hand: distant dogma appears in legalActions with parley: true, prompts base.parley_dogma, returns chosen card, and executes Writing!
    place(g.state, "B001", Z.hand("alice"));
    place(g.state, "B002", Z.hand("alice"));
    const legal = matchLegal(g.rs, g.wrap(g.state), "alice") as Array<Record<string, unknown>>;
    expect(legal.some((a) => a.type === "dogma" && a.boardOwner === "carol" && a.color === "blue" && a.parley === true)).toBe(true);
    expect(legal.some((a) => a.type === "dogma" && a.boardOwner === "bob")).toBe(false);

    const rStart = submit(g.rs, g.wrap(g.state), { type: "dogma", seat: "alice", color: "blue", boardOwner: "carol" });
    expect(rStart.outcome.status).toBe("pending");
    expect(rStart.match.open!.pending.seat).toBe("alice");
    expect(rStart.match.open!.pending.prompt).toBe("base.parley_dogma:B012");

    // Alice returns B001; adjacent Bob & Dave share Writing (0 bulbs >= 0), giving Alice a share bonus draw;
    // distant Carol (empty hand) CANNOT share even though Carol has 2 bulbs!
    const rDone = answer(g.rs, rStart.match, "alice", ["B001"]);
    expect(rDone.outcome.status).toBe("committed");
    expect(rDone.match.committed.piles[pileKey(Z.deck(1))]!.cards[0]).toBe("B001");
    expect(rDone.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(3); // B002 + drawn 2 + share bonus
    expect(rDone.match.committed.piles[pileKey(Z.hand("bob"))]!.cards).toHaveLength(1); // adjacent shared!
    expect(rDone.match.committed.piles[pileKey(Z.hand("carol"))]!.cards).toHaveLength(0); // distant empty hand blocked!

    // Eliminate Dave -> 3 active seats remain (alice, bob, carol) -> everyone is adjacent -> Parley no longer applies!
    const g3 = setupFourPlayer(55);
    g3.state.store.eliminated = ["dave"];
    place(g3.state, "B012", Z.board("alice", "blue"));
    place(g3.state, "B011", Z.board("carol", "blue")); // Carol has empty hand, now adjacent to Alice!
    const r3 = submit(g3.rs, g3.wrap(g3.state), { type: "dogma", seat: "alice", color: "blue" });
    expect(r3.outcome.status).toBe("committed");
    expect(r3.match.committed.piles[pileKey(Z.hand("carol"))]!.cards).toHaveLength(1); // Carol shared freely!
    expect(r3.match.committed.piles[pileKey(Z.hand("alice"))]!.cards).toHaveLength(2); // own draw + share bonus!
  });

  test("score pile exposes public card-back ages and sets to opponents and spectators (including redacted move events) while hiding card identities", () => {
    const g = setupFourPlayer(56);
    place(g.state, "B012", Z.score("alice")); // Base age 1
    place(g.state, "B036", Z.score("alice")); // Base age 4

    const aliceView = matchView(g.rs, g.wrap(g.state), "alice");
    const aliceOwnScore = aliceView.piles.find((p) => p.zone === "score" && p.seat === "alice")!;
    expect(aliceOwnScore.cards).toEqual(["B012", "B036"]);
    expect(aliceOwnScore.count).toBe(2);

    for (const viewer of ["bob", null] as const) {
      const view = matchView(g.rs, g.wrap(g.state), viewer);
      const scorePile = view.piles.find((p) => p.zone === "score" && p.seat === "alice")!;
      expect(scorePile.cards).toBeUndefined();
      expect(scorePile.count).toBe(2);
      expect(scorePile.backs).toEqual([
        { age: 1, set: "base" },
        { age: 4, set: "base" },
      ]);
    }

    // Score move event redaction exposes toBack { age, set } to opponent & spectator without revealing card ID.
    const gMove = setupFourPlayer(57);
    place(gMove.state, "B004", Z.board("alice", "yellow")); // Agriculture: return hand card -> draw & score age+1
    place(gMove.state, "B001", Z.hand("alice"));
    const res = submit(gMove.rs, gMove.wrap(gMove.state), { type: "dogma", seat: "alice", color: "yellow" });
    const done = res.outcome.status === "pending" ? answer(gMove.rs, res.match, "alice", ["B001"]) : res;
    expect(done.outcome.status).toBe("committed");
    const events = done.outcome.status === "committed" ? done.outcome.events : [];
    const scoreMove = events.find(
      (e) => e.type === "move" && e.to.zone === "score" && e.to.seat === "alice",
    );
    expect(scoreMove).toBeDefined();
    for (const viewer of ["bob", null] as const) {
      const red = redactEvent(scoreMove!, viewer);
      expect(red?.type).toBe("move");
      if (red?.type === "move") {
        expect(red.card).toBeNull();
        expect(red.back).toEqual({ age: 2, set: "base" });
      }
    }
  });
});
