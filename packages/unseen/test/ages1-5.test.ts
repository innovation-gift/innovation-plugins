import { describe, expect, test } from "bun:test";
import { Z, type CardData } from "@innovation/card-sdk";
import { basePlugin } from "@innovation/base";
import {
  answer,
  loadRuleset,
  matchLegal,
  pileKey,
  startMatch,
  submit,
  validateAction,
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

interface PendingView {
  readonly seat: Seat;
  readonly prompt: string;
  readonly min: number;
  readonly max: number;
  readonly options: ReadonlyArray<{ readonly id: string; readonly enabled?: boolean }>;
}
import { DEFERRED_UNSEEN_CARDS, mergeUnseenAges } from "../src/card-index.ts";
import { UNSEEN_AGE_FILES, UNSEEN_CARDS } from "../src/cards.ts";
import { UNSEEN_CARD_DATA, unseenPlugin, UZ } from "../src/index.ts";

const SEATS: Seat[] = ["alice", "bob"];
const HOST_FIRST = { config: { base: { setup: { firstPlayerRule: "host_first" } } } };

function pileCards(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function pileSplay(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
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
          for (const color of ["red", "yellow", "green", "blue", "purple"]) {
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
  let { match } = startMatch(rs, { matchId: `ages15-${seed}`, seats, seed });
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
  pickOption?: (pending: PendingView) => string[],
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
      ? pickOption(pending)
      : enabled.slice(0, pending.min > 0 ? pending.min : Math.min(1, pending.max));
    res = answer(rs, cur, pending.seat, selected);
    cur = res.match;
  }
  expect(res.outcome.status).toBe("committed");
  return { match: cur, prompts };
}

describe("Phase B1a — Unseen card index completeness and deferral checks", () => {
  test("scripts and spawns all 115 Unseen cards with empty DEFERRED_UNSEEN_CARDS", () => {
    expect(Object.keys(UNSEEN_CARDS).length).toBe(115);
    expect(DEFERRED_UNSEEN_CARDS.size).toBe(0);
    expect(Object.keys(UNSEEN_CARDS).length + DEFERRED_UNSEEN_CARDS.size).toBe(115);

    const rs = loadRuleset([basePlugin(), unseenPlugin()], { match: HOST_FIRST });
    const { match } = startMatch(rs, { matchId: "b1a-all-spawned", seats: SEATS, seed: 300 });
    const allSpawned = new Set<string>();
    for (const p of Object.values(match.committed.piles)) {
      for (const id of p.cards) allSpawned.add(id);
    }
    expect(allSpawned.has("U091")).toBe(true);
    expect(allSpawned.has("U001")).toBe(true);
    expect(allSpawned.has("U055")).toBe(true);
    expect(allSpawned.has("U071")).toBe(true);
    expect(allSpawned.has("U113")).toBe(true);
  });

  test("mergeUnseenAges rejects unknown cards, wrong age file, wrong effect count, deferred overlap, and missing scripts", () => {
    const cloneAges = () => UNSEEN_AGE_FILES.map((a) => ({ ...a }));

    // Unknown card
    const badUnknown = cloneAges();
    badUnknown[0]!.U999 = [() => {}];
    expect(() => mergeUnseenAges(badUnknown, UNSEEN_CARD_DATA.cards)).toThrow("not an unseen card");

    // Wrong age file (both directions)
    const badLater = cloneAges();
    delete badLater[0]!.U001;
    badLater[1]!.U001 = UNSEEN_CARDS.U001!;
    expect(() => mergeUnseenAges(badLater, UNSEEN_CARD_DATA.cards)).toThrow("scripted in age2.ts");

    const badEarlier = cloneAges();
    delete badEarlier[1]!.U016;
    badEarlier[0]!.U016 = UNSEEN_CARDS.U016!;
    expect(() => mergeUnseenAges(badEarlier, UNSEEN_CARD_DATA.cards)).toThrow("scripted in age1.ts");

    // Wrong effect count (too many / too few)
    const badMany = cloneAges();
    badMany[0]!.U001 = [...UNSEEN_CARDS.U001!, () => {}];
    expect(() => mergeUnseenAges(badMany, UNSEEN_CARD_DATA.cards)).toThrow("effect(s) but");

    const badFew = cloneAges();
    badFew[0]!.U001 = [UNSEEN_CARDS.U001![0]!];
    expect(() => mergeUnseenAges(badFew, UNSEEN_CARD_DATA.cards)).toThrow("effect(s) but");

    // Overlap with deferred (pass synthetic deferred set since all 115 cards are now scripted)
    const overlap = cloneAges();
    expect(() => mergeUnseenAges(overlap, UNSEEN_CARD_DATA.cards, new Set(["U091"]))).toThrow(
      "both scripted and listed in deferred",
    );

    // Missing script (not in deferred)
    const missing = cloneAges();
    delete missing[0]!.U001;
    expect(() => mergeUnseenAges(missing, UNSEEN_CARD_DATA.cards)).toThrow("without a script: U001");
  });
});

describe("Phase B1a — Targeted behavioral tests for Age 1–5 Unseen cards", () => {
  test("U001 (Age 1): claims unseen-confidence when no seat has a top green card", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 301);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U001", to: Z.board("alice", "red") });
    const { match: after } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "red" });
    expect((after.committed.store.specials as Record<string, string[]>).alice).toContain("unseen-confidence");
  });

  test("U016 (Age 2): secret transfer uses index-only choices (zero secret ID leak) and blocks non-demand scoring", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 302);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U016", to: Z.board("alice", "red") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "yellow") }); // castles
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U003", to: UZ.safe("bob") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U020", to: UZ.safe("bob") });

    const { match: after, prompts } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "red" }, (p) => [
      p.options[1]!.id,
    ]);
    // Choice options for bob's safe must be indices "0", "1" — NEVER secret card IDs!
    expect(prompts.length).toBe(1);
    expect(prompts[0]!.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(pileCards(after.committed, Z.pool(2))).toContain("U020");
    expect(pileCards(after.committed, UZ.safe("bob"))).toEqual(["U003"]);
    // Because demand transferred a card, alice did NOT score from hand.
    expect(pileCards(after.committed, Z.score("alice"))).toEqual([]);
  });

  test("U018 (Age 2): exact-1 return returns U018 and draws 3; 2+ returns do not", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    // Case A: bob has 1 non-leaf top card (B001, value 1) and 0 value-1 score cards -> exactly 1 returned!
    let m1 = reachPlaying(rs, 303);
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "move", card: "U018", to: Z.board("alice", "yellow") });
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "green") }); // leaves
    m1 = rig(rs, m1, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("bob", "red") }); // no leaf
    const aliceHandBefore = pileCards(m1.committed, Z.hand("alice")).length;
    const { match: after1 } = autoFinishDogma(rs, m1, { type: "dogma", seat: "alice", color: "yellow" });
    expect(pileCards(after1.committed, Z.board("alice", "yellow"))).toEqual([]); // U018 returned!
    expect(pileCards(after1.committed, Z.hand("alice")).length).toBe(aliceHandBefore + 1); // drew a 3!

    // Case B: bob also has a value-1 card (B002) in score -> 2 cards returned -> U018 stays!
    let m2 = reachPlaying(rs, 304);
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "U018", to: Z.board("alice", "yellow") });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "green") });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("bob", "red") });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.score("bob") });
    const { match: after2 } = autoFinishDogma(rs, m2, { type: "dogma", seat: "alice", color: "yellow" });
    expect(pileCards(after2.committed, Z.board("alice", "yellow"))).toContain("U018");
  });

  test("U022 (Age 2) & U025 (Age 2): exercise visibleCardCount and countVisibleSlotIcon", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 305);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U022", to: Z.board("alice", "blue") });
    // Put 3 purple cards and splay left -> visibleCardCount("alice", "purple") === 3.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.board("alice", "purple") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "purple") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B015", to: Z.board("alice", "purple") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "splay", color: "purple", direction: "left" });
    // Decline splay option, draw+meld value 3.
    const { match: after22 } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "blue" }, () => []);
    const allBoard = ["red", "yellow", "green", "blue", "purple"].flatMap((c) => pileCards(after22.committed, Z.board("alice", c)));
    expect(allBoard.some((id) => id.startsWith("U02") || id.startsWith("U03") || id.startsWith("B02") || id.startsWith("B03"))).toBe(true);

    // U025: splay a bulb color (blue with B010 + B011) left -> safeguards available achievement of value 2!
    let m2 = reachPlaying(rs, 306);
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "U025", to: Z.board("alice", "purple") });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "B010", to: Z.board("alice", "blue") });
    m2 = rig(rs, m2, { type: "rigAct", seat: "alice", op: "move", card: "B011", to: Z.board("alice", "blue") });
    const pool2Before = pileCards(m2.committed, Z.pool(2))[0]!;
    const { match: after25 } = autoFinishDogma(rs, m2, { type: "dogma", seat: "alice", color: "purple" }, () => ["blue"]);
    expect(pileSplay(after25.committed, "alice", "blue")).toBe("left");
    expect(pileCards(after25.committed, UZ.safe("alice"))).toContain(pool2Before);
  });

  test("U028 (Age 3): tucking a non-yellow Unseen card triggers the expansion-card draw-two-3s bonus", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 307);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U028", to: Z.board("alice", "yellow") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U001", to: Z.hand("alice") }); // red Unseen card
    const { match: after } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "yellow" }, (p) =>
      p.prompt.includes("tuck_red") ? ["U001"] : [],
    );
    expect(pileCards(after.committed, Z.board("alice", "red"))).toContain("U001");
    expect(pileCards(after.committed, Z.hand("alice")).length).toBe(2); // drew two 3s!
  });

  test("U040 (Age 4 Blackmail): activator chooses meld + forceOptional self-execution turns optional 'may' into mandatory", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 308);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    // Alice has U040 (factory) + extra factory so bob is demanded.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U040", to: Z.board("alice", "green") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B046", to: Z.board("alice", "red") }); // factories
    // Bob has U003 (Age 1 red: optional return val 1 + optional junk deck 1) in hand, and B001 (value 1) in hand.
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U003", to: Z.hand("bob") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("bob") });

    const { match: after, prompts } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "green" }, (p) => {
      if (p.prompt.includes("choose_meld_revealed")) return ["U003"];
      if (p.prompt.includes("choose_force_self_exec")) return ["U003"];
      // When U003 runs under forceOptional, min must be 1 (cannot decline returning B001!)
      if (p.prompt.includes("return_val_1")) {
        expect(p.min).toBe(1);
        return ["B001"];
      }
      return p.options.slice(0, Math.max(1, p.min)).map((o) => o.id);
    });
    expect(prompts.some((p) => p.prompt.includes("return_val_1"))).toBe(true);
    // U003[1] ("You may junk all cards in the 1 deck") was forced via confirm() auto-yes -> age-1 decks empty!
    expect(pileCards(after.committed, Z.deck(1))).toEqual([]);
    expect(pileCards(after.committed, UZ.deck(1))).toEqual([]);
  });

  test("U045 (Age 4 Legend): self-executes top card BEFORE scoring it and repeats via resumeAfter until >= 9 points", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 309);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U045", to: Z.board("alice", "purple") });
    // Stack 3 blue cards on alice's board (bottom -> top): B010 (1), B031 (4), B041 (5: Optics/Measurement/etc -> use B042 Chemistry Age 5 blue? Use B043 Physics Age 6 blue = 6 pts + B031 Age 4 = 4 pts -> 6 + 4 = 10 >= 9 -> stops before scoring B010!).
    // B011 Writing (Age 1 blue: draw a 2), B020 Calendar (Age 2 blue: if more hand than score draw two 3s), B041 Experimentation (Age 4 blue: draw and meld a 5) -> let's use simple non-choice Age 5/4/1 red/yellow/blue cards:
    // B049 (Age 5 yellow, 5 pts) on top of B039 (Age 4 yellow, 4 pts) on top of U006 (Age 1 yellow, 1 pt)!
    // Put U049 (Age 5 yellow: draws a 5) on top of U049? No, put U049 (Age 5 yellow, 5 pts, draws a 5!) on top of B036 (no, yellow) -> check: U039? Put U049 (5 pts) over U006 (1 pt) over B049? Wait: bottom=B004 (Age 1 yellow), mid=U049 (Age 5 yellow, draws a 5 -> proves selfExecute ran!), top=B036? Let's use B014? No, yellow:
    // Bottom: B004 (Domestication, Age 1 yellow, 1pt)
    // Middle: B038 (Anatomy? red) — U049 (Age 5 yellow, 5 pts, draws a 5!)
    // Top: U049? Can't duplicate U049. Use B005 (Masonry, Age 1 yellow) -> 5 + 4 = 9! Wait: Age 4 yellow = U038 (4 pts), Age 5 yellow = U049 (5 pts)!
    // Put bottom = B004 (1 pt), mid = U049 (5 pts, draws a 5 when self-executed!), top = U049? No, put top = U049 (5 pts) over mid = B036? Wait: B036 is Printing Press (Age 4 blue). What is Age 4 yellow in base? Let's use green:
    // Bottom: B007 (Sailing Age 1 green), mid: B057 (Classification? Age 6 green = 6 pts), top: U049 (yellow)? Keep same color = yellow!
    // Bottom: B004 (Age 1 yellow), mid: B046? No, B046 is red. Put blue stack:
    // Bottom: B010 (Age 1 blue), mid: B042 (Age 5 blue? No, check ages: B041..B045 are Age 4/5): B011 Writing (Age 1 blue: draws a 2), top: B041 (Age 4 blue) -> 4 + 1 = 5 < 9; better: put B051 (Age 5/6) -> let's check B051 color? Even simpler: use U015 (Age 1 purple? non-purple!) -> use red: B001 (Age 1), U001 (Age 1), U046 (Age 5 red, 5 pts), B046 (Age 5 red, 5 pts): 5 + 5 = 10 >= 9 -> stops and leaves B001 on board!
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "red") }); // bottom (1 pt)
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B046", to: Z.board("alice", "red") }); // middle (5 pts)
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U046", to: Z.board("alice", "red") }); // top (5 pts)

    const { match: after } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "purple" }, (p) => {
      if (p.prompt.includes("choose_legend_color")) return ["red"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    // Scored U046 (5) + B046 (5) = 10 >= 9 -> stopped before scoring B001!
    expect(pileCards(after.committed, Z.score("alice"))).toContain("U046");
    expect(pileCards(after.committed, Z.score("alice"))).toContain("B046");
    expect(pileCards(after.committed, Z.board("alice", "red"))).toEqual(["B001"]);
    // Proves U046 self-executed BEFORE being scored: U046[1] safeguarded an Age 5 achievement into alice's safe!
    expect(pileCards(after.committed, UZ.safe("alice")).length).toBeGreaterThanOrEqual(1);
  });

  test("U051 (Age 5): demand transfers secret by index to activator's safe; red+purple splayed right claims unseen-mystery", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 310);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U051", to: Z.board("alice", "green") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.board("alice", "red") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.board("alice", "red") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "splay", color: "red", direction: "right" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B013", to: Z.board("alice", "purple") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B014", to: Z.board("alice", "purple") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "splay", color: "purple", direction: "right" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U003", to: UZ.safe("bob") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U004", to: UZ.safe("bob") });

    const { match: after, prompts } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "green" }, (p) => [
      p.options[0]!.id,
    ]);
    expect(prompts[0]!.options.map((o) => o.id)).toEqual(["0", "1"]);
    expect(pileCards(after.committed, UZ.safe("alice"))).toEqual(["U003"]);
    expect(pileCards(after.committed, UZ.safe("bob"))).toEqual(["U004"]);
    expect((after.committed.store.specials as Record<string, string[]>).alice).toContain("unseen-mystery");
  });

  test("U040 forceOptional forces Base inline-confirm cards (B088 Ecology) and does not force choices for other seats", async () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m = reachPlaying(rs, 311);
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "bob" });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U040", to: Z.board("alice", "green") });
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B046", to: Z.board("alice", "red") }); // factories
    // Put B088 (Ecology: effect 1 is confirm("junk10")) in bob's hand so U040 melds and force-self-executes B088!
    m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B088", to: Z.hand("bob") });
    expect(pileCards(m.committed, Z.deck(10)).length).toBeGreaterThan(0);

    const { match: after, prompts } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "green" });
    // B088's junk10 confirm must have auto-confirmed "yes" without prompting bob!
    expect(prompts.some((p) => p.prompt.includes("junk10"))).toBe(false);
    expect(pileCards(after.committed, Z.deck(10))).toEqual([]);

    // Seat-scoping check: under forceOptional, an optional choice addressed to another seat stays min: 0.
    const { effectHandler } = await import("@innovation/card-sdk");
    const otherSeatPlugin: NativePluginBundle = {
      manifest: {
        id: "otherSeat",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "unseen"],
        ops: [{ id: "spawnOs1", handler: "opSpawn" }],
        actions: [{ id: "rigOther", handler: "actRig", validate: "allow" }],
      },
      cards: [
        {
          id: "OS1",
          set: "otherSeat",
          age: 1,
          value: 1,
          color: "blue",
          featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "hex", bottomMiddle: "bulb", bottomRight: "bulb" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
          alphaRank: 9998,
          order: 1,
        },
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opSpawn(ctx: OpCtx) {
          ctx.spawn("OS1", Z.hand("bob"));
        },
        actRig(ctx: Ctx) {
          ctx.op("rigMove", { card: "U040", to: Z.board("alice", "green") });
          ctx.op("rigMove", { card: "B046", to: Z.board("alice", "red") });
          for (const id of [...ctx.pile(Z.hand("bob")).cards]) {
            const card = ctx.card(id) as unknown as CardData;
            ctx.op("rigMove", { card: id, to: card.set === "unseen" ? UZ.deck(card.age) : Z.deck(card.age) });
          }
          ctx.op("spawnOs1", {});
        },
        "card.OS1.0": effectHandler((c) => {
          const opp = c.opponents(c.me)[0]!;
          c.chooseOptions({ seat: opp, prompt: "opp_opt", options: [{ id: "a" }, { id: "b" }], min: 0, max: 1 });
        }),
      },
    };
    const rsSeat = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin(), otherSeatPlugin], { match: HOST_FIRST });
    let mSeat = reachPlaying(rsSeat, 317);
    mSeat = rig(rsSeat, mSeat, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    mSeat = rig(rsSeat, mSeat, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    mSeat = rig(rsSeat, mSeat, { type: "rigOther", seat: "alice" });
    const { prompts: seatPrompts } = autoFinishDogma(rsSeat, mSeat, { type: "dogma", seat: "alice", color: "green" }, (p) =>
      p.prompt.includes("opp_opt") ? [] : p.options.slice(0, Math.max(1, p.min)).map((o) => o.id),
    );
    const oppPrompt = seatPrompts.find((p) => p.prompt.includes("opp_opt"));
    expect(oppPrompt).toBeDefined();
    expect(oppPrompt!.seat).toBe("alice");
    expect(oppPrompt!.min).toBe(0);
  });

  test("U035 offers all 5 colors (including empty), U030 respects unseen.draw.deckOrder, U055 allows 1-card unsplayed piles, and slotDrawSelectDeck preserves 3rd expansions", () => {
    // 1. U035 offers all 5 colors even when only purple is occupied; picking an empty color ("red") leaves purple intact.
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    let m35 = reachPlaying(rs, 312);
    m35 = rig(rs, m35, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m35 = rig(rs, m35, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m35 = rig(rs, m35, { type: "rigAct", seat: "alice", op: "move", card: "U035", to: Z.board("alice", "purple") });
    const { match: after35, prompts: p35 } = autoFinishDogma(rs, m35, { type: "dogma", seat: "alice", color: "purple" }, (p) =>
      p.prompt.includes("board_to_hand_color") ? ["red"] : [],
    );
    expect(p35[0]!.options.map((o) => o.id)).toEqual(["red", "blue", "green", "yellow", "purple"]);
    expect(pileCards(after35.committed, Z.board("alice", "purple"))).toContain("U035");

    // 2. U030 empty-safe fallback follows unseen.draw.deckOrder ("unseen_first" -> Unseen 4; "base_first" -> Base 4).
    let m30u = reachPlaying(rs, 313);
    m30u = rig(rs, m30u, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m30u = rig(rs, m30u, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m30u = rig(rs, m30u, { type: "rigAct", seat: "alice", op: "move", card: "U030", to: Z.board("alice", "green") });
    const { match: after30u } = autoFinishDogma(rs, m30u, { type: "dogma", seat: "alice", color: "green" });
    expect(pileCards(after30u.committed, UZ.safe("alice"))[0]!.startsWith("U")).toBe(true);

    const rsBaseFirst = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], {
      match: {
        config: {
          base: { setup: { firstPlayerRule: "host_first" } },
          unseen: { draw: { deckOrder: "base_first" } },
        },
      },
    });
    let m30b = reachPlaying(rsBaseFirst, 314);
    m30b = rig(rsBaseFirst, m30b, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m30b = rig(rsBaseFirst, m30b, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m30b = rig(rsBaseFirst, m30b, { type: "rigAct", seat: "alice", op: "move", card: "U030", to: Z.board("alice", "green") });
    const { match: after30b } = autoFinishDogma(rsBaseFirst, m30b, { type: "dogma", seat: "alice", color: "green" });
    expect(pileCards(after30b.committed, UZ.safe("alice"))[0]!.startsWith("B")).toBe(true);

    // 3. U055 allows a 1-card unsplayed non-purple pile (U049, yellow: draws a 5) and self-executes its top card.
    let m55 = reachPlaying(rs, 315);
    m55 = rig(rs, m55, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m55 = rig(rs, m55, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m55 = rig(rs, m55, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m55 = rig(rs, m55, { type: "rigAct", seat: "alice", op: "move", card: "U055", to: Z.board("alice", "purple") });
    m55 = rig(rs, m55, { type: "rigAct", seat: "alice", op: "move", card: "U049", to: Z.board("alice", "yellow") }); // 1-card unsplayed yellow!
    const { match: after55 } = autoFinishDogma(rs, m55, { type: "dogma", seat: "alice", color: "purple" });
    // U049 self-executed and drew a 5 into alice's hand!
    expect(pileCards(after55.committed, Z.hand("alice")).length).toBe(1);

    // 4. slotDrawSelectDeck falls through to a 3rd expansion's deck registered via base.decksForAge when base & unseen age-4 decks are empty.
    const thirdExt: NativePluginBundle = {
      manifest: {
        id: "third",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base"],
        zones: [{ id: "thirdDeck", owner: "shared", keyed: true, cards: "none", count: "all" }],
        ops: [{ id: "thirdPrepare", handler: "opPrepare" }],
        hooks: [{ id: "third.supply", point: "prepareSupply", handler: "onSupply" }],
        modifiers: [{ id: "third.decksForAge", query: "base.decksForAge", handler: "modDecks" }],
        actions: [{ id: "thirdDraw", handler: "actDraw", validate: "allow" }],
      },
      cards: [
        {
          id: "T040",
          set: "third",
          age: 4,
          value: 4,
          color: "blue",
          featuredIcon: "bulb",
          slots: { topLeft: "bulb", bottomLeft: "hex", bottomMiddle: "bulb", bottomRight: "bulb" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
          alphaRank: 9999,
          order: 1,
        },
      ] as unknown as NativePluginBundle["cards"],
      handlers: {
        allow: () => null,
        opPrepare(ctx: OpCtx) {
          ctx.spawn("T040", { zone: "thirdDeck", key: "4" });
        },
        onSupply(ctx: Ctx) {
          ctx.op("thirdPrepare", {});
        },
        modDecks(_ctx: Ctx, { input, value }: { input: { age: number; set?: string }; value: PileRef[] }): PileRef[] {
          if (input.set !== undefined && input.set !== "third") return value;
          return [...value, { zone: "thirdDeck", key: String(input.age) }];
        },
        actDraw(ctx: Ctx, args: { seat: Seat }) {
          ctx.op("junkDeck", { age: 4, set: "base" });
          ctx.op("junkDeck", { age: 4, set: "unseen" });
          ctx.op("draw", { seat: args.seat, age: 4, purpose: "draw" });
        },
      },
    };
    const rs3 = loadRuleset([basePlugin(), unseenPlugin(), thirdExt], { match: HOST_FIRST });
    let m3 = reachPlaying(rs3, 316);
    m3 = rig(rs3, m3, { type: "thirdDraw", seat: "alice" });
    expect(pileCards(m3.committed, Z.hand("alice"))).toContain("T040");
  });

  test("U013, U011, U033, and U042 preserve ordered: true prompts even when candidate count equals required count", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });

    // U013 with exactly 2 red cards in hand (B001 age 1, B037 age 4): second tucked card lands on bottom -> sets drawAndSafeguard age!
    const runU013 = (order: [CardId, CardId]) => {
      let m = reachPlaying(rs, 320);
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "U013", to: Z.board("alice", "purple") });
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") });
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: "B037", to: Z.hand("alice") });
      return autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: "purple" }, (p) => {
        expect(p.prompt).toContain("tuck_two_same");
        return order;
      });
    };

    const res4 = runU013(["B001", "B037"]); // B037 tucked second -> bottom of red -> safeguards an Age 4 secret!
    expect(res4.prompts.length).toBe(1);
    expect(pileCards(res4.match.committed, Z.board("alice", "red"))).toEqual(["B037", "B001"]);
    const sec4 = pileCards(res4.match.committed, UZ.safe("alice"))[0]!;
    expect((rs.cards.get(sec4) as unknown as CardData).age).toBe(4);

    const res1 = runU013(["B037", "B001"]); // B001 tucked second -> bottom of red -> safeguards an Age 1 secret!
    expect(res1.prompts.length).toBe(1);
    expect(pileCards(res1.match.committed, Z.board("alice", "red"))).toEqual(["B001", "B037"]);
    const sec1 = pileCards(res1.match.committed, UZ.safe("alice"))[0]!;
    expect((rs.cards.get(sec1) as unknown as CardData).age).toBe(1);

    // U011 with exactly 2 Age-1 Base cards in hand prompts ordered: true and places them at deck bottom in chosen order.
    let m11 = reachPlaying(rs, 321);
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "alice" });
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "clearBoard", targetSeat: "bob" });
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "clearHand", targetSeat: "alice" });
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "move", card: "U011", to: Z.board("alice", "blue") });
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "move", card: "B001", to: Z.hand("alice") });
    m11 = rig(rs, m11, { type: "rigAct", seat: "alice", op: "move", card: "B002", to: Z.hand("alice") });
    const { match: after11, prompts: p11 } = autoFinishDogma(rs, m11, { type: "dogma", seat: "alice", color: "blue" }, () => [
      "B002",
      "B001",
    ]);
    expect(p11.some((p) => p.prompt.includes("return_two"))).toBe(true);
    // B002 returned first to bottom (idx 0), then B001 returned to bottom (idx 0) -> bottom two are ["B001", "B002"].
    expect(pileCards(after11.committed, Z.deck(1)).slice(0, 2)).toEqual(["B001", "B002"]);
  });
});

