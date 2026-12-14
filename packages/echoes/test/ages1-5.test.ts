import { describe, expect, test } from "bun:test";
import { basePlugin } from "@innovation/base";
import { effectHandler, Z, type Splay, type TurnState } from "@innovation/card-sdk";
import {
  answer,
  loadRuleset,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  type CardId,
  type KernelState,
  type MatchRecord,
  type NativePluginBundle,
  type PileRef,
  type Ruleset,
  type Seat,
  type Visibility,
} from "@innovation/engine";
import { ECHOES_CARD_DATA, echoesPlugin, EZ } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Shared test utilities & independent ground-truth leak oracle
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];
type PendingChoice = NonNullable<MatchRecord["open"]>["pending"];

function cloneState(m: MatchRecord): KernelState {
  return structuredClone(m.committed) as KernelState;
}

function removeEverywhere(state: KernelState, card: CardId): void {
  for (const pile of Object.values(state.piles)) {
    const idx = pile.cards.indexOf(card);
    if (idx !== -1) pile.cards.splice(idx, 1);
  }
}

function ensurePile(
  state: KernelState,
  ref: PileRef,
): { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } {
  const key = pileKey(ref);
  let pile = state.piles[key] as { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } | undefined;
  if (!pile) {
    pile = { ref, cards: [], attrs: ref.zone === "board" ? { splay: "none" } : {} };
    state.piles[key] = pile as KernelState["piles"][string];
  }
  return pile;
}

function place(state: KernelState, card: CardId, ref: PileRef, at: "top" | "bottom" = "top"): void {
  removeEverywhere(state, card);
  const pile = ensurePile(state, ref);
  if (at === "bottom") pile.cards.unshift(card);
  else pile.cards.push(card);
}

function clearPile(state: KernelState, ref: PileRef, toDeck = true): void {
  const pile = ensurePile(state, ref);
  const cards = [...pile.cards];
  pile.cards.length = 0;
  if (!toDeck) return;
  for (const id of cards) {
    const isEchoes = id.startsWith("E");
    const num = Number(id.slice(1));
    const age = num <= 15 ? 1 : Math.min(11, Math.floor((num - 16) / 10) + 2);
    const dest = isEchoes ? EZ.deck(age) : Z.deck(age);
    ensurePile(state, dest).cards.unshift(id);
  }
}

function setSplay(state: KernelState, seat: Seat, color: string, splay: Splay): void {
  ensurePile(state, Z.board(seat, color)).attrs.splay = splay;
}

function setTurn(state: KernelState, patch: Partial<TurnState>): void {
  const prev = state.store.turn as unknown as TurnState;
  state.store.turn = { ...prev, ...patch } as unknown as KernelState["store"][string];
}

function cardsOf(state: KernelState, ref: PileRef): CardId[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}

function splayOf(state: KernelState, seat: Seat, color: string): string {
  return String(state.piles[pileKey(Z.board(seat, color))]?.attrs?.splay ?? "none");
}

function outcomeEvents(outcome: { status: string; events?: readonly AnyKEvent[] }): readonly AnyKEvent[] {
  return outcome.events ?? [];
}

function playingMatch(
  rs: Ruleset,
  seats: Seat[] = ["alice", "bob"],
  seed = 101,
): { state: KernelState; wrap: (s: KernelState) => MatchRecord } {
  const { match } = startMatch(rs, { matchId: `echoes-b2b-${seed}`, seats, seed });
  const state = cloneState(match);
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  for (const seat of seats) clearPile(state, Z.hand(seat));
  return { state, wrap: (s) => ({ committed: s, open: null }) };
}

function drive(
  rs: Ruleset,
  initial: ReturnType<typeof submit>,
  chooser: (pending: PendingChoice, step: number) => string[] = (p) => {
    const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
    if (p.min > 0) return enabled.slice(0, p.min);
    return enabled.slice(0, Math.min(1, p.max));
  },
  oracle?: ForecastLeakOracle,
): { match: MatchRecord; events: AnyKEvent[]; prompts: PendingChoice[] } {
  let res = initial;
  const prompts: PendingChoice[] = [];
  let step = 0;
  while (res.outcome.status === "pending") {
    const pending = res.match.open!.pending;
    prompts.push(pending);
    oracle?.assertClean(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome), `${pending.prompt}#${step}`);
    const picked = chooser(pending, step++);
    res = answer(rs, res.match, pending.seat, picked);
    if (step > 80) throw new Error(`drive exceeded 80 steps (last prompt=${pending.prompt})`);
  }
  expect(res.outcome.status).toBe("committed");
  const committedEvents = [...outcomeEvents(res.outcome)];
  oracle?.assertClean(res.match.committed, res.match, committedEvents, "committed");
  return { match: res.match, events: committedEvents, prompts };
}

/** Runs a card via Meld action -> echoes.promote -> foreseenDogma so `c.isForeseen === true`. */
function submitForeseen(
  rs: Ruleset,
  state: KernelState,
  seat: Seat,
  cardId: CardId,
  triggerCard: CardId = "B096",
): ReturnType<typeof submit> {
  place(state, cardId, EZ.forecast(seat));
  place(state, triggerCard, Z.hand(seat));
  return submit(rs, { committed: state, open: null }, { type: "meld", seat, card: triggerCard });
}

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectStrings(v, out);
    }
  }
  return out;
}

class ForecastLeakOracle {
  readonly viewers: ReadonlyArray<Seat | null>;
  readonly allCardIds: ReadonlySet<string>;
  readonly everKnown = new Map<Seat | null, Set<CardId>>();

  constructor(
    readonly ruleset: Ruleset,
    seats: readonly Seat[],
  ) {
    this.viewers = [...seats, null];
    this.allCardIds = new Set(ruleset.cards.keys());
    for (const v of this.viewers) this.everKnown.set(v, new Set());
  }

  observeState(state: KernelState): void {
    for (const pile of Object.values(state.piles)) {
      const zone = this.ruleset.zones.get(pile.ref.zone);
      if (!zone) continue;
      for (const viewer of this.viewers) {
        if (staticCanSee(zone.cards, viewer, pile.ref.seat)) {
          const known = this.everKnown.get(viewer)!;
          for (const card of pile.cards) known.add(card);
        }
      }
    }
  }

  observeEvents(events: readonly AnyKEvent[]): void {
    for (const ev of events) {
      if (ev.type === "reveal" || ev.type === "move") {
        for (const viewer of this.viewers) {
          if (
            ev.visibleTo === "all" ||
            (Array.isArray(ev.visibleTo) && viewer !== null && ev.visibleTo.includes(viewer))
          ) {
            this.everKnown.get(viewer)!.add(ev.card);
          }
        }
      }
    }
  }

  assertClean(state: KernelState, match: MatchRecord, events: readonly AnyKEvent[], context: string): void {
    this.observeState(state);
    this.observeEvents(events);
    for (const viewer of this.viewers) {
      const view = matchView(this.ruleset, match, viewer);
      const known = this.everKnown.get(viewer)!;
      for (const s of collectStrings(view)) {
        if (this.allCardIds.has(s) && !known.has(s)) {
          throw new Error(`LEAK (${context}): view exposed unknown card ${s} to viewer=${String(viewer)}`);
        }
      }
      for (const ev of events) {
        const red = redactEvent(ev, viewer);
        if (!red) continue;
        for (const s of collectStrings(red)) {
          if (this.allCardIds.has(s) && !known.has(s)) {
            throw new Error(`LEAK (${context}): event exposed unknown card ${s} to viewer=${String(viewer)}`);
          }
        }
      }
    }
  }
}

const rs = loadRuleset([basePlugin(), echoesPlugin()], {
  match: { config: { echoes: { draw: { deckOrder: "echoes_first" } } } },
});

// ---------------------------------------------------------------------------
// 1. All-55 Ages 1–5 Smoke Test (dogma + foreseen dogma)
// ---------------------------------------------------------------------------

