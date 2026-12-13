import { describe, expect, test } from "bun:test";
import { effectHandler, effectsOf, Z, type CardCtx, type CardData } from "@innovation/card-sdk";
import {
  loadRuleset,
  matchLegal,
  pileKey,
  startMatch,
  submit,
  validateAction,
  type CardId,
  type Ctx,
  type KernelState,
  type NativePluginBundle,
  type OpCtx,
  type PileRef,
  type Seat,
} from "@innovation/engine";
import { basePlugin } from "../src/index.ts";
import type { DogmaFrame } from "../src/slots.ts";

const SEATS: Seat[] = ["alice", "bob"];
const HOST_FIRST = { config: { base: { setup: { firstPlayerRule: "host_first" } } } };

function pileCards(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function pileSplay(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
}

function makeCard(overrides: Partial<CardData> & { id: string; set: string }): CardData {
  return {
    age: 1,
    value: overrides.age ?? 1,
    color: "blue",
    featuredIcon: "bulb",
    slots: { topLeft: "hex", bottomLeft: "bulb", bottomCenter: "bulb", bottomRight: "bulb" },
    effects: [{ ordinal: 0, kind: "non_demand" }],
    order: 1,
    alphaRank: 900,
    ...overrides,
  };
}

/** Plays initial_meld for every seat so match enters the playing phase on alice's turn. */
function reachPlaying(
  rs: ReturnType<typeof loadRuleset>,
  seed = 1,
  seats: Seat[] = SEATS,
) {
  let { match } = startMatch(rs, { matchId: `b0a-${seed}`, seats, seed });
  for (const seat of seats) {
    const card = pileCards(match.committed, Z.hand(seat))[0]!;
    const res = submit(rs, match, { type: "initial_meld", seat, card });
    expect(res.outcome.status).toBe("committed");
    match = res.match;
  }
  return match;
}

describe("Phase B0a — multi-set setup, additive deck routing, and generic PileRef ops", () => {
  test("prepareSupply runs before dealing/achievements and two expansions compose base.deckForCard + base.decksForAge without RULE_CONFLICT", () => {
    const expA: NativePluginBundle = {
      manifest: {
        id: "expA",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        zones: [
          { id: "expADeck", owner: "shared", keyed: true, cards: "none", count: "all" },
          { id: "vault", owner: "seat", keyed: false, cards: "owner", count: "all" },
        ],
        store: [{ id: "setupLog", scope: "shared", visibility: "all", initial: [] }],
        ops: [
          { id: "expASpawnDecks", handler: "opSpawnDecks" },
          { id: "expARecord", handler: "opRecord" },
          { id: "expAToVault", handler: "opToVault" },
        ],
        actions: [{ id: "expARun", handler: "actRun", validate: "allow" }],
        hooks: [{ id: "expA.supply", point: "prepareSupply", handler: "onPrepareSupply" }],
        modifiers: [
          { id: "expA.deckForCard", query: "base.deckForCard", handler: "modDeckForCard" },
          { id: "expA.decksForAge", query: "base.decksForAge", handler: "modDecksForAge" },
        ],
        interceptors: [{ id: "expA.traceDeal", op: "deal", stage: "before", handler: "onBeforeDeal" }],
      },
      cards: [
        makeCard({ id: "EA1", set: "expA", age: 1, color: "red", order: 1 }),
        makeCard({ id: "EA2", set: "expA", age: 1, color: "green", order: 2 }),
        makeCard({ id: "EA3", set: "expA", age: 2, color: "blue", order: 3 }),
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opSpawnDecks(ctx: OpCtx) {
          ctx.spawn("EA1", { zone: "expADeck", key: "1" });
          ctx.spawn("EA2", { zone: "expADeck", key: "1" });
          ctx.spawn("EA3", { zone: "expADeck", key: "2" });
          ctx.setStore("setupLog", [...ctx.store<string[]>("setupLog"), "expA_supply"]);
        },
        opRecord(ctx: OpCtx, args: { tag: string }) {
          ctx.setStore("setupLog", [...ctx.store<string[]>("setupLog"), args.tag]);
        },
        opToVault(ctx: OpCtx, args: { seat: Seat; card: CardId; from: PileRef }) {
          ctx.move(args.card, args.from, { zone: "vault", seat: args.seat });
        },
        onPrepareSupply(ctx: Ctx) {
          ctx.op("expASpawnDecks", {});
        },
        onBeforeDeal(ctx: Ctx) {
          const log = ctx.store<string[]>("setupLog");
          if (!log.includes("deal_started")) {
            ctx.op("expARecord", { tag: "deal_started" });
          }
        },
        modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }) {
          return input.set === "expA" ? { zone: "expADeck", key: String(input.age) } : value;
        },
        modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }) {
          if (input.set !== undefined && input.set !== "expA") return value;
          return [...value, { zone: "expADeck", key: String(input.age) }];
        },
        actRun(ctx: Ctx, args: { seat: Seat; mode: string }) {
          const seat = args.seat;
          if (args.mode === "route") {
            // Draw from expA and expB explicitly by set via base.decksForAge.
            const a1 = ctx.op<CardId | null>("draw", { seat, age: 1, set: "expA" })!;
            const b1 = ctx.op<CardId | null>("draw", { seat, age: 1, set: "expB" })!;
            const baseCard = ctx.pile(Z.hand(seat)).cards.find((id) => id.startsWith("B"))!;
            // Return goes to bottom of each card's own set deck.
            ctx.op("return", { seat, card: a1, from: "hand" });
            ctx.op("return", { seat, card: b1, from: "hand" });
            ctx.op("return", { seat, card: baseCard, from: "hand" });
            // Draw another expA card and placeOnTopOfDeck (must land on top, not bottom).
            const aTop = ctx.op<CardId | null>("draw", { seat, age: 1, set: "expA" })!;
            ctx.op("placeOnTopOfDeck", { seat, card: aTop, from: "hand" });
          } else if (args.mode === "junk_expA_only") {
            ctx.op("junkDeck", { age: 1, set: "expA" });
          } else if (args.mode === "junk_all_age1") {
            ctx.op("junkDeck", { age: 1 });
          } else if (args.mode === "generic_pilerefs") {
            const vault: PileRef = { zone: "vault", seat };
            // Put 4 cards into alice's vault (2 from expA, 2 from hand).
            ctx.op("expAToVault", { seat, card: "EA1", from: { zone: "expADeck", key: "1" } });
            ctx.op("expAToVault", { seat, card: "EA2", from: { zone: "expADeck", key: "1" } });
            ctx.op("expAToVault", { seat, card: "EA3", from: { zone: "expADeck", key: "2" } });
            // Reveal entire vault via revealZone, then reveal single card from vault.
            const rev = ctx.op<CardId[]>("revealZone", { pile: vault });
            if (rev.length !== 3) throw new Error("expected 3 cards revealed");
            ctx.op("reveal", { seat, card: "EA1", from: vault });
            // Meld EA1 from vault, score EA2 from vault (revealed), achieveCard EA3 from vault.
            ctx.op("meld", { seat, card: "EA1", from: vault });
            ctx.op("score", { seat, card: "EA2", from: vault, revealed: true });
            ctx.op("achieveCard", { seat, card: "EA3", from: vault });
            // Transfer a hand card into vault (bottom) and tuck it from vault.
            const handCard = ctx.pile(Z.hand(seat)).cards[0]!;
            ctx.op("transfer", { from: seat, to: seat, card: handCard, source: "hand", dest: vault, at: "bottom" });
            ctx.op("tuck", { seat, card: handCard, from: vault });
            // Splay a 2-card red board pile and exchange 1 card out to vault -> must unsplay!
            const red2 = ctx.op<CardId | null>("draw", { seat, age: 1, set: "expB" })!;
            ctx.op("meld", { seat, card: red2, from: "hand" });
            ctx.op("splay", { seat, color: "red", direction: "left" });
            ctx.op("exchange", {
              a: seat,
              zoneA: Z.board(seat, "red"),
              cardsA: [red2],
              b: seat,
              zoneB: vault,
              cardsB: [],
            });
          }
        },
        "card.EA1.0": effectHandler(() => {}),
        "card.EA2.0": effectHandler(() => {}),
        "card.EA3.0": effectHandler(() => {}),
      },
    };

    const expB: NativePluginBundle = {
      manifest: {
        id: "expB",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        zones: [{ id: "expBDeck", owner: "shared", keyed: true, cards: "none", count: "all" }],
        ops: [{ id: "expBSpawnDecks", handler: "opSpawnDecks" }],
        hooks: [{ id: "expB.supply", point: "prepareSupply", handler: "onPrepareSupply" }],
        modifiers: [
          { id: "expB.deckForCard", query: "base.deckForCard", handler: "modDeckForCard" },
          { id: "expB.decksForAge", query: "base.decksForAge", handler: "modDecksForAge" },
        ],
      },
      cards: [makeCard({ id: "EB1", set: "expB", age: 1, color: "red", order: 1 })] as unknown as NativePluginBundle["cards"],
      handlers: {
        opSpawnDecks(ctx: OpCtx) {
          ctx.spawn("EB1", { zone: "expBDeck", key: "1" });
        },
        onPrepareSupply(ctx: Ctx) {
          ctx.op("expBSpawnDecks", {});
        },
        modDeckForCard(_ctx: Ctx, { input, value }: { input: { set: string; age: number }; value: PileRef }) {
          return input.set === "expB" ? { zone: "expBDeck", key: String(input.age) } : value;
        },
        modDecksForAge(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }) {
          if (input.set !== undefined && input.set !== "expB") return value;
          return [...value, { zone: "expBDeck", key: String(input.age) }];
        },
        "card.EB1.0": effectHandler(() => {}),
      },
    };

    // Loads cleanly with TWO deck-providing expansions (zero RULE_CONFLICT).
    const rs = loadRuleset([basePlugin(), expA, expB], { match: HOST_FIRST });
    const match = reachPlaying(rs, 11);

    // prepareSupply ran BEFORE setup.deal.
    const setupLog = match.committed.store.setupLog as string[];
    expect(setupLog.indexOf("expA_supply")).toBe(0);
    expect(setupLog.indexOf("deal_started")).toBe(1);
    expect(pileCards(match.committed, { zone: "expADeck", key: "1" })).toEqual(["EA1", "EA2"]);
    expect(pileCards(match.committed, { zone: "expBDeck", key: "1" })).toEqual(["EB1"]);

    // Routing test: return goes to bottom of own set deck; placeOnTopOfDeck goes to top of own set deck.
    const baseDeckBefore = pileCards(match.committed, Z.deck(1));
    const r1 = submit(rs, match, { type: "expARun", seat: "alice", mode: "route" });
    expect(r1.outcome.status).toBe("committed");
    // EA2 was drawn first and returned to bottom; EA1 was drawn next and placed on top -> ["EA2", "EA1"].
    expect(pileCards(r1.match.committed, { zone: "expADeck", key: "1" })).toEqual(["EA2", "EA1"]);
    expect(pileCards(r1.match.committed, { zone: "expBDeck", key: "1" })).toEqual(["EB1"]);
    expect(pileCards(r1.match.committed, Z.deck(1)).length).toBe(baseDeckBefore.length + 1);

    // Set-scoped junkDeck junks ONLY expA's age-1 deck.
    const rJunkA = submit(rs, r1.match, { type: "expARun", seat: "alice", mode: "junk_expA_only" });
    expect(rJunkA.outcome.status).toBe("committed");
    expect(pileCards(rJunkA.match.committed, { zone: "expADeck", key: "1" })).toEqual([]);
    expect(pileCards(rJunkA.match.committed, { zone: "expBDeck", key: "1" })).toEqual(["EB1"]);
    expect(pileCards(rJunkA.match.committed, Z.deck(1)).length).toBeGreaterThan(0);

    // Unscoped junkDeck junks all remaining age-1 decks (base + expB).
    const rJunkAll = submit(rs, rJunkA.match, { type: "expARun", seat: "alice", mode: "junk_all_age1" });
    expect(rJunkAll.outcome.status).toBe("committed");
    expect(pileCards(rJunkAll.match.committed, { zone: "expBDeck", key: "1" })).toEqual([]);
    expect(pileCards(rJunkAll.match.committed, Z.deck(1))).toEqual([]);

    // Generic PileRef operations from/to vault, including revealZone, achieveCard, and board-unsplay on exchange.
    const rGeneric = submit(rs, match, { type: "expARun", seat: "alice", mode: "generic_pilerefs" });
    expect(rGeneric.outcome.status).toBe("committed");
    if (rGeneric.outcome.status !== "committed") throw new Error("expected committed");
    expect(pileCards(rGeneric.match.committed, Z.board("alice", "red"))).toContain("EA1");
    expect(pileCards(rGeneric.match.committed, Z.score("alice"))).toContain("EA2");
    expect(pileCards(rGeneric.match.committed, Z.achievements("alice", 2))).toContain("EA3");
    expect(pileCards(rGeneric.match.committed, { zone: "vault", seat: "alice" })).toEqual(["EB1"]);
    // Exchanging EB1 out of a 2-card splayed red pile down to 1 card must unsplay it to "none".
    expect(pileSplay(rGeneric.match.committed, "alice", "red")).toBe("none");
    // revealZone emitted reveal events for EA1, EA2, EA3 in vault.
    const revealedCards = rGeneric.outcome.events
      .filter((e) => e.type === "reveal" && e.pile.zone === "vault")
      .map((e) => (e.type === "reveal" ? e.card : ""));
    expect(revealedCards).toContain("EA1");
    expect(revealedCards).toContain("EA2");
    expect(revealedCards).toContain("EA3");
  });
});