describe("Phase B1a — All 55 Age 1–5 Unseen cards dogma smoke & seeded multi-set play", () => {
  test("every Age 1–5 Unseen card (U001–U055) executes cleanly via dogma without faults", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), rigPlugin()], { match: HOST_FIRST });
    const age1To5 = UNSEEN_CARD_DATA.cards.filter((c) => c.age >= 1 && c.age <= 5);
    expect(age1To5.length).toBe(55);

    for (let i = 0; i < age1To5.length; i++) {
      const card = age1To5[i]!;
      let m = reachPlaying(rs, 400 + i);
      m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: card.id, to: Z.board("alice", card.color) });
      // Seed a secret for both seats so secret-manipulating cards exercise non-empty safe branches too.
      const sA = pileCards(m.committed, UZ.deck(4))[0];
      const sB = pileCards(m.committed, UZ.deck(4))[1];
      if (sA) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: sA, to: UZ.safe("alice") });
      if (sB) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: sB, to: UZ.safe("bob") });
      // Seed a score card for both seats.
      const scA = pileCards(m.committed, Z.deck(2))[0];
      const scB = pileCards(m.committed, Z.deck(2))[1];
      if (scA) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: scA, to: Z.score("alice") });
      if (scB) m = rig(rs, m, { type: "rigAct", seat: "alice", op: "move", card: scB, to: Z.score("bob") });

      const { match: after } = autoFinishDogma(rs, m, { type: "dogma", seat: "alice", color: card.color });
      expect(after.open).toBeNull();
    }
  });

  test("4 seeded [base, unseen] random-legal games run with zero faults, zero UNIMPLEMENTED_CARD, and validateAction parity", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin()]);
    for (const seed of [501, 502, 503, 504]) {
      let { match } = startMatch(rs, { matchId: `b1a-rand-${seed}`, seats: SEATS, seed });
      let rng = seed >>> 0;
      const next = (n: number) => {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        return rng % n;
      };
      let unseenPlayed = 0;
      for (let step = 0; step < 300 && !match.committed.status.finished; step++) {
        if (match.open) {
          const p = match.open.pending;
          const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
          const count = p.min === p.max ? p.min : p.min + next(p.max - p.min + 1);
          const selected = enabled.slice(0, Math.min(count, enabled.length));
          const res = answer(rs, match, p.seat, selected);
          expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
          match = res.match;
          continue;
        }
        const actions: Action[] = [];
        for (const seat of SEATS) {
          for (const a of matchLegal(rs, match, seat)) actions.push(a as Action);
        }
        expect(actions.length).toBeGreaterThan(0);
        const chosen = actions[next(actions.length)]!;
        expect(validateAction(rs, match, chosen)).toEqual({ ok: true });
        if ("card" in chosen && typeof chosen.card === "string" && chosen.card.startsWith("U")) unseenPlayed++;
        const res = submit(rs, match, chosen);
        expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
        match = res.match;
      }
      expect(unseenPlayed).toBeGreaterThan(0);
    }
  });
});