describe("Phase B2b — All-55 Ages 1-5 Echoes smoke test", () => {
  const ages1To5 = ECHOES_CARD_DATA.cards.filter((c) => c.age >= 1 && c.age <= 5);
  const foreseenIds = new Set([
    "E007",
    "E008",
    "E010",
    "E013",
    "E019",
    "E023",
    "E024",
    "E025",
    "E027",
    "E029",
    "E031",
    "E032",
    "E036",
    "E037",
    "E040",
    "E041",
    "E046",
    "E047",
    "E048",
    "E053",
  ]);

  test("executes all 55 Ages 1-5 cards via dogma (and foreseen dogma for foreseen cards) without faults", () => {
    expect(ages1To5).toHaveLength(55);

    for (const card of ages1To5) {
      const { state, wrap } = playingMatch(rs, ["alice", "bob"], 200 + card.order);
      // Populate representative board, hand, score, forecast for both players so branches engage.
      place(state, card.id, Z.board("alice", card.color));
      place(state, "B001", Z.hand("alice"));
      place(state, "B004", Z.hand("alice"));
      place(state, "B010", Z.hand("alice"));
      place(state, "B002", Z.score("alice"));
      place(state, "B016", Z.score("alice"));
      place(state, "B003", Z.board("bob", "red"));
      place(state, "B018", Z.board("bob", "yellow"));
      place(state, "B020", Z.board("bob", "green"));
      place(state, "B005", Z.hand("bob"));
      place(state, "B006", Z.score("bob"));
      place(state, "B017", EZ.forecast("bob"));

      const init = submit(rs, wrap(state), { type: "dogma", seat: "alice", color: card.color });
      const { match } = drive(rs, init, (p) => {
        const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
        if (p.prompt.endsWith(".repeat_tuning_fork")) return ["no"];
        return p.min > 0 ? enabled.slice(0, p.min) : enabled.slice(0, Math.min(1, p.max));
      });
      expect(match.open).toBeNull();

      if (foreseenIds.has(card.id)) {
        const gF = playingMatch(rs, ["alice", "bob"], 400 + card.order);
        place(gF.state, "B001", Z.hand("alice"));
        place(gF.state, "B004", Z.hand("alice"));
        place(gF.state, "B002", Z.score("alice"));
        place(gF.state, "B003", Z.board("bob", "red"));
        place(gF.state, "B018", Z.board("bob", "yellow"));
        place(gF.state, "B005", Z.hand("bob"));
        place(gF.state, "B017", EZ.forecast("bob"));

        const initF = submitForeseen(rs, gF.state, "alice", card.id);
        const { match: mF } = drive(rs, initF, (p) => {
          if (p.prompt === "echoes.promote") return [card.id];
          if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
          const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
          return p.min > 0 ? enabled.slice(0, p.min) : enabled.slice(0, Math.min(1, p.max));
        });
        expect(mF.open).toBeNull();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Age 1 Targeted Tests (E002–E009, E011–E015)
// ---------------------------------------------------------------------------

describe("Phase B2b — Age 1 Echoes cards", () => {
  test("E002 Candles: echo draws 3 when lowest/tied score; demand reveals & transfers castle/bulb card + draws 1, or reveals hand if none", () => {
    // Case 1: tied score (Alice has 1 from E002's bonus icon; Bob has 1 from B003 in score) -> echo draws 3; Bob has B001 (castle/bulb) -> reveals & transfers to Alice, Bob draws 1.
    const g1 = playingMatch(rs);
    place(g1.state, "E002", Z.board("alice", "red"));
    place(g1.state, "B012", Z.board("alice", "blue")); // 2 bulbs so Alice > Bob on bulbs
    place(g1.state, "B003", Z.score("bob")); // 1 point so Bob ties Alice's bonus-1 score
    place(g1.state, "B001", Z.hand("bob")); // has castle & bulb
    place(g1.state, "B004", Z.hand("bob")); // leaf only
    place(g1.state, "B026", Z.deck(3), "top");
    place(g1.state, "E026", EZ.deck(3), "top");
    place(g1.state, "B002", EZ.deck(1), "top");

    const { match: m1, events: ev1 } = drive(rs, submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "red" }));
    // Alice got echo draw(3) = E026 plus transferred B001.
    expect(cardsOf(m1.committed, Z.hand("alice"))).toContain("E026");
    expect(cardsOf(m1.committed, Z.hand("alice"))).toContain("B001");
    // B001 was explicitly revealed before transfer.
    expect(ev1.some((e) => e.type === "reveal" && e.card === "B001")).toBe(true);
    // Bob drew a 1 (B002) and still has B004.
    expect(cardsOf(m1.committed, Z.hand("bob"))).toContain("B002");
    expect(cardsOf(m1.committed, Z.hand("bob"))).toContain("B004");

    // Case 2: Bob has strictly fewer points (0 < Alice's 10) -> echo does NOT draw 3; Bob has no castle/bulb -> reveals entire hand.
    const g2 = playingMatch(rs);
    place(g2.state, "E002", Z.board("alice", "red"));
    place(g2.state, "B012", Z.board("alice", "blue"));
    place(g2.state, "B096", Z.score("alice")); // 10 points
    place(g2.state, "B004", Z.hand("bob")); // leaf only
    place(g2.state, "B007", Z.hand("bob")); // crown/leaf only

    const { match: m2, events: ev2 } = drive(rs, submit(rs, g2.wrap(g2.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m2.committed, Z.hand("alice"))).toEqual([]);
    expect(cardsOf(m2.committed, Z.hand("bob"))).toEqual(["B004", "B007"]);
    expect(ev2.some((e) => e.type === "reveal" && e.card === "B004")).toBe(true);
    expect(ev2.some((e) => e.type === "reveal" && e.card === "B007")).toBe(true);
  });

  test("E003 Plumbing: echo scores bottom blue card; junks all Age 1 decks", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E003", Z.board("alice", "red"));
    place(state, "B010", Z.board("alice", "blue")); // bottom
    place(state, "B011", Z.board("alice", "blue")); // top

    const { match } = drive(rs, submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(match.committed, Z.score("alice"))).toContain("B010");
    expect(cardsOf(match.committed, Z.board("alice", "blue"))).toEqual(["B011"]);
    expect(cardsOf(match.committed, Z.deck(1))).toEqual([]);
    expect(cardsOf(match.committed, EZ.deck(1))).toEqual([]);
  });

  test("E004 Chopsticks: echo optional foreshadow 1; junk deck 1 -> achieve highest junk card by set selection", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E004", Z.board("alice", "yellow"));
    place(state, "B036", Z.board("alice", "red")); // top age 4
    place(state, "B096", Z.score("alice")); // 10
    place(state, "B097", Z.score("alice")); // 10 -> score 20 >= cost(4)=20
    place(state, "B037", Z.junk(4)); // base age 4 in junk
    place(state, "E036", Z.junk(4)); // echoes age 4 in junk -> multi-set tie at highest value 4!

    const { match, prompts } = drive(
      rs,
      submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E004.echo_foreshadow_1") return ["yes"];
        if (p.prompt === "E004.junk_deck_1") return ["yes"];
        if (p.prompt === "E004.achieve_junk_set") return ["echoes"];
        return [p.options[0]!.id];
      },
    );
    const setPrompt = prompts.find((p) => p.prompt === "E004.achieve_junk_set");
    expect(setPrompt?.options.map((o) => o.id)).toEqual(["base", "echoes"]);
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toHaveLength(1);
    expect(cardsOf(match.committed, Z.deck(1))).toEqual([]);
    expect(cardsOf(match.committed, EZ.deck(1))).toEqual([]);
    expect(cardsOf(match.committed, Z.achievements("alice", 4))).toEqual(["E036"]);
  });

  test("E005 Noodles: strictly more 1s in hand draws & scores 2; yellow revealed 1 scores all 1s from hand", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E005", Z.board("alice", "yellow"));
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.hand("alice")); // 2 ones > Bob's 1 one
    place(state, "B016", Z.hand("alice")); // value 2 (stays in hand)
    place(state, "B003", Z.hand("bob")); // 1 one
    place(state, "E016", EZ.deck(2), "top"); // drawn & scored by effect 0
    place(state, "B004", EZ.deck(1), "top"); // yellow 1 drawn & revealed by effect 1

    const { match } = drive(rs, submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "yellow" }));
    expect(cardsOf(match.committed, Z.score("alice"))).toContain("E016");
    expect(cardsOf(match.committed, Z.score("alice"))).toContain("B001");
    expect(cardsOf(match.committed, Z.score("alice"))).toContain("B002");
    expect(cardsOf(match.committed, Z.score("alice"))).toContain("B004");
    expect(cardsOf(match.committed, Z.hand("alice"))).toEqual(["B016"]);
  });

  test("E006 Soap: tucks hand cards of chosen color; higher top than opponents lets player achieve eligible hand card", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E006", Z.board("alice", "yellow"));
    place(state, "B016", Z.board("alice", "red")); // top red = 2 (> Bob's 1)
    place(state, "B001", Z.board("bob", "red"));
    place(state, "B002", Z.hand("alice")); // red -> tuck
    place(state, "B003", Z.hand("alice")); // red -> tuck
    place(state, "B018", Z.hand("alice")); // age 2 -> eligible to achieve (score 10 >= 10, maxAge 2)
    place(state, "B096", Z.score("alice")); // 10

    const { match } = drive(
      rs,
      submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E006.choose_color") return ["red"];
        if (p.prompt === "E006.tuck_color") return ["B002", "B003"];
        if (p.prompt === "E006.achieve_hand") return ["B018"];
        return [];
      },
    );
    expect(cardsOf(match.committed, Z.board("alice", "red"))).toEqual(["B003", "B002", "B016"]);
    expect(cardsOf(match.committed, Z.achievements("alice", 2))).toEqual(["B018"]);
  });

  test("E007 Comb: draws/reveals five 1s, returns non-matching, and when foreseen returns all chosen-color cards from all boards", () => {
    const { state } = playingMatch(rs);
    place(state, "B004", Z.board("alice", "yellow"));
    place(state, "B018", Z.board("bob", "yellow")); // no castles so Bob does not share E007
    // Put 5 known 1s on top of echoesDeck(1): 2 yellow + 3 non-yellow
    place(state, "B001", EZ.deck(1), "top"); // red
    place(state, "B007", EZ.deck(1), "top"); // green
    place(state, "B010", EZ.deck(1), "top"); // blue
    place(state, "B006", EZ.deck(1), "top"); // yellow
    place(state, "E004", EZ.deck(1), "top"); // yellow

    const { match } = drive(rs, submitForeseen(rs, state, "alice", "E007"), (p) => {
      if (p.prompt === "echoes.promote") return ["E007"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E007.choose_color") return ["yellow"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(match.committed, Z.hand("alice")).sort()).toEqual(["B006", "E004"]);
    expect(cardsOf(match.committed, Z.board("alice", "yellow"))).toEqual([]);
    expect(cardsOf(match.committed, Z.board("bob", "yellow"))).toEqual([]);
  });

  test("E008 Ice Skates: foreseen junks decks 1 & 2; returns up to 2 choosing meld 2 or foreshadow 3 per card", () => {
    const { state } = playingMatch(rs);
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.hand("alice"));
    place(state, "E026", EZ.deck(3), "top"); // drawn & foreshadowed by 2nd choice (after 1st choice falls up from junked deck 2 to draw B026!)
    place(state, "B026", EZ.deck(3), "top");

    let modeIdx = 0;
    const { match } = drive(rs, submitForeseen(rs, state, "alice", "E008"), (p) => {
      if (p.prompt === "echoes.promote") return ["E008"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E008.return_up_to_2") return ["B001", "B002"];
      if (p.prompt === "E008.choose_draw_mode") return [modeIdx++ === 0 ? "draw_meld_2" : "draw_foreshadow_3"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    // Effect 0 junked all of decks 1 & 2; effect 1 then returned B001 & B002 into Z.deck(1) (no other deck-1 cards remain!).
    expect(cardsOf(match.committed, Z.deck(1)).sort()).toEqual(["B001", "B002"]);
    expect(cardsOf(match.committed, EZ.deck(1))).toEqual([]);
    expect(cardsOf(match.committed, Z.deck(2))).toEqual([]);
    expect(cardsOf(match.committed, EZ.deck(2))).toEqual([]);
    expect(cardsOf(match.committed, Z.board("alice", "red"))).toContain("B026");
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toEqual(["E026"]);
  });

  test("E009 Umbrella: mandatory clamped 2 * returned score count from hand", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E009", Z.board("alice", "green"));
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.hand("alice"));
    place(state, "B003", Z.hand("alice")); // 3 cards: return 2 -> 2*2=4 clamped to 1 remaining -> auto-scores B003

    const { match, prompts } = drive(rs, submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "green" }), (p) => {
      if (p.prompt === "E009.echo_meld") return [];
      if (p.prompt === "E009.return_any") return ["B001", "B002"];
      return [];
    });
    expect(prompts.some((p) => p.prompt === "E009.score_from_hand")).toBe(false);
    expect(cardsOf(match.committed, Z.score("alice"))).toEqual(["B003"]);
    expect(cardsOf(match.committed, Z.hand("alice"))).toEqual([]);
  });

  test("E011 Perfume: echo loops tucking castle 1s until non-castle; demand transfers different-value top & melds equal value", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E011", Z.board("alice", "blue")); // value 1, castle
    place(state, "B002", Z.board("alice", "red")); // extra castles so Bob gets demanded
    place(state, "B018", Z.board("bob", "yellow")); // value 2 (differs from Alice's tops [1])
    place(state, "B001", Z.board("bob", "red")); // value 1 (matches Alice's top)
    // Stack echoesDeck(1) top-to-bottom: B003 (castle) -> B004 (leaf, stops loop)
    place(state, "B004", EZ.deck(1), "top");
    place(state, "B003", EZ.deck(1), "top");
    place(state, "E018", EZ.deck(2), "top"); // drawn & melded by Bob after transferring value-2 B018

    const { match } = drive(rs, submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "blue" }));
    expect(cardsOf(match.committed, Z.board("alice", "red"))[0]).toBe("B003");
    expect(cardsOf(match.committed, Z.board("alice", "yellow"))).toEqual(["B004", "B018"]);
    expect(cardsOf(match.committed, Z.board("bob", "yellow"))).toEqual(["E018"]);
  });

  test("E012 Ruler: draws two Echoes 1s; even when forecast is full, still prompts to pick 1 and returns the other", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E012", Z.board("alice", "blue"));
    place(state, "B001", Z.board("alice", "red"));
    place(state, "B002", Z.board("alice", "red"));
    setSplay(state, "alice", "red", "aslant"); // forecast cap = 1
    place(state, "B096", EZ.forecast("alice")); // forecast already FULL (1/1)!
    place(state, "E004", EZ.deck(1), "top");
    place(state, "E005", EZ.deck(1), "top"); // top two Echoes 1s: E005, E004
    place(state, "B016", EZ.deck(2), "top"); // echo draw 2

    const { match, prompts } = drive(
      rs,
      submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => {
        if (p.prompt === "E012.foreshadow_one") return ["E005"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(prompts.some((p) => p.prompt === "E012.foreshadow_one")).toBe(true);
    // Forecast stayed at [B096]; E005 stayed in hand; E004 was RETURNED to bottom of echoesDeck(1)!
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toEqual(["B096"]);
    expect(cardsOf(match.committed, Z.hand("alice"))).toContain("E005");
    expect(cardsOf(match.committed, Z.hand("alice"))).toContain("B016");
    expect(cardsOf(match.committed, Z.hand("alice"))).not.toContain("E004");
    expect(cardsOf(match.committed, EZ.deck(1))[0]).toBe("E004");
  });

  test("E013 Bell: echo optional score, foreshadows 1 & 2, and foreseen returns all cards from all hands", () => {
    const { state } = playingMatch(rs);
    place(state, "B001", Z.hand("alice"));
    place(state, "B002", Z.hand("alice"));
    place(state, "B003", Z.hand("bob"));
    place(state, "B004", Z.hand("bob"));

    const { match, prompts } = drive(rs, submitForeseen(rs, state, "alice", "E013"), (p) => {
      if (p.prompt === "echoes.promote") return ["E013"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E013.echo_score") return ["B001"];
      return p.options.map((o) => o.id);
    });
    expect(prompts.some((p) => p.prompt === "E013.return_hand" && p.seat === "bob")).toBe(true);
    expect(cardsOf(match.committed, Z.score("alice"))).toEqual(["B001"]);
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toHaveLength(2);
    expect(cardsOf(match.committed, Z.hand("alice"))).toEqual([]);
    expect(cardsOf(match.committed, Z.hand("bob"))).toEqual([]);
  });

  test("E014 Flute & E015 Puppet: demand returns expansion card, bonus Echoes 1 draws 1; Puppet junks score-matching achievement", () => {
    const g14 = playingMatch(rs);
    place(g14.state, "E014", Z.board("alice", "purple"));
    place(g14.state, "B007", Z.board("alice", "green")); // extra crown so Bob is demanded
    place(g14.state, "E002", Z.hand("bob")); // expansion card returned
    place(g14.state, "B001", Z.hand("bob")); // base card stays
    place(g14.state, "E001", EZ.deck(1), "top"); // Echoes 1 with bonus -> draws extra 1

    const { match: m14 } = drive(rs, submit(rs, g14.wrap(g14.state), { type: "dogma", seat: "alice", color: "purple" }), (p) => {
      if (p.prompt === "E014.echo_splay_left") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m14.committed, Z.hand("bob"))).toEqual(["B001"]);
    expect(cardsOf(m14.committed, Z.hand("alice"))).toHaveLength(2);

    const g15 = playingMatch(rs);
    place(g15.state, "E015", Z.board("alice", "purple"));
    place(g15.state, "B026", Z.score("alice")); // value 3
    expect(cardsOf(g15.state, Z.pool(3))).toHaveLength(1);
    const { match: m15 } = drive(rs, submit(rs, g15.wrap(g15.state), { type: "dogma", seat: "alice", color: "purple" }));
    expect(cardsOf(m15.committed, Z.pool(3))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 3. Age 2 Targeted Tests (E016–E025)
// ---------------------------------------------------------------------------

describe("Phase B2b — Age 2 Echoes cards", () => {
  test("E016 Crossbow & E017 Horseshoes: expansion demand to score, hand transfer to opponent board, and non-castle/factory top demand", () => {
    const g16 = playingMatch(rs);
    place(g16.state, "E016", Z.board("alice", "red"));
    place(g16.state, "E003", Z.hand("bob")); // expansion -> Alice's score
    place(g16.state, "B004", Z.hand("alice")); // -> Bob's board
    const { match: m16 } = drive(rs, submit(rs, g16.wrap(g16.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m16.committed, Z.score("alice"))).toEqual(["E003"]);
    expect(cardsOf(m16.committed, Z.board("bob", "yellow"))).toEqual(["B004"]);

    const g17 = playingMatch(rs);
    place(g17.state, "E017", Z.board("alice", "red"));
    place(g17.state, "B001", Z.board("alice", "red")); // wait: put E017 on top!
    place(g17.state, "E017", Z.board("alice", "red"));
    place(g17.state, "B002", Z.board("bob", "red")); // has castle -> excluded
    place(g17.state, "B036", Z.board("bob", "red")); // wait: put B036 on yellow? No, B040 is green factory -> excluded
    place(g17.state, "B040", Z.board("bob", "green")); // has factory -> excluded
    place(g17.state, "B004", Z.board("bob", "yellow")); // leaf only -> eligible!
    place(g17.state, "E018", EZ.deck(2), "top");

    const { match: m17 } = drive(
      rs,
      submit(rs, g17.wrap(g17.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => (p.prompt === "E017.echo_foreshadow_age" ? ["3"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m17.committed, EZ.forecast("alice"))).toHaveLength(1);
    expect(cardsOf(m17.committed, Z.board("alice", "yellow"))).toContain("B004");
    expect(cardsOf(m17.committed, Z.board("bob", "yellow"))).toContain("E018");
  });

  test("E018 Toothbrush & E019 Watermill: tuck value group + junk deck 2 achieve; foreseen Watermill tucks all Age-N decks top-to-bottom", () => {
    const g18 = playingMatch(rs);
    place(g18.state, "E018", Z.board("alice", "yellow"));
    place(g18.state, "B036", Z.board("alice", "red")); // maxAge 4
    place(g18.state, "B096", Z.score("alice")); // 10
    place(g18.state, "B097", Z.score("alice")); // 10
    place(g18.state, "B001", Z.hand("alice"));
    place(g18.state, "B004", Z.hand("alice")); // two 1s -> tuck both
    place(g18.state, "B026", Z.junk(3)); // base 3
    place(g18.state, "E026", Z.junk(3)); // echoes 3

    const { match: m18 } = drive(
      rs,
      submit(rs, g18.wrap(g18.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E018.echo_tuck_order") return ["B001", "B004"];
        if (p.prompt === "E018.splay_left") return [];
        if (p.prompt === "E018.junk_deck_2") return ["yes"];
        if (p.prompt === "E018.achieve_junk_set") return ["base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m18.committed, Z.board("alice", "red"))[0]).toBe("B001");
    expect(cardsOf(m18.committed, Z.board("alice", "yellow"))[0]).toBe("B004");
    expect(cardsOf(m18.committed, Z.deck(2))).toEqual([]);
    expect(cardsOf(m18.committed, EZ.deck(2))).toEqual([]);
    expect(cardsOf(m18.committed, Z.achievements("alice", 3))).toEqual(["B026"]);

    // E019 Watermill foreseen: tucks all cards from both Base deck(1) and Echoes deck(1).
    const g19 = playingMatch(rs);
    place(g19.state, "B001", Z.hand("alice")); // age 1 to tuck
    const base1Count = cardsOf(g19.state, Z.deck(1)).length;
    const echoes1Count = cardsOf(g19.state, EZ.deck(1)).length;
    expect(base1Count).toBeGreaterThan(0);
    expect(echoes1Count).toBeGreaterThan(0);

    const { match: m19 } = drive(rs, submitForeseen(rs, g19.state, "alice", "E019"), (p) => {
      if (p.prompt === "echoes.promote") return ["E019"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E019.tuck_hand") return ["B001"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m19.committed, Z.deck(1))).toEqual([]);
    expect(cardsOf(m19.committed, EZ.deck(1))).toEqual([]);
    const totalBoard = ["red", "yellow", "green", "blue", "purple"].reduce(
      (sum, col) => sum + cardsOf(m19.committed, Z.board("alice", col)).length,
      0,
    );
    expect(totalBoard).toBeGreaterThanOrEqual(base1Count + echoes1Count + 1);
  });

  test("E020 Glassblowing & E021 Scissors: no non-green top draws 3 (0+3); Scissors scores opponent's top Paper (B031)", () => {
    const g20 = playingMatch(rs);
    place(g20.state, "E020", Z.board("alice", "green")); // ONLY green top -> lowestNonGreenTop = 0 -> foreshadows 3!
    place(g20.state, "E002", Z.hand("alice")); // expansion scored by echo
    place(g20.state, "E026", EZ.deck(3), "top");

    const { match: m20 } = drive(
      rs,
      submit(rs, g20.wrap(g20.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E020.choose_junk_deck" ? ["2"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m20.committed, Z.score("alice"))).toEqual(["E002"]);
    expect(cardsOf(m20.committed, EZ.forecast("alice"))).toEqual(["E026"]);
    expect(cardsOf(m20.committed, Z.deck(2))).toEqual([]);

    const g21 = playingMatch(rs);
    place(g21.state, "E021", Z.board("alice", "green"));
    place(g21.state, "B004", Z.board("alice", "yellow")); // bottom yellow -> scored by echo
    place(g21.state, "B018", Z.board("alice", "yellow")); // top yellow stays
    place(g21.state, "B031", Z.board("bob", "green")); // Paper on Bob's board -> scored by Alice!
    place(g21.state, "B001", Z.hand("alice"));
    place(g21.state, "B010", Z.hand("alice"));

    let opIdx = 0;
    const { match: m21 } = drive(
      rs,
      submit(rs, g21.wrap(g21.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => {
        if (p.prompt === "E021.choose_up_to_2") return ["B001", "B010"];
        if (p.prompt === "E021.meld_or_score") return [opIdx++ === 0 ? "meld" : "score"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m21.committed, Z.score("alice")).sort()).toEqual(["B004", "B010", "B031"]);
    expect(cardsOf(m21.committed, Z.board("alice", "red"))).toEqual(["B001"]);
    expect(cardsOf(m21.committed, Z.board("bob", "green"))).toEqual([]);
  });

  test("E022 Lever, E023 Linguistics, E024 Pagoda, and E025 Chaturanga (0-clamp)", () => {
    // E022 Lever: returns 2 ones + 2 twos -> draws a 2 and a 3.
    const g22 = playingMatch(rs);
    place(g22.state, "E022", Z.board("alice", "blue"));
    place(g22.state, "B001", Z.hand("alice"));
    place(g22.state, "B002", Z.hand("alice"));
    place(g22.state, "B016", Z.hand("alice"));
    place(g22.state, "B017", Z.hand("alice"));
    const { match: m22 } = drive(
      rs,
      submit(rs, g22.wrap(g22.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E022.return_any" ? ["B001", "B002", "B016", "B017"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    // Echo drew two 2s, then returning two 1s + two 2s drew a 2 and a 3 -> 4 cards in hand.
    expect(cardsOf(m22.committed, Z.hand("alice"))).toHaveLength(4);

    // E023 Linguistics foreseen: junks ALL stacked achievements of chosen bonus value!
    const g23 = playingMatch(rs);
    place(g23.state, "E015", Z.board("bob", "purple")); // bonus 3 on Bob's board
    place(g23.state, "B028", Z.pool(3)); // second stacked age-3 achievement (as via E040)
    expect(cardsOf(g23.state, Z.pool(3))).toHaveLength(2);
    const { match: m23 } = drive(rs, submitForeseen(rs, g23.state, "alice", "E023"), (p) => {
      if (p.prompt === "echoes.promote") return ["E023"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E023.echo_choose_mode") return ["draw_3"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m23.committed, Z.pool(3))).toEqual([]);

    // E024 Pagoda foreseen: draws+foreshadows red 3, tucks red hand card, melds drawn card, melds Bob's red cards.
    const g24 = playingMatch(rs);
    place(g24.state, "B006", Z.board("alice", "yellow")); // 3 castles so Bob does not share E024
    place(g24.state, "B009", Z.board("alice", "green")); // 3 castles so Alice > Bob on castles
    place(g24.state, "E026", EZ.deck(3), "top"); // red age 3
    place(g24.state, "B001", Z.hand("alice")); // red hand card to tuck
    place(g24.state, "B002", Z.board("bob", "red"));
    place(g24.state, "B003", Z.board("bob", "red"));
    const { match: m24 } = drive(rs, submitForeseen(rs, g24.state, "alice", "E024", "B022"), (p) => {
      if (p.prompt === "echoes.promote") return ["E024"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E024.tuck_matching_color") return ["B001"];
      if (p.prompt === "E024.meld_other_boards") return ["B002", "B003"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m24.committed, Z.board("bob", "red"))).toEqual([]);
    expect(cardsOf(m24.committed, Z.board("alice", "red"))).toEqual(["B001", "E026", "B002", "B003"]);

    // E025 Chaturanga: empty hand -> meldedValue = 0 clamps to 1 -> draws & foreshadows a 1!
    const g25 = playingMatch(rs);
    place(g25.state, "E025", Z.board("alice", "purple"));
    place(g25.state, "E002", EZ.deck(1), "top");
    const { match: m25 } = drive(rs, submit(rs, g25.wrap(g25.state), { type: "dogma", seat: "alice", color: "purple" }));
    expect(cardsOf(m25.committed, EZ.forecast("alice"))).toEqual(["E002"]);
  });
});

// ---------------------------------------------------------------------------
// 4. Age 3 Targeted Tests (E026–E029, E031, E033–E035)
// ---------------------------------------------------------------------------

describe("Phase B2b — Age 3 Echoes cards", () => {
  test("E026 Liquid Fire: 0 bonuses clamps to draw 1; transfers to activator's forecast; red drawn card transfers entire hand to score", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E026", Z.board("alice", "red"));
    place(state, "B001", EZ.deck(1), "top"); // red 1 -> triggers hand-to-score transfer!
    place(state, "B004", Z.hand("bob"));
    place(state, "B010", Z.hand("bob"));

    const { match } = drive(rs, submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toEqual(["B001"]);
    expect(cardsOf(match.committed, Z.hand("bob"))).toEqual([]);
    expect(cardsOf(match.committed, Z.score("alice")).sort()).toEqual(["B004", "B010"]);
  });

  test("E027 Katana: re-checks newly exposed Castle top; foreseen with exactly 1 transferred junks ALL stacked standard achievements", () => {
    // Case 1: stacked castles (B002 under B001) both transferred to Alice's score!
    const g1 = playingMatch(rs);
    place(g1.state, "E027", Z.board("alice", "red"));
    place(g1.state, "B006", Z.board("alice", "yellow")); // yellow 3-castle card so Alice > Bob on castles
    place(g1.state, "B002", Z.board("bob", "red")); // bottom castle
    place(g1.state, "B001", Z.board("bob", "red")); // top castle -> removing exposes B002!
    const { match: m1 } = drive(rs, submit(rs, g1.wrap(g1.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m1.committed, Z.score("alice")).sort()).toEqual(["B001", "B002"]);
    expect(cardsOf(m1.committed, Z.board("bob", "red"))).toEqual([]);

    // Case 2: foreseen + exactly 1 castle top on Bob's board -> junks every standard achievement including stacked E040 pool!
    const g2 = playingMatch(rs);
    place(g2.state, "B001", Z.board("bob", "red")); // only 1 castle top
    place(g2.state, "B028", Z.pool(3)); // extra stacked age-3 achievement
    const { match: m2 } = drive(rs, submitForeseen(rs, g2.state, "alice", "E027"), (p) => {
      if (p.prompt === "echoes.promote") return ["E027"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    for (let age = 1; age <= 10; age++) {
      expect(cardsOf(m2.committed, Z.pool(age))).toEqual([]);
    }
  });

  test("E028 Deodorant, E029 Sandpaper, E031 Homing Pigeons, E033 Magnifying Glass", () => {
    // E028: top factory (green B040, not covered by red B027) -> junks deck 4; no castle -> draws 4.
    const g28 = playingMatch(rs);
    place(g28.state, "E028", Z.board("alice", "yellow"));
    place(g28.state, "B040", Z.board("alice", "green")); // factory, no castle
    place(g28.state, "B027", EZ.deck(3), "top"); // red crown only -> echo melds non-castle without covering green B040!
    const { match: m28 } = drive(rs, submit(rs, g28.wrap(g28.state), { type: "dogma", seat: "alice", color: "yellow" }));
    expect(cardsOf(m28.committed, Z.hand("alice"))).toHaveLength(1);
    expect(cardsOf(m28.committed, Z.deck(4))).toEqual([]);
    expect(cardsOf(m28.committed, EZ.deck(4))).toEqual([]);

    // E029 foreseen: clamps foreshadowing hand to forecastRemaining.
    const g29 = playingMatch(rs);
    place(g29.state, "B001", Z.board("alice", "red"));
    place(g29.state, "B002", Z.board("alice", "red"));
    setSplay(g29.state, "alice", "red", "up"); // cap = 2
    place(g29.state, "B004", Z.hand("alice"));
    place(g29.state, "B007", Z.hand("alice"));
    place(g29.state, "B010", Z.hand("alice"));
    place(g29.state, "B013", Z.hand("alice")); // 4 cards -> meld 1 leaves 3 -> choose 2 to foreshadow!
    const { match: m29 } = drive(rs, submitForeseen(rs, g29.state, "alice", "E029", "B027"), (p) => {
      if (p.prompt === "echoes.promote") return ["E029"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E029.return_any") return [];
      if (p.prompt === "E029.meld_hand") return ["B004"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m29.committed, EZ.forecast("alice"))).toHaveLength(2);
    expect(cardsOf(m29.committed, Z.hand("alice"))).toHaveLength(1);

    // E031 foreseen: mandatory clamped 2 matching score cards returned by Bob; Alice splays all splayable colors left.
    const g31 = playingMatch(rs);
    place(g31.state, "B004", Z.board("alice", "yellow")); // extra leaves so Bob is demanded
    place(g31.state, "B001", Z.board("alice", "red"));
    place(g31.state, "B002", Z.board("alice", "red")); // splayable red
    place(g31.state, "B010", Z.board("alice", "blue"));
    place(g31.state, "B011", Z.board("alice", "blue")); // splayable blue
    place(g31.state, "B005", Z.hand("alice")); // value 1
    place(g31.state, "B016", Z.hand("alice")); // value 2
    place(g31.state, "B006", Z.score("bob")); // matches 1
    place(g31.state, "B017", Z.score("bob")); // matches 2
    place(g31.state, "B018", Z.score("bob")); // matches 2
    place(g31.state, "B036", Z.score("bob")); // value 4 (no match)

    const { match: m31 } = drive(rs, submitForeseen(rs, g31.state, "alice", "E031", "B028"), (p) => {
      if (p.prompt === "echoes.promote") return ["E031"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E031.splay_red_green_left") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m31.committed, Z.score("bob"))).toHaveLength(2);
    expect(cardsOf(m31.committed, Z.score("bob"))).toContain("B036");
    expect(splayOf(m31.committed, "alice", "red")).toBe("left");
    expect(splayOf(m31.committed, "alice", "blue")).toBe("left");

    // E033: returns 3 equal-value cards (1s) -> draws a 3.
    const g33 = playingMatch(rs);
    place(g33.state, "E033", Z.board("alice", "blue"));
    place(g33.state, "B001", Z.hand("alice"));
    place(g33.state, "B002", Z.hand("alice"));
    place(g33.state, "B003", Z.hand("alice"));
    place(g33.state, "B036", EZ.deck(4), "top"); // drawn by echo -> returned by echo
    place(g33.state, "E026", EZ.deck(3), "top"); // drawn by triple return (1+2=3)
    const { match: m33 } = drive(
      rs,
      submit(rs, g33.wrap(g33.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => {
        if (p.prompt === "E033.echo_return_hand") return ["B036"];
        if (p.prompt === "E033.return_triple_value") return ["1"];
        if (p.prompt === "E033.return_triple_cards") return ["B001", "B002", "B003"];
        if (p.prompt === "E033.splay_yellow_blue_left") return [];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m33.committed, Z.hand("alice"))).toEqual(["E026"]);
  });

  test("E034 Novel: claims echoes-supremacy on shared non-crown core icon only (ignores crown, bonus, echo, and empty non-purple)", () => {
    // Negative case: non-purple tops share ONLY crown + bonus + echo (E010 blue: bonus/crown/crown, E030 green: echo/crown/bonus) -> NO claim!
    const gNeg = playingMatch(rs);
    place(gNeg.state, "E034", Z.board("alice", "purple"));
    place(gNeg.state, "E010", Z.board("alice", "blue"));
    place(gNeg.state, "E030", Z.board("alice", "green"));
    const { match: mNeg } = drive(
      rs,
      submit(rs, gNeg.wrap(gNeg.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E034.splay_purple_left" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect((mNeg.committed.store.specials as Record<Seat, string[]>).alice).not.toContain("echoes-supremacy");

    // Positive case: non-purple tops all have leaf (B004 yellow, B007 green) -> claims echoes-supremacy!
    const gPos = playingMatch(rs);
    place(gPos.state, "E034", Z.board("alice", "purple"));
    place(gPos.state, "B004", Z.board("alice", "yellow"));
    place(gPos.state, "B007", Z.board("alice", "green"));
    place(gPos.state, "B001", EZ.forecast("alice")); // returned by echo
    const { match: mPos } = drive(
      rs,
      submit(rs, gPos.wrap(gPos.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E034.splay_purple_left" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(mPos.committed, EZ.forecast("alice"))).toEqual([]);
    expect((mPos.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-supremacy");
  });

  test("E035 Sunglasses: zero splayed colors does NOT reveal hand; splayed color reveals & scores matching card; splay match works both ways", () => {
    // Case 1: zero splayed colors -> zero reveal events!
    const gZero = playingMatch(rs);
    place(gZero.state, "E035", Z.board("alice", "purple"));
    place(gZero.state, "B001", Z.hand("alice"));
    const { events: evZero } = drive(rs, submit(rs, gZero.wrap(gZero.state), { type: "dogma", seat: "alice", color: "purple" }));
    expect(evZero.some((e) => e.type === "reveal")).toBe(false);

    // Case 2: red splayed right, purple has 2 cards unsplayed -> echo reveals & scores red hand card, effect 1 splays purple right!
    const gSplay = playingMatch(rs);
    place(gSplay.state, "B013", Z.board("alice", "purple"));
    place(gSplay.state, "E035", Z.board("alice", "purple"));
    place(gSplay.state, "B001", Z.board("alice", "red"));
    place(gSplay.state, "B002", Z.board("alice", "red"));
    setSplay(gSplay.state, "alice", "red", "right");
    place(gSplay.state, "B003", Z.hand("alice")); // red -> revealed & scored!
    const { match: mSplay, events: evSplay } = drive(
      rs,
      submit(rs, gSplay.wrap(gSplay.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E035.splay_match" ? ["purple:right"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(evSplay.some((e) => e.type === "reveal" && e.card === "B003")).toBe(true);
    expect(cardsOf(mSplay.committed, Z.score("alice"))).toEqual(["B003"]);
    expect(splayOf(mSplay.committed, "alice", "purple")).toBe("right");

    // Case 3 (reverse direction): purple splayed up, yellow has 2 cards unsplayed -> effect 1 splays yellow up to match purple!
    const gRev = playingMatch(rs);
    place(gRev.state, "B013", Z.board("alice", "purple"));
    place(gRev.state, "E035", Z.board("alice", "purple"));
    setSplay(gRev.state, "alice", "purple", "up");
    place(gRev.state, "B004", Z.board("alice", "yellow"));
    place(gRev.state, "B005", Z.board("alice", "yellow"));
    const { match: mRev } = drive(
      rs,
      submit(rs, gRev.wrap(gRev.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E035.splay_match" ? ["yellow:up"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(splayOf(mRev.committed, "alice", "yellow")).toBe("up");
  });
});

// ---------------------------------------------------------------------------
// 5. Age 4 Targeted Tests (E036–E037, E039–E042, E044–E045)
// ---------------------------------------------------------------------------

describe("Phase B2b — Age 4 Echoes cards", () => {
  test("E036 Kobukson & E037 Shuriken: multi-option cross-board splay left (single prompt) + castle return demand; foreseen Shuriken achieves 2 transferred non-red tops", () => {
    const g36 = playingMatch(rs);
    place(g36.state, "B003", Z.board("alice", "red"));
    place(g36.state, "E036", Z.board("alice", "red")); // alice:red is splayable (1st option)
    place(g36.state, "B016", Z.board("bob", "red"));
    place(g36.state, "B001", Z.board("bob", "red"));
    place(g36.state, "B002", Z.board("bob", "red")); // bob:red is splayable (2nd option; 2 cards remain after returning top B002!)
    place(g36.state, "B006", Z.board("bob", "yellow")); // castle top returned!
    const { match: m36, prompts: p36 } = drive(
      rs,
      submit(rs, g36.wrap(g36.state), { type: "dogma", seat: "alice", color: "red" }),
      (p) => (p.prompt === "E036.echo_splay_any_left" ? ["bob:red"] : p.options.map((o) => o.id)),
    );
    const splayPrompts = p36.filter((p) => p.prompt === "E036.echo_splay_any_left");
    expect(splayPrompts).toHaveLength(1);
    expect(splayPrompts[0]!.options.map((o) => o.id)).toEqual(["alice:red", "bob:red"]);
    expect(splayOf(m36.committed, "bob", "red")).toBe("left");
    expect(splayOf(m36.committed, "alice", "red")).toBe("none");
    expect(cardsOf(m36.committed, Z.board("bob", "red"))).toEqual(["B016", "B001"]);
    expect(cardsOf(m36.committed, Z.board("bob", "yellow"))).not.toContain("B006");

    // E037 Shuriken foreseen: Bob transfers 2 non-red tops (B006 castle yellow, B101 person green) -> Alice achieves both!
    const g37 = playingMatch(rs);
    place(g37.state, "B001", Z.board("bob", "red")); // red excluded!
    place(g37.state, "B006", Z.board("bob", "yellow")); // castle
    place(g37.state, "B101", Z.board("bob", "green")); // person (age 10)
    const { match: m37 } = drive(rs, submitForeseen(rs, g37.state, "alice", "E037", "B041"), (p) => {
      if (p.prompt === "echoes.promote") return ["E037"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      if (p.prompt === "E037.splay_purple_right") return [];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m37.committed, Z.achievements("alice", 1))).toContain("B006");
    expect(cardsOf(m37.committed, Z.achievements("alice", 10))).toContain("B101");
    expect(cardsOf(m37.committed, Z.board("bob", "red"))).toEqual(["B001"]);
  });

  test("E039 Pencil & E040 Chintz: Pencil draws highestReturned+1 and keeps 1 to foreshadow; foreseen Chintz moves hand to pool", () => {
    const g39 = playingMatch(rs);
    place(g39.state, "E039", Z.board("alice", "yellow"));
    place(g39.state, "B001", Z.hand("alice")); // value 1
    place(g39.state, "B016", Z.hand("alice")); // value 2 -> highestReturned = 2 -> draws two 3s!
    place(g39.state, "E046", EZ.deck(5), "top"); // echo draw 5
    place(g39.state, "E026", EZ.deck(3), "top");
    place(g39.state, "E027", EZ.deck(3), "top");
    const { match: m39 } = drive(
      rs,
      submit(rs, g39.wrap(g39.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E039.return_up_to_3") return ["B001", "B016"];
        if (p.prompt === "E039.keep_to_foreshadow") return ["E027"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m39.committed, EZ.forecast("alice"))).toEqual(["E027"]);
    expect(cardsOf(m39.committed, EZ.deck(3))[0]).toBe("E026");

    const g40 = playingMatch(rs);
    place(g40.state, "E036", EZ.deck(4), "top"); // draw 1 -> hand has 1 -> draws 2 more (1 to hand, 1 to score) -> foreseen moves 2 hand cards to pool(4)!
    const { match: m40 } = drive(rs, submitForeseen(rs, g40.state, "alice", "E040"), (p) => {
      if (p.prompt === "echoes.promote") return ["E040"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m40.committed, Z.hand("alice"))).toEqual([]);
    expect(cardsOf(m40.committed, Z.score("alice"))).toHaveLength(1);
    expect(cardsOf(m40.committed, Z.pool(4)).length).toBeGreaterThanOrEqual(3); // original 1 + 2 transferred
  });

  test("E041 Globe: reveals ONLY 1 blue, 1 green, 1 yellow on B/G/Y return (never red/purple), foreshadows 6/7/8, mandatory splay right", () => {
    const { state, wrap } = playingMatch(rs);
    place(state, "E041", Z.board("alice", "green"));
    place(state, "B001", Z.board("alice", "red"));
    place(state, "B002", Z.board("alice", "red")); // splayable red
    place(state, "B010", Z.hand("alice")); // blue (proving)
    place(state, "B007", Z.hand("alice")); // green (proving)
    place(state, "B004", Z.hand("alice")); // yellow (proving)
    place(state, "B003", Z.hand("alice")); // red (MUST NOT be revealed!)
    place(state, "B013", Z.hand("alice")); // purple (MUST NOT be revealed!)

    const { match, events } = drive(
      rs,
      submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => {
        if (p.prompt === "E041.return_all_hand") return ["yes"];
        return p.options.map((o) => o.id);
      },
    );
    const revealedIds = events.filter((e) => e.type === "reveal").map((e) => e.card);
    expect(revealedIds.sort()).toEqual(["B004", "B007", "B010"]);
    expect(revealedIds).not.toContain("B003");
    expect(revealedIds).not.toContain("B013");
    expect(cardsOf(match.committed, EZ.forecast("alice"))).toHaveLength(3);
    expect(splayOf(match.committed, "alice", "red")).toBe("right");
  });

  test("E042 Slide Rule (0-clamp and splayed sum), E044 Clock (activator-chosen color), and E045 Toilet", () => {
    // E042 Case 1 (0-clamp): off-board selfExecute for Bob with an empty board -> lowestTop = 0, splayed = 0 -> 0 clamps to Age 1!
    const selfExecHelper: NativePluginBundle = {
      manifest: {
        id: "e042probe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "echoes"],
      },
      cards: [
        {
          id: "T042",
          set: "e042probe",
          age: 1,
          value: 1,
          color: "red",
          featuredIcon: "castle",
          slots: { topLeft: "hex", bottomLeft: "castle", bottomCenter: "castle", bottomRight: "castle" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
          order: 0,
          alphaRank: 9999,
        },
      ],
      handlers: {
        "card.T042.0": effectHandler((c) => {
          if (c.me === "alice") c.selfExecute("bob", "E042");
        }),
      },
    };
    const rsProbe = loadRuleset([basePlugin(), echoesPlugin(), selfExecHelper], {
      match: { config: { echoes: { draw: { deckOrder: "echoes_first" } } } },
    });
    const g42Empty = playingMatch(rsProbe);
    place(g42Empty.state, "T042", Z.board("alice", "red"));
    place(g42Empty.state, "E002", EZ.deck(1), "top"); // Age 1 drawn by Bob on empty board (0 + 0 -> 1)
    const { match: m42Empty } = drive(
      rsProbe,
      submit(rsProbe, g42Empty.wrap(g42Empty.state), { type: "dogma", seat: "alice", color: "red" }),
    );
    expect(cardsOf(m42Empty.committed, Z.hand("bob"))).toEqual(["E002"]);

    // E042 Case 2 (populated board): lowestTop = 1 + 1 splayed color = 2 -> draws E016!
    const g42 = playingMatch(rs);
    place(g42.state, "E042", Z.board("alice", "blue"));
    place(g42.state, "B001", Z.board("alice", "red")); // lowestTop = 1
    place(g42.state, "B004", Z.board("alice", "yellow"));
    place(g42.state, "B005", Z.board("alice", "yellow")); // splay yellow right -> 1 splayed -> draws 1 + 1 = 2!
    place(g42.state, "E016", EZ.deck(2), "top");
    const { match: m42 } = drive(
      rs,
      submit(rs, g42.wrap(g42.state), { type: "dogma", seat: "alice", color: "blue" }),
      (p) => (p.prompt === "E042.splay_yellow_right" ? ["yellow"] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m42.committed, Z.hand("alice"))).toEqual(["E016"]);

    // E044 Clock: Alice (activator!) chooses red (3 visible cards when splayed) -> Bob transfers all 3s from hand & score to Alice's score, junks pool(3)!
    const g44 = playingMatch(rs);
    place(g44.state, "E044", Z.board("alice", "purple"));
    place(g44.state, "B001", Z.board("alice", "red"));
    place(g44.state, "B002", Z.board("alice", "red"));
    place(g44.state, "B003", Z.board("alice", "red")); // 3 red cards -> echo splays red right -> visibleCardCount = 3!
    place(g44.state, "B026", Z.hand("bob")); // value 3
    place(g44.state, "B027", Z.score("bob")); // value 3
    place(g44.state, "B004", Z.hand("bob")); // value 1 (stays)

    const { match: m44, prompts: p44 } = drive(
      rs,
      submit(rs, g44.wrap(g44.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E044.echo_splay_most_right") return ["red"];
        if (p.prompt === "E044.choose_color") return ["red"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    const clockPrompt = p44.find((p) => p.prompt === "E044.choose_color");
    expect(clockPrompt?.seat).toBe("alice");
    expect(cardsOf(m44.committed, Z.score("alice")).sort()).toEqual(["B026", "B027"]);
    expect(cardsOf(m44.committed, Z.hand("bob"))).toEqual(["B004"]);
    expect(cardsOf(m44.committed, Z.pool(3))).toEqual([]);

    // E045 Toilet: Bob returns 1 score card per distinct visible bonus on Alice's board (1 and 3).
    const g45 = playingMatch(rs);
    place(g45.state, "E045", Z.board("alice", "purple"));
    place(g45.state, "E001", Z.board("alice", "red")); // bonus 1
    place(g45.state, "E031", Z.board("alice", "green")); // bonus 3 + extra leaves so Bob is demanded
    place(g45.state, "B001", Z.score("bob")); // matches bonus 1
    place(g45.state, "B026", Z.score("bob")); // matches bonus 3
    place(g45.state, "B036", Z.score("bob")); // age 4 (stays)
    const { match: m45 } = drive(
      rs,
      submit(rs, g45.wrap(g45.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => (p.prompt === "E045.return_and_draw" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m45.committed, Z.score("bob"))).toEqual(["B036"]);
  });
});

// ---------------------------------------------------------------------------
// 6. Age 5 Targeted Tests (E046–E055)
// ---------------------------------------------------------------------------

describe("Phase B2b — Age 5 Echoes cards", () => {
  test("E046 Coke & E047 Octant: Coke factory repeat loop + foreseen non-red score; Octant skips demand foreshadow when foreseen", () => {
    const g46 = playingMatch(rs);
    place(g46.state, "B004", Z.board("alice", "yellow")); // scored by foreseen E046
    place(g46.state, "B060", EZ.deck(6), "top"); // bulb only -> stops loop & foreshadowed!
    place(g46.state, "B056", EZ.deck(6), "top"); // has factory -> melded & repeats!
    const { match: m46 } = drive(rs, submitForeseen(rs, g46.state, "alice", "E046"), (p) => {
      if (p.prompt === "echoes.promote") return ["E046"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m46.committed, Z.board("alice", "red"))).toContain("B056");
    expect(cardsOf(m46.committed, EZ.forecast("alice"))).toEqual(["B060"]);
    expect(cardsOf(m46.committed, Z.score("alice"))).toContain("B004");

    // E047 Octant NOT foreseen: Bob transfers non-red leaf top -> Bob draws & foreshadows a 6!
    const g47 = playingMatch(rs);
    place(g47.state, "E047", Z.board("alice", "red"));
    place(g47.state, "B004", Z.board("bob", "yellow")); // leaf -> transferred
    const { match: m47 } = drive(rs, submit(rs, g47.wrap(g47.state), { type: "dogma", seat: "alice", color: "red" }));
    expect(cardsOf(m47.committed, Z.board("alice", "yellow"))).toEqual(["B004"]);
    expect(cardsOf(m47.committed, EZ.forecast("bob"))).toHaveLength(1);
    expect(cardsOf(m47.committed, EZ.forecast("alice"))).toHaveLength(1);

    // E047 Octant FORESEEN: Bob transfers non-red leaf top -> Bob does NOT draw & foreshadow a 6!
    const g47f = playingMatch(rs);
    place(g47f.state, "B004", Z.board("bob", "yellow"));
    const { match: m47f } = drive(rs, submitForeseen(rs, g47f.state, "alice", "E047"), (p) => {
      if (p.prompt === "echoes.promote") return ["E047"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m47f.committed, EZ.forecast("bob"))).toEqual([]);
  });

  test("E048 Pressure Cooker, E049 Stove, E050 Palampore (echoes-wealth), E051 Seed Drill, E052 Lightning Rod", () => {
    // E048 foreseen: melds hand cards, then draws & junks achievement for each top card bonus.
    const g48 = playingMatch(rs);
    place(g48.state, "E003", Z.hand("alice")); // red, bonus 2 -> melded by effect 0 -> draws 2 & junks pool(2)!
    const { match: m48 } = drive(rs, submitForeseen(rs, g48.state, "alice", "E048"), (p) => {
      if (p.prompt === "echoes.promote") return ["E048"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m48.committed, Z.board("alice", "red"))).toContain("E003");
    expect(cardsOf(m48.committed, Z.pool(2))).toEqual([]);
    expect(cardsOf(m48.committed, Z.pool(5))).toEqual([]); // E048 itself has bonus 5!

    // E049 Stove: echo scores non-factory top; tucks 4, if top of tucked color < 4 draws & scores 4.
    const g49 = playingMatch(rs);
    place(g49.state, "E049", Z.board("alice", "yellow")); // has factory
    place(g49.state, "B001", Z.board("alice", "red")); // no factory -> scored by echo
    place(g49.state, "B010", Z.board("alice", "blue")); // value 1 (< 4)
    place(g49.state, "B011", Z.board("alice", "blue")); // value 1 (< 4) -> wait, keep B010 as top blue so after echo scores B001 or B011...
    // Actually leave ONLY B010 on blue (top = 1 < 4), remove B001 so echo scores something else or B010? Put B001 on red (factory? B036 has factory on red!).
    place(g49.state, "B036", Z.board("alice", "red")); // red top has factory -> only B010 is non-factory; put B004 on yellow under E049, put B013 on purple (scored by echo) and B042 on blue? No, we want top blue < 4!
    removeEverywhere(g49.state, "B001");
    removeEverywhere(g49.state, "B011");
    place(g49.state, "B013", Z.board("alice", "purple")); // echo picks between B010 and B013 -> pick B013!
    place(g49.state, "E042", EZ.deck(4), "top"); // blue 4 tucked under B010 (value 1 < 4) -> draws & scores 4!
    const { match: m49 } = drive(
      rs,
      submit(rs, g49.wrap(g49.state), { type: "dogma", seat: "alice", color: "yellow" }),
      (p) => {
        if (p.prompt === "E049.echo_score_non_factory") return ["B013"];
        if (p.prompt === "E049.splay_green_right") return [];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m49.committed, Z.score("alice"))).toHaveLength(2); // B013 + drawn & scored 4

    // E050 Palampore: repeated bonus 5 -> draws & scores 5; 6 visible bonuses -> claims echoes-wealth!
    const g50 = playingMatch(rs);
    place(g50.state, "E050", Z.board("alice", "green")); // bonus 5
    place(g50.state, "E036", Z.board("alice", "red")); // bonus 5 (repeated!)
    place(g50.state, "E048", Z.board("alice", "yellow")); // bonus 5
    place(g50.state, "E052", Z.board("alice", "blue")); // bonus 6
    place(g50.state, "E044", Z.board("alice", "purple")); // bonus 5 (splayed right to show bonus under E054)
    place(g50.state, "E054", Z.board("alice", "purple")); // bonus 5 (on top; E044's topRight? wait: check total visible bonuses = 5 top + 1 splayed!)
    // Better: check 6 visible bonuses using splay up on purple or red! Put E016 (topLeft bonus 3) under E036 splayed RIGHT!
    place(g50.state, "E016", Z.board("alice", "red"), "bottom"); // topLeft = bonus 3 -> visible when splayed right!
    setSplay(g50.state, "alice", "red", "right");
    const { match: m50 } = drive(
      rs,
      submit(rs, g50.wrap(g50.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E050.splay_purple_right" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
    );
    expect(cardsOf(m50.committed, Z.score("alice"))).toHaveLength(1);
    expect((m50.committed.store.specials as Record<Seat, string[]>).alice).toContain("echoes-wealth");

    // E051 Seed Drill: demand returns top < 3; junks deck 4 and achieves highest junk card.
    const g51 = playingMatch(rs);
    place(g51.state, "E051", Z.board("alice", "green"));
    place(g51.state, "B004", Z.board("alice", "yellow")); // extra leaf so Bob is demanded
    place(g51.state, "B096", Z.score("alice")); // 10
    place(g51.state, "B097", Z.score("alice")); // 10
    place(g51.state, "B098", Z.score("alice")); // 10 -> score 30 >= cost(5)=25, maxAge 5
    place(g51.state, "B016", Z.board("bob", "red")); // value 2 (< 3) -> returned
    place(g51.state, "B036", Z.board("bob", "red"), "bottom");
    const { match: m51 } = drive(
      rs,
      submit(rs, g51.wrap(g51.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => {
        if (p.prompt === "E051.choose_deck_3_4_5") return ["4"];
        if (p.prompt === "E051.junk_chosen_deck") return ["yes"];
        if (p.prompt === "E051.achieve_junk_set") return ["base"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m51.committed, Z.board("bob", "red"))).toEqual(["B036"]);
    expect(cardsOf(m51.committed, Z.deck(4))).toEqual([]);
    expect(cardsOf(m51.committed, Z.achievements("alice", 4))).toHaveLength(1);

    // E052 Lightning Rod: echo tucks 5, demand tucks 5 & returns top of tucked color, returns top, junks deck 6.
    const g52 = playingMatch(rs);
    place(g52.state, "E052", Z.board("alice", "blue"));
    place(g52.state, "B036", Z.board("alice", "red")); // extra factory so Bob is demanded
    place(g52.state, "B001", Z.board("bob", "red")); // Bob's top red
    place(g52.state, "E046", EZ.deck(5), "top"); // red 5 -> Alice echo tucks it, put another red 5 under it for Bob!
    place(g52.state, "E047", EZ.deck(5), "top"); // red 5 drawn by Alice echo; next is E046 red 5 drawn by Bob demand!
    const { match: m52 } = drive(rs, submit(rs, g52.wrap(g52.state), { type: "dogma", seat: "alice", color: "blue" }));
    expect(cardsOf(m52.committed, Z.board("bob", "red"))).toEqual(["E046"]); // B001 returned!
    expect(cardsOf(m52.committed, Z.deck(6))).toEqual([]);
  });

  test("E053 Thermometer, E054 Piano, and E055 Tuning Fork", () => {
    // E053 Thermometer foreseen: echo melds bottom green (skipped when 1 green card), loop repeats on yellow & foreseen red/purple!
    const g53 = playingMatch(rs);
    place(g53.state, "B007", Z.board("alice", "green")); // bottom green
    place(g53.state, "B020", Z.board("alice", "green")); // top green -> echo melds B007 to top!
    place(g53.state, "B004", Z.board("alice", "yellow")); // value 1 -> draws 2 -> yellow B018 (val 2) -> draws 3 -> red E026 (foreseen repeats!) -> draws 3 -> blue E032 (stops!)
    place(g53.state, "E032", EZ.deck(3), "top");
    place(g53.state, "E026", EZ.deck(3), "top");
    place(g53.state, "B018", EZ.deck(2), "top");
    const { match: m53 } = drive(rs, submitForeseen(rs, g53.state, "alice", "E053", "B046"), (p) => {
      if (p.prompt === "echoes.promote") return ["E053"];
      if (p.prompt.startsWith("echoes.foreseen_dogma")) return ["yes"];
      return p.options.slice(0, p.min).map((o) => o.id);
    });
    expect(cardsOf(m53.committed, Z.board("alice", "green")).at(-1)).toBe("B007");
    expect(cardsOf(m53.committed, Z.board("alice", "yellow")).at(-1)).toBe("B018");
    expect(cardsOf(m53.committed, Z.board("alice", "red")).at(-1)).toBe("E026");
    expect(cardsOf(m53.committed, Z.board("alice", "blue")).at(-1)).toBe("E032");

    // E054 Piano: 5 top cards of 5 distinct values (1,2,3,4,5) -> returns mandatory clamped score cards, draws & scores 1..5 ascending!
    const g54 = playingMatch(rs);
    place(g54.state, "B001", Z.board("alice", "red")); // 1
    place(g54.state, "B018", Z.board("alice", "yellow")); // 2
    place(g54.state, "B030", Z.board("alice", "green")); // 3
    place(g54.state, "B042", Z.board("alice", "blue")); // 4
    place(g54.state, "E054", Z.board("alice", "purple")); // 5
    place(g54.state, "B002", Z.score("alice"));
    place(g54.state, "B003", Z.score("alice")); // 2 score cards (< 5 -> clamped to 2!)
    place(g54.state, "B056", Z.hand("bob")); // value 6 -> echo draws 6!
    const { match: m54 } = drive(
      rs,
      submit(rs, g54.wrap(g54.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => p.options.map((o) => o.id),
    );
    expect(cardsOf(m54.committed, Z.hand("alice"))).toHaveLength(1);
    expect(cardsOf(m54.committed, Z.score("alice"))).toHaveLength(5);

    // E055 Tuning Fork: loop foreshadows 1 (<= top red 5 -> returns & repeats), then foreshadows 6 (> top 0 -> melds & stops!).
    const g55 = playingMatch(rs);
    place(g55.state, "E055", Z.board("alice", "purple"));
    place(g55.state, "B046", Z.board("alice", "red")); // top red = 5
    place(g55.state, "B001", Z.hand("alice")); // val 1 -> foreshadow -> draws red 1 (<= 5) -> returns & repeats!
    place(g55.state, "B058", Z.hand("alice")); // val 6 -> foreshadow -> draws yellow 6 (> 0) -> melds & stops!
    place(g55.state, "B002", EZ.deck(1), "top"); // red 1
    place(g55.state, "B059", EZ.deck(6), "top"); // yellow 6
    const { match: m55 } = drive(
      rs,
      submit(rs, g55.wrap(g55.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E055.foreshadow_hand") return [p.options.some((o) => o.id === "B001") ? "B001" : "B058"];
        if (p.prompt === "E055.repeat_effect") return ["yes"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(cardsOf(m55.committed, EZ.forecast("alice"))).toEqual(["B001", "B058"]);
    expect(cardsOf(m55.committed, Z.board("alice", "yellow"))).toEqual(["B059"]);
    expect(cardsOf(m55.committed, Z.deck(1))[0]).toBe("B002");

    // E055 B2c cleanup regression: when meld is cancelled by an interceptor, falls through to return + repeat_effect prompt.
    const cancelMeldPlugin = {
      manifest: {
        id: "cancelmeld",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "echoes"],
        interceptors: [{ id: "cancelmeld.block_meld", op: "meld", stage: "instead" as const, handler: "blockMeld" }],
      },
      cards: [],
      handlers: {
        blockMeld: () => ({ action: "cancel" as const, result: false }),
      },
    };
    const rsCancel = loadRuleset([basePlugin(), echoesPlugin(), cancelMeldPlugin]);
    const g55c = playingMatch(rsCancel);
    place(g55c.state, "E055", Z.board("alice", "purple"));
    place(g55c.state, "B058", Z.hand("alice")); // val 6
    place(g55c.state, "B001", Z.hand("alice")); // second card so repeat_effect prompt fires
    place(g55c.state, "B059", EZ.deck(6), "top"); // yellow 6 (> top yellow 0, but meld cancelled!)
    const seenPrompts: string[] = [];
    const { match: m55c } = drive(
      rsCancel,
      submit(rsCancel, g55c.wrap(g55c.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        seenPrompts.push(p.prompt);
        if (p.prompt === "E055.foreshadow_hand") return ["B058"];
        if (p.prompt === "E055.repeat_effect") return ["no"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
    );
    expect(seenPrompts).toContain("E055.repeat_effect");
    expect(cardsOf(m55c.committed, Z.board("alice", "yellow"))).toEqual([]);
    expect(cardsOf(m55c.committed, Z.deck(6))[0]).toBe("B059");
  });
});

// ---------------------------------------------------------------------------
// 7. Ground-Truth Hidden-Information Leak Tests
// ---------------------------------------------------------------------------

describe("Phase B2b — Ground-truth hidden-information leak tests", () => {
  test("E004/E018/E051 junk achievement never leaks hidden junk card IDs", () => {
    for (const [cardId, color, deckAge] of [
      ["E004", "yellow", "1"],
      ["E018", "yellow", "2"],
      ["E051", "green", "4"],
    ] as const) {
      const { state, wrap } = playingMatch(rs);
      const oracle = new ForecastLeakOracle(rs, ["alice", "bob"]);
      place(state, cardId, Z.board("alice", color));
      place(state, "B046", Z.board("alice", "red")); // maxAge 5
      place(state, "B096", Z.score("alice")); // 10
      place(state, "B097", Z.score("alice")); // 10
      place(state, "B098", Z.score("alice")); // 10 -> score 30
      place(state, "B037", Z.junk(4)); // hidden base 4
      place(state, "E036", Z.junk(4)); // hidden echoes 4
      oracle.observeState(state);

      drive(
        rs,
        submit(rs, wrap(state), { type: "dogma", seat: "alice", color }),
        (p) => {
          if (p.prompt.endsWith(".echo_foreshadow_1")) return ["no"];
          if (p.prompt.endsWith(".splay_left")) return [];
          if (p.prompt.endsWith(".choose_deck_3_4_5")) return [deckAge];
          if (p.prompt.endsWith(".achieve_junk_set")) return ["echoes"];
          if (p.prompt.includes("junk_")) return ["yes"];
          return p.options.slice(0, p.min).map((o) => o.id);
        },
        oracle,
      );
      expect(oracle.everKnown.get("alice")!.has("B037")).toBe(false);
      expect(oracle.everKnown.get("alice")!.has("E036")).toBe(false);
      expect(oracle.everKnown.get("bob")!.has("E036")).toBe(false);
      expect(oracle.everKnown.get(null)!.has("E036")).toBe(false);
    }
  });

  test("E031 Homing Pigeons never leaks activator's hand card IDs to demanded opponent or spectator", () => {
    const { state, wrap } = playingMatch(rs);
    const oracle = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(state, "E031", Z.board("alice", "green"));
    place(state, "B004", Z.board("alice", "yellow")); // ensure Bob is demanded
    place(state, "B001", Z.hand("alice")); // secret hand card (value 1)
    place(state, "B016", Z.hand("alice")); // secret hand card (value 2)
    place(state, "B002", Z.score("bob"));
    place(state, "B017", Z.score("bob"));
    place(state, "B018", Z.score("bob"));
    oracle.observeState(state);

    drive(
      rs,
      submit(rs, wrap(state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E031.splay_red_green_left" ? [] : p.options.slice(0, p.min).map((o) => o.id)),
      oracle,
    );
    expect(oracle.everKnown.get("bob")!.has("B001")).toBe(false);
    expect(oracle.everKnown.get("bob")!.has("B016")).toBe(false);
    expect(oracle.everKnown.get(null)!.has("B001")).toBe(false);
  });

  test("E035 Sunglasses (zero splayed colors) and E041 Globe (non-B/G/Y cards) never leak private hand cards", () => {
    const g35 = playingMatch(rs);
    const o35 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g35.state, "E035", Z.board("alice", "purple"));
    place(g35.state, "B001", Z.hand("alice"));
    place(g35.state, "B004", Z.hand("alice"));
    o35.observeState(g35.state);
    drive(rs, submit(rs, g35.wrap(g35.state), { type: "dogma", seat: "alice", color: "purple" }), undefined, o35);
    expect(o35.everKnown.get("bob")!.has("B001")).toBe(false);
    expect(o35.everKnown.get(null)!.has("B004")).toBe(false);

    const g41 = playingMatch(rs);
    const o41 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g41.state, "E041", Z.board("alice", "green"));
    place(g41.state, "B010", Z.hand("alice")); // blue
    place(g41.state, "B007", Z.hand("alice")); // green
    place(g41.state, "B004", Z.hand("alice")); // yellow
    place(g41.state, "B003", Z.hand("alice")); // red -> must NEVER leak!
    o41.observeState(g41.state);
    drive(
      rs,
      submit(rs, g41.wrap(g41.state), { type: "dogma", seat: "alice", color: "green" }),
      (p) => (p.prompt === "E041.return_all_hand" ? ["yes"] : p.options.map((o) => o.id)),
      o41,
    );
    expect(o41.everKnown.get("bob")!.has("B003")).toBe(false);
    expect(o41.everKnown.get(null)!.has("B003")).toBe(false);
  });

  test("E054 Piano (hand values) and E055 Tuning Fork (score values) never leak hidden opponent card IDs", () => {
    const g54 = playingMatch(rs);
    const o54 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g54.state, "E054", Z.board("alice", "purple"));
    place(g54.state, "B026", Z.hand("bob")); // hidden age 3
    place(g54.state, "B056", Z.hand("bob")); // hidden age 6
    o54.observeState(g54.state);
    drive(
      rs,
      submit(rs, g54.wrap(g54.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        expect(p.options.every((o) => /^\d+$/.test(o.id))).toBe(true);
        return [p.options[0]!.id];
      },
      o54,
    );
    expect(o54.everKnown.get("alice")!.has("B026")).toBe(false);
    expect(o54.everKnown.get("alice")!.has("B056")).toBe(false);
    expect(o54.everKnown.get(null)!.has("B056")).toBe(false);

    const g55 = playingMatch(rs);
    const o55 = new ForecastLeakOracle(rs, ["alice", "bob"]);
    place(g55.state, "E055", Z.board("alice", "purple"));
    place(g55.state, "B026", Z.score("bob")); // hidden age 3
    place(g55.state, "B056", Z.score("bob")); // hidden age 6
    o55.observeState(g55.state);
    drive(
      rs,
      submit(rs, g55.wrap(g55.state), { type: "dogma", seat: "alice", color: "purple" }),
      (p) => {
        if (p.prompt === "E055.echo_draw_score_value") {
          expect(p.options.every((o) => /^\d+$/.test(o.id))).toBe(true);
          return ["6"];
        }
        if (p.prompt === "E055.repeat_tuning_fork") return ["no"];
        return p.options.slice(0, p.min).map((o) => o.id);
      },
      o55,
    );
    expect(o55.everKnown.get("alice")!.has("B026")).toBe(false);
    expect(o55.everKnown.get("alice")!.has("B056")).toBe(false);
    expect(o55.everKnown.get(null)!.has("B056")).toBe(false);
  });
});