describe("Phase B0a — nullable/divertible draw, zero-effect cards, SDK card authoring, and superExecute/selfExecute", () => {
  test("cancelling or diverting opDraw propagates composite purposes and keeps base cards null-safe", () => {
    const drawProbe: NativePluginBundle = {
      manifest: {
        id: "drawProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        zones: [{ id: "divert", owner: "seat", keyed: false, cards: "owner", count: "all" }],
        store: [
          { id: "drawMode", scope: "shared", visibility: "all", initial: "pass" },
          { id: "purposes", scope: "shared", visibility: "all", initial: [] },
        ],
        ops: [
          { id: "setDrawMode", handler: "opSetDrawMode" },
          { id: "logPurpose", handler: "opLogPurpose" },
          { id: "rigBoard", handler: "opRigBoard" },
        ],
        actions: [{ id: "probeDraw", handler: "actProbe", validate: "allow" }],
        queries: [{ id: "drawProbe.mode", handler: "qMode" }],
        interceptors: [{ id: "drawProbe.intDraw", op: "draw", stage: "instead", handler: "intDraw" }],
      },
      cards: [
        makeCard({ id: "DP1", set: "drawProbe", age: 1, color: "purple", featuredIcon: "bulb", effects: [{ ordinal: 0, kind: "non_demand" }] }),
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opSetDrawMode(ctx: OpCtx, args: { mode: string }) {
          ctx.setStore("drawMode", args.mode);
        },
        opLogPurpose(ctx: OpCtx, args: { purpose: string }) {
          ctx.setStore("purposes", [...ctx.store<string[]>("purposes"), args.purpose]);
        },
        opRigBoard(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
          const card = ctx.card(args.card) as unknown as CardData;
          const dest = Z.board(args.seat, card.color);
          if (args.card.startsWith("DP")) {
            ctx.spawn(args.card, dest);
            return;
          }
          const searchPiles: PileRef[] = [Z.deck(card.age), Z.pool(card.age)];
          for (const s of ctx.seats()) {
            searchPiles.push(Z.hand(s), Z.score(s), Z.board(s, card.color));
          }
          for (const pile of searchPiles) {
            if (ctx.pile(pile).cards.includes(args.card)) {
              if (pile.zone === "board" && pile.seat === args.seat && pile.key === card.color) return;
              ctx.move(args.card, pile, dest);
              return;
            }
          }
          throw new Error(`could not locate ${args.card}`);
        },
        intDraw(ctx: Ctx, { args }: { args: { seat: Seat; age: number; purpose?: string; to?: PileRef } }) {
          ctx.op("logPurpose", { purpose: args.purpose ?? "draw" });
          const mode = ctx.store<string>("drawMode");
          if (mode === "cancel") return { action: "cancel", result: null };
          if (mode === "cancel_second_meld") {
            const meldCount = ctx.store<string[]>("purposes").filter((p) => p === "meld").length;
            if (args.purpose === "meld" && meldCount >= 2) return { action: "cancel", result: null };
            return { action: "pass" };
          }
          if (mode === "divert") {
            return { action: "modify", args: { ...args, to: { zone: "divert", seat: args.seat } } };
          }
          return { action: "pass" };
        },
        actProbe(ctx: Ctx, args: { seat: Seat; mode: string; card?: CardId }) {
          if (args.mode === "rig" && args.card) {
            ctx.op("rigBoard", { seat: args.seat, card: args.card });
          } else {
            ctx.op("setDrawMode", { mode: args.mode });
          }
        },
        "card.DP1.0": effectHandler((c: CardCtx) => {
          const r1 = c.draw(c.me, 1);
          const r2 = c.drawAndMeld(c.me, 1);
          const r3 = c.drawAndScore(c.me, 1);
          const r4 = c.drawAndTuck(c.me, 1);
          const r5 = c.drawAndReveal(c.me, 1);
          if (r2 !== null || r3 !== null || r4 !== null || r5 !== null) {
            throw new Error("expected failed/diverted drawAnd* ops to return null");
          }
          if (c.query<string>("drawProbe.mode", {}) === "cancel" && r1 !== null) {
            throw new Error("expected cancelled draw to return null");
          }
          if (c.query<string>("drawProbe.mode", {}) === "divert" && r1 === null) {
            throw new Error("expected diverted draw to return card id");
          }
        }),
        qMode(ctx: Ctx): string {
          return ctx.store<string>("drawMode");
        },
      },
    };

    const rs = loadRuleset([basePlugin(), drawProbe], { match: HOST_FIRST });
    let match = reachPlaying(rs, 22);

    // 1. Divert draw action directly into seat's `divert` zone and record purpose: "action".
    match = submit(rs, match, { type: "probeDraw", seat: "alice", mode: "divert" }).match;
    const handBefore = pileCards(match.committed, Z.hand("alice")).length;
    const drawRes = submit(rs, match, { type: "draw", seat: "alice" });
    expect(drawRes.outcome.status).toBe("committed");
    expect(pileCards(drawRes.match.committed, Z.hand("alice")).length).toBe(handBefore);
    expect(pileCards(drawRes.match.committed, { zone: "divert", seat: "alice" }).length).toBe(1);
    expect(drawRes.match.committed.store.purposes).toEqual(["action"]);

    // 2. Cancel draws during DP1 dogma: every drawAnd* passes its purpose and returns null without crashing.
    let m2 = reachPlaying(rs, 23);
    m2 = submit(rs, m2, { type: "probeDraw", seat: "alice", mode: "rig", card: "DP1" }).match;
    m2 = submit(rs, m2, { type: "probeDraw", seat: "alice", mode: "cancel" }).match;
    const dpRes = submit(rs, m2, { type: "dogma", seat: "alice", color: "purple" });
    expect(dpRes.outcome.status).toBe("committed");
    expect(dpRes.match.committed.store.purposes).toEqual(["draw", "meld", "score", "tuck", "reveal"]);

    // 2b. Divert draws out of hand during DP1 dogma: draw() returns the card, while every drawAnd* returns null because follow-up op fails.
    let mDiv = reachPlaying(rs, 25);
    mDiv = submit(rs, mDiv, { type: "probeDraw", seat: "alice", mode: "rig", card: "DP1" }).match;
    mDiv = submit(rs, mDiv, { type: "probeDraw", seat: "alice", mode: "divert" }).match;
    const divRes = submit(rs, mDiv, { type: "dogma", seat: "alice", color: "purple" });
    expect(divRes.outcome.status).toBe("committed");
    expect(pileCards(divRes.match.committed, { zone: "divert", seat: "alice" }).length).toBe(5);

    // 3. Real base cards B002 (Metalworking), B092 (Computers), B103 (Software), B113 (Solar Sailing) survive cancelled draws cleanly.
    for (const [cardId, color, mode] of [
      ["B002", "red", "cancel"],
      ["B092", "blue", "cancel"],
      ["B103", "blue", "cancel_second_meld"],
      ["B113", "blue", "cancel"],
    ] as const) {
      let mBase = reachPlaying(rs, 24);
      mBase = submit(rs, mBase, { type: "probeDraw", seat: "alice", mode: "rig", card: cardId }).match;
      mBase = submit(rs, mBase, { type: "probeDraw", seat: "alice", mode }).match;
      const res = submit(rs, mBase, { type: "dogma", seat: "alice", color });
      expect(res.outcome.status).toBe("committed");
    }
  });

  test("zero-effect cards return [] from effectsOf, fail dogma.eligibility with NO_DOGMA_EFFECTS, and no-op in self/superExecute", () => {
    const zeroCard = makeCard({ id: "Z001", set: "cityStub", age: 1, color: "green", effects: [] });
    expect(effectsOf(zeroCard)).toEqual([]);

    const cityStub: NativePluginBundle = {
      manifest: {
        id: "cityStub",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        store: [{ id: "execResults", scope: "shared", visibility: "all", initial: {} }],
        ops: [
          { id: "cityRig", handler: "opRig" },
          { id: "cityLog", handler: "opLog" },
        ],
        actions: [{ id: "cityRigAct", handler: "actRig", validate: "allow" }],
      },
      cards: [
        zeroCard,
        makeCard({ id: "Z002", set: "cityStub", age: 1, color: "blue", effects: [{ ordinal: 0, kind: "non_demand" }] }),
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opRig(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
          const c = ctx.card(args.card) as unknown as CardData;
          ctx.spawn(args.card, Z.board(args.seat, c.color));
        },
        opLog(ctx: OpCtx, args: Record<string, boolean>) {
          ctx.setStore("execResults", args);
        },
        actRig(ctx: Ctx, args: { seat: Seat; card: CardId }) {
          ctx.op("cityRig", args);
        },
        "card.Z002.0": effectHandler((c: CardCtx) => {
          const selfOk = c.selfExecute(c.me, "Z001");
          const superOk = c.superExecute(c.me, "Z001");
          c.op("cityLog", { selfOk, superOk });
        }),
      },
    };

    const rs = loadRuleset([basePlugin(), cityStub], { match: HOST_FIRST });
    let match = reachPlaying(rs, 31);
    match = submit(rs, match, { type: "cityRigAct", seat: "alice", card: "Z001" }).match;
    match = submit(rs, match, { type: "cityRigAct", seat: "alice", card: "Z002" }).match;

    // Legal actions omit green (Z001, 0 effects) and include blue (Z002, 1 effect).
    const legal = matchLegal(rs, match, "alice") as Array<{ type: string; color?: string }>;
    expect(legal.some((a) => a.type === "dogma" && a.color === "green")).toBe(false);
    expect(legal.some((a) => a.type === "dogma" && a.color === "blue")).toBe(true);

    // validateAction and submit both reject green dogma with NO_DOGMA_EFFECTS.
    const val = validateAction(rs, match, { type: "dogma", seat: "alice", color: "green" });
    expect(val.ok).toBe(false);
    if (!val.ok) expect(val.error.code).toBe("NO_DOGMA_EFFECTS");

    const sub = submit(rs, match, { type: "dogma", seat: "alice", color: "green" });
    expect(sub.outcome.status).toBe("rejected");
    if (sub.outcome.status === "rejected") expect(sub.outcome.error.code).toBe("NO_DOGMA_EFFECTS");

    // selfExecute and superExecute on Z001 both return false without error.
    const runZ2 = submit(rs, match, { type: "dogma", seat: "alice", color: "blue" });
    expect(runZ2.outcome.status).toBe("committed");
    expect(runZ2.match.committed.store.execResults).toEqual({ selfOk: false, superOk: false });
  });

  test("SDK-only expansion card, selfExecute through dogmaBuildFrames, and superExecute full demand/sharing/share-bonus/depth-cap without chain rule", () => {
    const extDogma: NativePluginBundle = {
      manifest: {
        id: "extDogma",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        store: [{ id: "trace", scope: "shared", visibility: "all", initial: [] }],
        ops: [
          { id: "extRig", handler: "opRig" },
          { id: "extTrace", handler: "opTrace" },
        ],
        actions: [{ id: "extRigAct", handler: "actRig", validate: "allow" }],
        hooks: [
          { id: "extDogma.buildFrames", point: "dogmaBuildFrames", handler: "onBuildFrames" },
          { id: "extDogma.beforeShare", point: "beforeSharingEligibility", handler: "onBeforeShare" },
        ],
      },
      cards: [
        // Launcher card: checks SDK reads (isMyTurn, maxAge, hasOp, hasQuery, flipCoin) and launches superExecute or selfExecute.
        makeCard({
          id: "ED1",
          set: "extDogma",
          age: 2,
          color: "blue",
          featuredIcon: "castle",
          slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "castle" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        // Target of superExecute: 1 demand (crown) + 1 non-demand (crown) so bob shares or gets demanded.
        makeCard({
          id: "ED2",
          set: "extDogma",
          age: 2,
          color: "yellow",
          featuredIcon: "crown",
          slots: { topLeft: "hex", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "crown" },
          effects: [
            { ordinal: 0, kind: "demand" },
            { ordinal: 1, kind: "non_demand" },
          ],
        }),
        // Target of selfExecute: has ordinal 0 (non_demand) and ordinal 1 (echo, injected via dogmaBuildFrames mode === "selfExecute").
        makeCard({
          id: "ED3",
          set: "extDogma",
          age: 2,
          color: "purple",
          featuredIcon: "bulb",
          effects: [
            { ordinal: 0, kind: "non_demand" },
            { ordinal: 1, kind: "echo" },
          ],
        }),
        // Launcher for selfExecute test (3 leaves so bob does not share).
        makeCard({
          id: "ED4",
          set: "extDogma",
          age: 2,
          color: "green",
          featuredIcon: "leaf",
          slots: { topLeft: "leaf", bottomLeft: "leaf", bottomCenter: "leaf", bottomRight: "leaf" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        // Nested superExecute launcher to test depth cap (ED6 -> superExecute ED1 -> superExecute ED2).
        makeCard({
          id: "ED6",
          set: "extDogma",
          age: 2,
          color: "red",
          featuredIcon: "factory",
          slots: { topLeft: "factory", bottomLeft: "factory", bottomCenter: "factory", bottomRight: "factory" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        // Cross-seat superExecute launcher: alice triggers superExecute(bob, ED2); also checks countColorsWithIcon("hex") === 0.
        makeCard({
          id: "ED7",
          set: "extDogma",
          age: 2,
          color: "purple",
          featuredIcon: "clock",
          slots: { topLeft: "clock", bottomLeft: "clock", bottomCenter: "clock", bottomRight: "clock" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
        // Card with crowns for bob so bob shares ED2 in superExecute.
        makeCard({
          id: "ED5",
          set: "extDogma",
          age: 2,
          color: "red",
          featuredIcon: "crown",
          slots: { topLeft: "crown", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "crown" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
        }),
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opRig(ctx: OpCtx, args: { seat: Seat; card: CardId }) {
          const c = ctx.card(args.card) as unknown as CardData;
          ctx.spawn(args.card, Z.board(args.seat, c.color));
        },
        opTrace(ctx: OpCtx, args: { entry: string }) {
          ctx.setStore("trace", [...ctx.store<string[]>("trace"), args.entry]);
        },
        actRig(ctx: Ctx, args: { seat: Seat; card: CardId }) {
          ctx.op("extRig", args);
        },
        onBeforeShare(
          _ctx: Ctx,
          { input, value }: { input: { card: CardId }; value: { mine: number; opponents: Array<{ seat: Seat; icons: number }> } },
        ) {
          // Prove beforeSharingEligibility fires for superExecute on ED2.
          if (input.card === "ED2") return { ...value };
          return value;
        },
        onBuildFrames(
          _ctx: Ctx,
          {
            input,
            value,
          }: {
            input: { card: CardId; seat: Seat; scopeId: number; mode?: string };
            value: DogmaFrame[];
          },
        ) {
          // Inject ED3's echo frame (ordinal 1) specifically when routed via selfExecute.
          if (input.card === "ED3" && input.mode === "selfExecute") {
            return [
              ...value,
              {
                scope: input.scopeId,
                card: "ED3",
                ordinal: 1,
                actor: input.seat,
                activator: input.seat,
                demand: false,
                sharing: false,
              },
            ];
          }
          return value;
        },
        "card.ED1.0": effectHandler((c: CardCtx) => {
          const coin = c.flipCoin();
          c.op("extTrace", {
            entry: `ED1:${c.me}:turn_${c.isMyTurn()}:max_${c.maxAge()}:hasOp_${c.hasOp("flipCoin")}:hasQ_${c.hasQuery("base.config")}:coin_${typeof coin}`,
          });
          if (c.isMyTurn()) c.superExecute(c.me, "ED2");
        }),
        "card.ED2.0": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED2_demand:${c.me}` });
        }),
        "card.ED2.1": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED2_non_demand:${c.me}` });
        }),
        "card.ED3.0": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED3_non_demand:${c.me}` });
        }),
        "card.ED3.1": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED3_echo_via_buildFrames:${c.me}` });
        }),
        "card.ED4.0": effectHandler((c: CardCtx) => {
          c.selfExecute(c.me, "ED3");
        }),
        "card.ED5.0": effectHandler(() => {}),
        "card.ED6.0": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED6:${c.me}` });
          c.superExecute(c.me, "ED1");
        }),
        "card.ED7.0": effectHandler((c: CardCtx) => {
          c.op("extTrace", { entry: `ED7_hex_${c.countColorsWithIcon(c.me, "hex")}` });
          c.superExecute("bob", "ED2");
        }),
      },
    };

    const rs = loadRuleset([basePlugin(), extDogma], { match: HOST_FIRST });

    // 1. superExecute when bob has >= crowns (ED5): bob shares ED2.1, triggering share bonus draw for alice, zero chain achievements!
    let mShare = reachPlaying(rs, 41);
    mShare = submit(rs, mShare, { type: "extRigAct", seat: "alice", card: "ED1" }).match;
    mShare = submit(rs, mShare, { type: "extRigAct", seat: "bob", card: "ED5" }).match;
    const aliceHandBefore = pileCards(mShare.committed, Z.hand("alice")).length;
    const resShare = submit(rs, mShare, { type: "dogma", seat: "alice", color: "blue" });
    expect(resShare.outcome.status).toBe("committed");
    expect(resShare.match.committed.store.trace).toEqual([
      "ED1:alice:turn_true:max_11:hasOp_true:hasQ_true:coin_boolean",
      "ED2_non_demand:bob",
      "ED2_non_demand:alice",
    ]);
    // Bob mutated state (extTrace) while sharing ED2 -> alice gets the share bonus draw (+1 hand card).
    expect(pileCards(resShare.match.committed, Z.hand("alice")).length).toBe(aliceHandBefore + 1);
    // superExecute does NOT trigger the self-execution Chain Rule (no age-11 achievement awarded).
    expect(pileCards(resShare.match.committed, Z.achievements("alice", 11))).toEqual([]);

    // 2. superExecute when alice has more crowns than bob (alice gets ED5, bob has none): bob gets demanded (ED2.0)!
    let mDemand = reachPlaying(rs, 42);
    mDemand = submit(rs, mDemand, { type: "extRigAct", seat: "alice", card: "ED1" }).match;
    mDemand = submit(rs, mDemand, { type: "extRigAct", seat: "alice", card: "ED5" }).match;
    const resDemand = submit(rs, mDemand, { type: "dogma", seat: "alice", color: "blue" });
    expect(resDemand.outcome.status).toBe("committed");
    expect(resDemand.match.committed.store.trace).toEqual([
      "ED1:alice:turn_true:max_11:hasOp_true:hasQ_true:coin_boolean",
      "ED2_demand:bob",
      "ED2_non_demand:alice",
    ]);

    // 3. selfExecute routes through dogmaBuildFrames (mode: "selfExecute"), running ED3's injected echo ordinal 1 once.
    let mSelf = reachPlaying(rs, 43);
    mSelf = submit(rs, mSelf, { type: "extRigAct", seat: "alice", card: "ED4" }).match;
    const resSelf = submit(rs, mSelf, { type: "dogma", seat: "alice", color: "green" });
    expect(resSelf.outcome.status).toBe("committed");
    expect(resSelf.match.committed.store.trace).toEqual([
      "ED3_non_demand:alice",
      "ED3_echo_via_buildFrames:alice",
    ]);

    // 4. superExecute respects dogma.selfExecuteMaxDepth = 1 (ED6 -> ED1 runs at depth 1; ED1 -> ED2 is blocked),
    // and proves c.isMyTurn() returns false for sharing bob and true for active alice.
    const rsCap = loadRuleset([basePlugin(), extDogma], {
      match: {
        config: {
          base: {
            setup: { firstPlayerRule: "host_first" },
            dogma: { selfExecuteMaxDepth: 1 },
          },
        },
      },
    });
    let mCap = reachPlaying(rsCap, 44);
    mCap = submit(rsCap, mCap, { type: "extRigAct", seat: "alice", card: "ED6" }).match;
    const resCap = submit(rsCap, mCap, { type: "dogma", seat: "alice", color: "red" });
    expect(resCap.outcome.status).toBe("committed");
    expect(resCap.match.committed.store.trace).toEqual([
      "ED6:alice",
      "ED1:bob:turn_false:max_11:hasOp_true:hasQ_true:coin_boolean",
      "ED1:alice:turn_true:max_11:hasOp_true:hasQ_true:coin_boolean",
    ]);

    // 5. Cross-seat superExecute (alice triggers superExecute for bob, and alice shares ED2.1) does NOT bubble
    // anyOpponentShared to alice's outer scope, and countColorsWithIcon("hex") ignores hex slots (returns 0).
    let mCross = reachPlaying(rs, 45);
    mCross = submit(rs, mCross, { type: "extRigAct", seat: "alice", card: "ED7" }).match;
    mCross = submit(rs, mCross, { type: "extRigAct", seat: "alice", card: "ED5" }).match;
    const crossHandBefore = pileCards(mCross.committed, Z.hand("alice")).length;
    const resCross = submit(rs, mCross, { type: "dogma", seat: "alice", color: "purple" });
    expect(resCross.outcome.status).toBe("committed");
    expect(resCross.match.committed.store.trace).toEqual([
      "ED7_hex_0",
      "ED2_non_demand:alice",
      "ED2_non_demand:bob",
    ]);
    // Alice shared inside bob's superExecute, NOT bob sharing inside alice's dogma -> no share bonus draw for alice!
    expect(pileCards(resCross.match.committed, Z.hand("alice")).length).toBe(crossHandBefore);
  });

  test("opExchange returns false when every pulled card resolves to the same pile as its destination", () => {
    const exchangeProbe: NativePluginBundle = {
      manifest: {
        id: "exchangeProbe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        store: [{ id: "lastResult", scope: "shared", visibility: "all", initial: null }],
        ops: [{ id: "saveResult", handler: "opSaveResult" }],
        actions: [{ id: "probeExchange", handler: "actProbeExchange", validate: "allow" }],
      },
      cards: [],
      handlers: {
        allow: () => null,
        opSaveResult(ctx: OpCtx, args: { result: boolean }) {
          ctx.setStore("lastResult", args.result);
        },
        actProbeExchange(ctx: Ctx, args: { seat: Seat }) {
          const hand = ctx.pile(Z.hand(args.seat)).cards;
          const result = ctx.op<boolean>("exchange", {
            a: args.seat,
            zoneA: "hand",
            cardsA: hand,
            b: args.seat,
            zoneB: "hand",
            cardsB: hand,
          });
          ctx.op("saveResult", { result });
        },
      },
    };
    const rs = loadRuleset([basePlugin(), exchangeProbe], {
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });
    const m = reachPlaying(rs, 46);
    expect(pileCards(m.committed, Z.hand("alice")).length).toBeGreaterThan(0);
    const res = submit(rs, m, { type: "probeExchange", seat: "alice" });
    expect(res.outcome.status).toBe("committed");
    expect(res.match.committed.store.lastResult).toBe(false);
  });
});
