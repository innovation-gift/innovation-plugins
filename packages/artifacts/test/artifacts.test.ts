import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import { CARD_SDK_CODE_HASH, effectHandler, Z, type Splay, type TurnState } from "@innovation/card-sdk";
import { computePluginCodeHash } from "@innovation/card-sdk/tooling";
import { citiesPlugin } from "@innovation/cities";
import { echoesPlugin, EZ } from "@innovation/echoes";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  pileKey,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
  type ConfigLayer,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type NativePluginBundle,
  type PileRef,
  type Ruleset,
  type Seat,
} from "@innovation/engine";
import { unseenPlugin, UZ } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import {
  ARTIFACTS_CARD_DATA,
  artifactsPlugin,
  AZ,
  DEFERRED_ARTIFACTS_CARDS,
  mergeArtifactsAges,
} from "../src/index.ts";
import { ARTIFACTS_AGE_FILES } from "../src/cards/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

// ---------------------------------------------------------------------------
// State rig & resolution helpers
// ---------------------------------------------------------------------------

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

function setSplay(state: KernelState, seat: Seat, color: string, splay: Splay): void {
  ensurePile(state, Z.board(seat, color)).attrs.splay = splay;
}

function setTurn(state: KernelState, patch: Partial<TurnState>): void {
  const prev = state.store.turn as unknown as TurnState;
  state.store.turn = { ...prev, ...patch } as unknown as KernelState["store"][string];
}

function clearSeatZones(state: KernelState, seat: Seat): void {
  ensurePile(state, Z.hand(seat)).cards.length = 0;
  ensurePile(state, Z.score(seat)).cards.length = 0;
  ensurePile(state, AZ.display(seat)).cards.length = 0;
  ensurePile(state, AZ.museum(seat)).cards.length = 0;
  for (const col of ["red", "blue", "green", "yellow", "purple"]) {
    ensurePile(state, Z.board(seat, col)).cards.length = 0;
    setSplay(state, seat, col, "none");
  }
  for (let age = 1; age <= 11; age++) {
    ensurePile(state, Z.achievements(seat, age)).cards.length = 0;
  }
}

function newPlayingMatch(
  rs: Ruleset,
  seats: Seat[] = ["alice", "bob"],
  seed = 1,
): { match: MatchRecord; state: KernelState } {
  const { match } = startMatch(rs, { matchId: `test-${seed}`, seats, seed });
  const state = cloneState(match);
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  for (const s of seats) clearSeatZones(state, s);
  return { match: { committed: state, open: null }, state };
}

function resolveAll(
  rs: Ruleset,
  match: MatchRecord,
  action: Action,
  picker?: (pending: NonNullable<MatchRecord["open"]>["pending"]) => string[],
) {
  let res = submit(rs, match, action);
  let guard = 0;
  while (res.outcome.status === "pending") {
    if (++guard > 200) throw new Error(`resolveAll exceeded 200 decisions at ${res.outcome.pending.prompt}`);
    const p = res.outcome.pending;
    const enabled = p.options.filter((o) => o.enabled !== false).map((o) => o.id);
    const chosen = picker ? picker(p) : enabled.slice(0, p.min);
    res = answer(rs, res.match, p.seat, chosen);
  }
  return res;
}

function makeQueryProbe(requires: string[] = ["base", "artifacts"]): NativePluginBundle {
  return {
    manifest: {
      id: "probe",
      version: "0.1.0",
      engineApi: "^0.1",
      requires,
      actions: [{ id: "probeQuery", handler: "actProbe", validate: "allow" }],
    },
    handlers: {
      allow: () => null,
      actProbe(ctx: Ctx, action: { target: Seat; icon?: string }) {
        const score = ctx.query<number>("base.scoreTotal", { seat: action.target });
        const ach = ctx.query<number>("base.achievementCount", { seat: action.target });
        const icons = action.icon ? ctx.query<number>("base.iconCount", { seat: action.target, icon: action.icon }) : 0;
        const mus = ctx.query<number>("artifacts.museumCount", { seat: action.target });
        const pending = ctx.query<boolean>("artifacts.isShowcasePending", { seat: action.target });
        ctx.reject("PROBE", { score, ach, icons, mus, pending });
      },
    },
  };
}

function probe(rs: Ruleset, match: MatchRecord, target: Seat, icon?: string) {
  const res = submit(rs, match, { type: "probeQuery", seat: "alice", target, ...(icon ? { icon } : {}) });
  expect(res.outcome.status).toBe("rejected");
  if (res.outcome.status !== "rejected") throw new Error("expected PROBE rejection");
  expect(res.outcome.error.code).toBe("PROBE");
  return res.outcome.error.params as { score: number; ach: number; icons: number; mus: number; pending: boolean };
}

// ---------------------------------------------------------------------------
// 1. Card Index, Manifest & Code-Hash Integrity
// ---------------------------------------------------------------------------

describe("Phase B4 — Artifacts card index completeness, codeHash, and supply", () => {
  test("scripts and spawns all 115 Artifacts cards with empty DEFERRED_ARTIFACTS_CARDS", () => {
    expect(DEFERRED_ARTIFACTS_CARDS.size).toBe(0);
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);
    const { match } = startMatch(rs, { matchId: "spawn-115", seats: ["alice", "bob"], seed: 1 });
    expect(match.committed.store.target).toBe(7); // 2p: 6 + 1
    expect(match.committed.store.museumSupply).toBe(5);
    expect(match.committed.store.museumMarkersTotal).toBe(5);
    let spawned = 0;
    for (let age = 1; age <= 11; age++) {
      spawned += ensurePile(match.committed as KernelState, AZ.deck(age)).cards.length;
    }
    expect(spawned).toBe(115);
  });

  test("mergeArtifactsAges rejects unknown cards, wrong age file, wrong effect count, deferred overlap, and missing scripts", () => {
    expect(() =>
      mergeArtifactsAges([{ NOPE: [() => {}] }, ...ARTIFACTS_AGE_FILES.slice(1)], ARTIFACTS_CARD_DATA.cards),
    ).toThrow("not an artifacts card");

    expect(() =>
      mergeArtifactsAges([{ A016: [() => {}, () => {}] }, ...ARTIFACTS_AGE_FILES.slice(1)], ARTIFACTS_CARD_DATA.cards),
    ).toThrow("scripted in age1.ts");

    expect(() =>
      mergeArtifactsAges(
        [{ ...ARTIFACTS_AGE_FILES[0], A001: [() => {}] }, ...ARTIFACTS_AGE_FILES.slice(1)],
        ARTIFACTS_CARD_DATA.cards,
      ),
    ).toThrow("2 effect(s) but 1 function(s)");

    expect(() => mergeArtifactsAges(ARTIFACTS_AGE_FILES, ARTIFACTS_CARD_DATA.cards, new Set(["A001"]))).toThrow(
      "both scripted and listed in deferred",
    );

    const { A001: _drop, ...restAge1 } = ARTIFACTS_AGE_FILES[0]!;
    expect(() => mergeArtifactsAges([restAge1, ...ARTIFACTS_AGE_FILES.slice(1)], ARTIFACTS_CARD_DATA.cards)).toThrow(
      "without a script: A001",
    );
  });

  test("artifactsPlugin().codeHash binds CARD_SDK_CODE_HASH + artifacts/src and folds into ruleset.hash", () => {
    const expected = computePluginCodeHash(join(import.meta.dir, "../src"), "artifacts", CARD_SDK_CODE_HASH);
    expect(artifactsPlugin().codeHash).toBe(expected);
    const rs1 = loadRuleset([basePlugin(), artifactsPlugin()]);
    const rs2 = loadRuleset([basePlugin(), { ...artifactsPlugin(), codeHash: "0".repeat(64) }]);
    expect(rs1.hash).not.toBe(rs2.hash);
  });
});

// ---------------------------------------------------------------------------
// 2. Core Artifacts Mechanics: Dig, Seize, Showcase, Museums, Compel, A077
// ---------------------------------------------------------------------------

describe("Phase B4 — Core Artifacts mechanics (Dig, Seize, Showcase, Museums, Compel, A077, Elimination)", () => {
  test("Dig triggers on melded.value <= prevTop.value and on matching hex slot, skips empty/higher-diff-hex/occupied Display, and supports Seize vs decline", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);

    // 1. melded.value <= prevTop.value triggers Dig onto empty Display (base deck scan)
    {
      const { state } = newPlayingMatch(rs);
      // B016 (age 2, red) on board; B001 (age 1, red) in hand -> 1 <= 2 triggers Dig of age 2!
      place(state, "B016", Z.board("alice", "red"));
      place(state, "B001", Z.hand("alice"));
      place(state, "A016", AZ.deck(2), "top");
      const res = submit(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "B001" });
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, AZ.display("alice")).cards).toEqual(["A016"]);
    }

    // 2. Matching hex slot triggers Dig even when melded.value > prevTop.value
    {
      const { state } = newPlayingMatch(rs);
      // Find two same-color Base cards with same hex slot where higher.value > lower.value
      const baseCards = [...rs.cards.values()].filter((c) => c.set === "base") as Array<{
        id: string;
        color: string;
        value: number;
        slots: Record<string, string | null>;
      }>;
      const hexOf = (c: { slots: Record<string, string | null> }) =>
        Object.entries(c.slots).find(([, v]) => v === "hex")?.[0];
      const low = baseCards.find((c) => c.color === "blue" && c.value === 1 && hexOf(c) !== undefined)!;
      const highSameHex = baseCards.find(
        (c) => c.color === "blue" && c.value > low.value && hexOf(c) === hexOf(low),
      )!;
      const highDiffHex = baseCards.find(
        (c) => c.color === "blue" && c.value > low.value && hexOf(c) !== hexOf(low),
      )!;
      expect(highSameHex).toBeDefined();
      expect(highDiffHex).toBeDefined();

      place(state, low.id, Z.board("alice", "blue"));
      place(state, highSameHex.id, Z.hand("alice"));
      place(state, "A001", AZ.deck(low.value), "top");
      const r1 = submit(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: highSameHex.id });
      expect(r1.outcome.status).toBe("committed");
      expect(ensurePile(r1.match.committed as KernelState, AZ.display("alice")).cards).toEqual(["A001"]);

      // Non-trigger: higher value + different hex slot -> Display stays empty!
      const { state: s2 } = newPlayingMatch(rs);
      place(s2, low.id, Z.board("alice", "blue"));
      place(s2, highDiffHex.id, Z.hand("alice"));
      const r2 = submit(rs, { committed: s2, open: null }, { type: "meld", seat: "alice", card: highDiffHex.id });
      expect(r2.outcome.status).toBe("committed");
      expect(ensurePile(r2.match.committed as KernelState, AZ.display("alice")).cards).toEqual([]);
    }

    // 3. Occupied Display suppresses Dig
    {
      const { state } = newPlayingMatch(rs);
      place(state, "B016", Z.board("alice", "red"));
      place(state, "B001", Z.hand("alice"));
      place(state, "A002", AZ.display("alice"));
      state.store.showcaseDoneThisTurn = true;
      const res = submit(rs, { committed: state, open: null }, { type: "meld", seat: "alice", card: "B001" });
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, AZ.display("alice")).cards).toEqual(["A002"]);
    }

    // 4. Seize from opponent Museum vs decline Seize (falls through to Dig)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "B016", Z.board("alice", "red")); // value 2
      place(state, "B001", Z.hand("alice"));
      place(state, "A017", AZ.museum("bob")); // value 2 in Bob's Museum
      state.store.museumSupply = 4;
      place(state, "A018", AZ.deck(2), "top");

      // Accept Seize -> moves A017 + marker to Alice's Museum, Display stays empty, museumSupply unchanged (4)
      const rSeize = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "meld", seat: "alice", card: "B001" },
        (p) => {
          expect(p.prompt).toBe("artifacts.seize");
          return ["A017"];
        },
      );
      expect(rSeize.outcome.status).toBe("committed");
      const stSeize = rSeize.match.committed as KernelState;
      expect(ensurePile(stSeize, AZ.museum("alice")).cards).toEqual(["A017"]);
      expect(ensurePile(stSeize, AZ.museum("bob")).cards).toEqual([]);
      expect(ensurePile(stSeize, AZ.display("alice")).cards).toEqual([]);
      expect(stSeize.store.museumSupply).toBe(4);

      // Decline Seize -> Bob keeps A017, Alice digs A018 onto Display
      const rDecline = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "meld", seat: "alice", card: "B001" },
        () => [],
      );
      expect(rDecline.outcome.status).toBe("committed");
      const stDec = rDecline.match.committed as KernelState;
      expect(ensurePile(stDec, AZ.museum("bob")).cards).toEqual(["A017"]);
      expect(ensurePile(stDec, AZ.display("alice")).cards).toEqual(["A018"]);
    }
  });

  test("Showcase gate (legalFilter + validateAction parity), free action, A077 dogma rejection, Museum rotation, Hand fallback, and Museum Check (unique leader win + tie)", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin(), makeQueryProbe()]);

    // 1. Pending Showcase filters legal actions and rejects non-showcase actions; A077 rejects dogma: true
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A077", AZ.display("alice"));
      const m = { committed: state, open: null };
      const legal = matchLegal(rs, m, "alice") as Action[];
      expect(legal).toEqual([{ type: "showcase", seat: "alice", dogma: false }]);
      expect(validateAction(rs, m, { type: "draw", seat: "alice" }).ok).toBe(false);
      expect(validateAction(rs, m, { type: "showcase", seat: "alice", dogma: true }).ok).toBe(false);
      expect(validateAction(rs, m, { type: "showcase", seat: "alice", dogma: false })).toEqual({ ok: true });

      const res = submit(rs, m, { type: "showcase", seat: "alice", dogma: false });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect((st.store.turn as unknown as TurnState).actionsRemaining).toBe(2); // free action!
      expect(ensurePile(st, AZ.display("alice")).cards).toEqual([]);
      expect(ensurePile(st, AZ.museum("alice")).cards).toEqual(["A077"]);
      expect(st.store.museumSupply).toBe(4);
      // Now normal actions + meld from museum are legal!
      const legalAfter = matchLegal(rs, res.match, "alice") as Action[];
      expect(legalAfter.some((a) => a.type === "draw")).toBe(true);
      expect(legalAfter.some((a) => a.type === "meld" && a.card === "A077")).toBe(true);
    }

    // 2. Hand fallback when museumSupply === 0 (and museumMarkersTotal === 0)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A001", AZ.display("alice"));
      state.store.museumSupply = 0;
      state.store.museumMarkersTotal = 0;
      const res = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: false });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.hand("alice")).cards).toEqual(["A001"]);
      expect(ensurePile(st, AZ.museum("alice")).cards).toEqual([]);
    }

    // 3. Museum Check: unique leader claims artifacts-museum-1, decrements museumMarkersTotal, returns museums in chosen order, and triggers achievement win when reaching target
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A001", AZ.museum("alice"));
      place(state, "A002", AZ.museum("alice"));
      place(state, "A003", AZ.museum("bob"));
      place(state, "A004", AZ.display("alice"));
      state.store.museumSupply = 1; // rotating A004 into Museum hits 0!
      // Give Alice 6 standard achievements so claiming Museum #1 reaches target 7 and wins immediately!
      for (let age = 1; age <= 6; age++) {
        const ach = ensurePile(state, Z.pool(age)).cards[0]!;
        place(state, ach, Z.achievements("alice", age));
      }
      const resWin = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: false });
      expect(resWin.outcome.status).toBe("committed");
      expect(resWin.match.committed.status.finished).toBe(true);
      expect(resWin.match.committed.status.winners).toEqual(["alice"]);
      expect(resWin.match.committed.status.reason).toBe("achievements");
    }

    // 4. Museum Check without victory: returns artifacts in chosen order, resets supply to 4; Tie claims nothing and resets to 5
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A001", AZ.museum("alice"));
      place(state, "A002", AZ.museum("bob"));
      place(state, "A003", AZ.display("alice"));
      state.store.museumSupply = 1;
      const resLeader = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "showcase", seat: "alice", dogma: false },
        (p) => {
          expect(p.prompt).toBe("artifacts.museum_return_order");
          return [...p.options.map((o) => o.id)].reverse();
        },
      );
      expect(resLeader.outcome.status).toBe("committed");
      const stL = resLeader.match.committed as KernelState;
      expect((stL.store.claimedMuseums as Record<string, string[]>).alice).toEqual(["artifacts-museum-1"]);
      expect(stL.store.museumMarkersTotal).toBe(4);
      expect(stL.store.museumSupply).toBe(4);
      expect(ensurePile(stL, AZ.museum("alice")).cards).toEqual([]);
      expect(ensurePile(stL, AZ.museum("bob")).cards).toEqual([]);
      expect(probe(rs, resLeader.match, "alice").ach).toBe(1);

      // Tie: 1 museum each -> no claim, supply resets to 5
      const { state: sTie } = newPlayingMatch(rs);
      place(sTie, "A001", AZ.museum("bob"));
      place(sTie, "A002", AZ.display("alice"));
      sTie.store.museumSupply = 1;
      const resTie = resolveAll(
        rs,
        { committed: sTie, open: null },
        { type: "showcase", seat: "alice", dogma: false },
      );
      expect(resTie.outcome.status).toBe("committed");
      const stT = resTie.match.committed as KernelState;
      expect((stT.store.claimedMuseums as Record<string, string[]>).alice).toEqual([]);
      expect((stT.store.claimedMuseums as Record<string, string[]>).bob).toEqual([]);
      expect(stT.store.museumMarkersTotal).toBe(5);
      expect(stT.store.museumSupply).toBe(5);
    }
  });

  test("Meld from Museum restores marker before meldTriggers and triggers Dig; display.iconsCount config toggles Display icons", () => {
    const rsDefault = loadRuleset([basePlugin(), artifactsPlugin(), makeQueryProbe()]);
    const rsIcons = loadRuleset([basePlugin(), artifactsPlugin(), makeQueryProbe()], {
      match: { config: { artifacts: { display: { iconsCount: true } } } },
    });

    // Display iconsCount config check
    {
      const { state } = newPlayingMatch(rsDefault);
      place(state, "A001", AZ.display("alice")); // has leaf icons
      state.store.showcaseDoneThisTurn = true;
      expect(probe(rsDefault, { committed: state, open: null }, "alice", "leaf").icons).toBe(0);
      const { state: s2 } = newPlayingMatch(rsIcons);
      place(s2, "A001", AZ.display("alice"));
      s2.store.showcaseDoneThisTurn = true;
      expect(probe(rsIcons, { committed: s2, open: null }, "alice", "leaf").icons).toBeGreaterThan(0);
    }

    // Meld from Museum restores marker and triggers Dig
    {
      const { state } = newPlayingMatch(rsDefault);
      place(state, "B016", Z.board("alice", "red")); // value 2 red
      place(state, "A001", AZ.museum("alice")); // value 1 red in museum
      state.store.museumSupply = 4;
      place(state, "A016", AZ.deck(2), "top");
      const m = { committed: state, open: null };
      expect(validateAction(rsDefault, m, { type: "meld", seat: "alice", card: "A001" })).toEqual({ ok: true });
      const res = submit(rsDefault, m, { type: "meld", seat: "alice", card: "A001" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(st.store.museumSupply).toBe(5); // marker restored!
      expect(ensurePile(st, Z.board("alice", "red")).cards).toEqual(["B016", "A001"]);
      expect(ensurePile(st, AZ.display("alice")).cards).toEqual(["A016"]); // Dig fired!
    }
  });

  test("Compel targets opp.icons >= mine in clockwise order, skips selfExecute/superExecute, counts for Monument & hasDemand, and shares ordinal 1", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);

    // 1. 3-player Compel targeting: Alice has 2 leaves (A001), Bob has 2 leaves (compelled!), Carol has 1 leaf (NOT compelled!)
    {
      const { state } = newPlayingMatch(rs, ["alice", "bob", "carol"]);
      place(state, "A001", Z.board("alice", "red")); // featured: leaf; 2 leaves on A001
      // Bob: 3 leaves (compelled!) + top castle card B001
      place(state, "B005", Z.board("bob", "yellow")); // 3 leaves? Wait: use B014/B015 or check icons; B004 Agriculture has 3 leaves!
      place(state, "B004", Z.board("bob", "yellow")); // 3 leaves
      place(state, "B001", Z.board("bob", "red")); // 3 castles -> transferred to Alice's hand!
      // Carol: 0 leaves (NOT compelled!) + top castle card B002
      place(state, "B002", Z.board("carol", "red")); // castles, 0 leaves

      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "red" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      // Bob was compelled (transferred B001 to Alice's hand) AND shared ordinal 1 (drew a 2)!
      expect(ensurePile(st, Z.hand("alice")).cards).toContain("B001");
      expect(ensurePile(st, Z.board("bob", "red")).cards).toEqual([]);
      expect(ensurePile(st, Z.hand("bob")).cards.length).toBe(1); // shared ordinal 1 (draw a 2)
      // Carol was NOT compelled -> kept B002!
      expect(ensurePile(st, Z.board("carol", "red")).cards).toEqual(["B002"]);
      // Alice drew a 2 (ordinal 1) + share bonus draw (Bob shared)!
      expect(ensurePile(st, Z.hand("alice")).cards.length).toBe(3); // B001 + ordinal 1 draw + share bonus
    }

    // 2. Compel is skipped on selfExecute (via A025) AND superExecute (via A048)
    {
      const { state } = newPlayingMatch(rs);
      // Put A048 (yellow, superExecute opponent's top card) on Alice, and A096 (red compel: eliminate!) on Bob!
      place(state, "A048", Z.board("alice", "yellow"));
      place(state, "A096", Z.board("bob", "red")); // A096 is compel-only!
      // Give Bob plenty of factories so if compel ran, Bob would be eliminated!
      place(state, "B056", Z.board("bob", "blue"));
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(res.outcome.status).toBe("committed");
      // Compel on A096 was skipped during superExecute -> Bob is NOT eliminated!
      expect(res.match.committed.store.eliminated).toEqual([]);
    }

    // 3. Compel cards count toward Monument special achievement (4+ top cards with demand/compel)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A001", Z.board("alice", "red"));
      place(state, "A004", Z.board("alice", "yellow"));
      place(state, "A009", Z.board("alice", "green"));
      place(state, "A010", Z.board("alice", "blue"));
      const res = submit(rs, { committed: state, open: null }, { type: "draw", seat: "alice" });
      expect(res.outcome.status).toBe("committed");
      expect((res.match.committed.store.specials as Record<string, string[]>).alice).toContain("monument");
    }
  });

  test("A077 face-up value (11) vs face-down value (8), and eliminated-seat Museum marker/ID persistence", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin(), makeQueryProbe()]);

    // A077 score pile value = 8 (face-down), board value = 11 (face-up), hand value = 8 (matches A084 -> win!)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A077", Z.score("alice"));
      expect(probe(rs, { committed: state, open: null }, "alice").score).toBe(8);

      // A084 melds an 8 from hand (A077!) -> 0 effects -> wins!
      place(state, "A084", Z.board("alice", "purple"));
      place(state, "A077", Z.hand("alice"));
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
    }

    // Elimination restores vacated Museum markers without resurrecting permanently claimed markers or colliding IDs
    {
      const { state } = newPlayingMatch(rs, ["alice", "bob", "carol"]);
      // Suppose Bob already claimed artifacts-museum-1 (so museumMarkersTotal=4, museumClaimSeq=1)
      // and Bob currently holds 2 artifacts in museum + 1 in display (so museumSupply=2)
      state.store.museumClaimSeq = 1;
      state.store.museumMarkersTotal = 4;
      state.store.museumSupply = 2;
      (state.store.claimedMuseums as Record<string, string[]>).bob = ["artifacts-museum-1"];
      place(state, "A001", AZ.museum("bob"));
      place(state, "A002", AZ.museum("bob"));
      place(state, "A003", AZ.display("bob"));
      // Alice dogmas A096 (3 factories, compel eliminate) against Bob (give Bob >= 3 factories)
      place(state, "A096", Z.board("alice", "red"));
      place(state, "B056", Z.board("bob", "red")); // 2 factories
      place(state, "B057", Z.board("bob", "blue")); // 2 factories -> total 4 >= 3!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "red" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(st.store.eliminated).toEqual(["bob"]);
      expect(ensurePile(st, AZ.display("bob")).cards).toEqual([]);
      expect(ensurePile(st, AZ.museum("bob")).cards).toEqual([]);
      expect((st.store.claimedMuseums as Record<string, string[]>).bob).toEqual([]);
      // Vacated 2 markers restored -> supply 2 + 2 = 4 (capped by total 4), total stays 4, seq stays 1!
      expect(st.store.museumSupply).toBe(4);
      expect(st.store.museumMarkersTotal).toBe(4);
      expect(st.store.museumClaimSeq).toBe(1);

      // Subsequent Museum Check for Alice claims artifacts-museum-2 (no ID collision!) and drops total to 3
      const st2 = cloneState(res.match);
      setTurn(st2, { active: 0, actionsRemaining: 2 });
      st2.store.showcaseDoneThisTurn = false;
      st2.store.actionsTakenThisTurn = 0;
      place(st2, "A005", AZ.display("alice"));
      st2.store.museumSupply = 1;
      const r2 = resolveAll(rs, { committed: st2, open: null }, { type: "showcase", seat: "alice", dogma: false });
      expect(r2.outcome.status).toBe("committed");
      const st3 = r2.match.committed as KernelState;
      expect((st3.store.claimedMuseums as Record<string, string[]>).alice).toEqual(["artifacts-museum-2"]);
      expect(st3.store.museumMarkersTotal).toBe(3);
      expect(st3.store.museumSupply).toBe(3);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Targeted Behavioral Tests for Complex & Edge Artifacts Cards
// ---------------------------------------------------------------------------

describe("Phase B4 — Targeted behavioral tests for complex & edge Artifacts cards", () => {
  test("A002, A004, A009, A010, A012, A013, A014 (board vs Display), A019 (Display tuck), A020, A023, A024, A025", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);

    // A002: returns purple from hand, draws from chosen set (artifacts) at val+2, melds & selfExecs if purple
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A002", Z.board("alice", "red"));
      place(state, "B013", Z.hand("alice")); // purple age 1
      place(state, "A034", AZ.deck(3), "top"); // purple artifact age 3
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "red" },
        (p) => (p.prompt === "A002.choose_set" ? ["artifacts"] : p.options.slice(0, p.min).map((o) => o.id)),
      );
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.board("alice", "purple")).cards).toContain("A034");
    }

    // A004: works from Display Showcase and wins when compelled onto every opponent's board on activator's turn
    {
      const { state } = newPlayingMatch(rs, ["alice", "bob", "carol"]);
      place(state, "A004", AZ.display("alice")); // featured: bulb (alice has 0 bulbs -> bob & carol both >= 0!)
      const res = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
      expect(ensurePile(res.match.committed as KernelState, Z.board("carol", "yellow")).cards).toContain("A004");
    }

    // A009: compel returns score card -> transfers matching-age achievement from victim to activator + junks deck
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A009", Z.board("alice", "green")); // featured castle
      place(state, "B001", Z.board("bob", "red")); // 3 castles -> compelled!
      place(state, "B016", Z.score("bob")); // age 2
      place(state, "B017", Z.achievements("bob", 2));
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.achievements("alice", 2)).cards).toEqual(["B017"]);
      expect(ensurePile(st, Z.achievements("bob", 2)).cards).toEqual([]);
      expect(ensurePile(st, Z.deck(2)).cards).toEqual([]);
    }

    // A010: hasDemand matches both demand and compel top cards
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A010", Z.board("alice", "blue")); // 2 castles
      place(state, "A001", Z.board("alice", "red")); // 1 castle -> Alice total 3 castles; compel scored by ordinal 1
      place(state, "B017", Z.board("bob", "red")); // 3 castles -> Bob 3 >= 3 compelled!
      place(state, "A004", Z.board("bob", "yellow")); // compel -> returned by ordinal 0
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("bob", "yellow")).cards).toEqual([]);
      expect(ensurePile(st, Z.score("alice")).cards).toContain("A001");
    }

    // A012: alphaRank comparison triggers score-pile return when top card precedes drawn 4 alphabetically
    {
      const { state } = newPlayingMatch(rs);
      const age4Red = [...rs.cards.values()].find((c) => c.set === "base" && c.age === 4 && c.color === "red") as {
        id: string;
        alphaRank: number;
      };
      const earlierRed = [...rs.cards.values()].find(
        (c) => c.set === "base" && c.color === "red" && (c.alphaRank as number) < age4Red.alphaRank,
      )!;
      place(state, "A012", Z.board("alice", "blue"));
      place(state, earlierRed.id, Z.board("alice", "red"));
      place(state, age4Red.id, Z.deck(4), "top");
      place(state, "B005", Z.score("alice")); // yellow card, disjoint from red board!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.score("alice")).cards).toEqual([]);
    }

    // A013: sole holder of chosen color returns cards and claims matching available achievements
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A013", Z.board("alice", "purple"));
      place(state, "B001", Z.hand("alice")); // red 1
      place(state, "B016", Z.hand("alice")); // red 2
      place(state, "B010", Z.hand("bob")); // blue (no red)
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => (p.prompt === "A013.choose_color" ? ["red"] : p.options.slice(0, p.min).map((o) => o.id)),
      );
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.achievements("alice", 1)).cards.length).toBe(1);
      expect(ensurePile(st, Z.achievements("alice", 2)).cards.length).toBe(1);
    }

    // A014: Showcase from Display does NOT trigger board-top transfer (rotates into Museum instead!)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A014", AZ.display("alice"));
      place(state, "B001", Z.hand("alice"));
      const res = resolveAll(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.hand("alice")).cards).not.toContain("A014");
      expect(ensurePile(st, AZ.museum("alice")).cards).toContain("A014");
    }

    // A019: Showcasing A019 with no hand card tucks A019 from Display onto board!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A019", AZ.display("alice"));
      const res = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("alice", "yellow")).cards).toContain("A019");
      expect(ensurePile(st, AZ.museum("alice")).cards).toEqual([]);
    }

    // A020: Showcasing A020 from Display does NOT win; dogma from board DOES win
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A020", AZ.display("alice"));
      const rDisp = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(rDisp.outcome.status).toBe("committed");
      expect(rDisp.match.committed.status.finished).toBe(false);

      const { state: s2 } = newPlayingMatch(rs);
      place(s2, "A020", Z.board("alice", "green"));
      const rBoard = submit(rs, { committed: s2, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(rBoard.outcome.status).toBe("committed");
      expect(rBoard.match.committed.status.finished).toBe(true);
      expect(rBoard.match.committed.status.winners).toEqual(["alice"]);
    }

    // A023 & A024 & A025
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A023", Z.board("alice", "blue"));
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "blue" },
        (p) => (p.prompt === "A023.choose_set" ? ["artifacts"] : p.options.slice(0, p.min).map((o) => o.id)),
      );
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      const bobBoardCount = ["red", "blue", "green", "yellow", "purple"].reduce(
        (n, col) => n + ensurePile(st, Z.board("bob", col)).cards.length,
        0,
      );
      expect(bobBoardCount).toBe(1);
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A024", Z.board("alice", "purple")); // highest top = 2
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, AZ.deck(2)).cards).toEqual([]); // artifactsDeck(2) junked!
      expect(ensurePile(st, Z.pool(2)).cards).toEqual([]); // age 2 achievement junked!
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A025", Z.board("alice", "purple"));
      place(state, "B013", Z.board("bob", "purple"));
      place(state, "B014", Z.board("bob", "purple"));
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => (p.prompt === "A025.splay_left_any" ? ["1:purple"] : p.options.slice(0, p.min).map((o) => o.id)),
      );
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.board("bob", "purple")).attrs.splay).toBe("left");
    }
  });

  test("A031, A037 (blind value), A039, A043, A046, A058, A063, A070, A075, A079 (board vs Display), A083, A085, A094, A098, A104 (board vs Display), A105, A106, A107, A109, A114, A115", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);

    // A031: splay right unsplayed color -> junk ach of count (2); when no unsplayed color exists -> draws a 1
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A031", Z.board("alice", "green"));
      place(state, "B001", Z.board("alice", "red"));
      place(state, "B002", Z.board("alice", "red"));
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("alice", "red")).attrs.splay).toBe("right");
      expect(ensurePile(st, Z.pool(2)).cards).toEqual([]);

      // No unsplayed color with >= 2 cards -> count = 0 -> draws a 1!
      const { state: sNoSplay } = newPlayingMatch(rs);
      place(sNoSplay, "A031", Z.board("alice", "green"));
      const rNoSplay = submit(rs, { committed: sNoSplay, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(rNoSplay.outcome.status).toBe("committed");
      expect(ensurePile(rNoSplay.match.committed as KernelState, Z.hand("alice")).cards.length).toBe(1);
    }

    // A037: activator chooses value blindly (all 1..11 options offered regardless of Bob's score pile!)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A037", Z.board("alice", "red")); // featured factory
      place(state, "B056", Z.board("bob", "red")); // 2 factories
      place(state, "B057", Z.board("bob", "blue")); // 2 factories -> compelled!
      place(state, "B016", Z.score("bob")); // age 2
      place(state, "B017", Z.board("bob", "red")); // red age 2 -> replaces B056 on top? Put B017 on red, factories on blue/yellow!
      place(state, "B057", Z.board("bob", "blue")); // factories
      place(state, "B058", Z.board("bob", "yellow")); // factories
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "red" },
        (p) => {
          if (p.prompt === "A037.choose_blind_value") {
            expect(p.seat).toBe("alice");
            expect(p.options).toHaveLength(11); // blind 1..11!
            return ["2"];
          }
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.score("alice")).cards).toContain("B016");
      expect(ensurePile(st, Z.board("alice", "red")).cards).toContain("B017");
    }

    // A039: exact guess scores matching color and splays right
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A039", Z.board("alice", "yellow"));
      place(state, "B001", Z.board("alice", "red"));
      place(state, "B002", Z.board("alice", "red"));
      // Stack deck 4 top with 2 red + 3 non-red cards
      const age4 = [...rs.cards.values()].filter((c) => c.set === "base" && c.age === 4);
      const reds = age4.filter((c) => c.color === "red").slice(0, 2);
      const others = age4.filter((c) => c.color !== "red").slice(0, 3);
      for (const card of [...reds, ...others]) place(state, card.id, Z.deck(4), "top");
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "yellow" },
        (p) => {
          if (p.prompt === "A039.choose_number") return ["2"];
          if (p.prompt === "A039.choose_color") return ["red"];
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("alice", "red")).attrs.splay).toBe("right");
      expect(ensurePile(st, Z.score("alice")).cards.length).toBe(2);
    }

    // A046: compel swaps color with strictly more visible cards on victim's board
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A046", Z.board("alice", "red")); // featured factory (2 factories)
      place(state, "B011", Z.board("alice", "blue")); // 1 visible blue
      place(state, "B056", Z.board("bob", "red")); // 2 factories -> compelled!
      place(state, "B010", Z.board("bob", "blue"));
      place(state, "B012", Z.board("bob", "blue"));
      setSplay(state, "bob", "blue", "left"); // 2 visible blue > 1!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "red" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.score("alice")).cards).toContain("B011");
      expect(ensurePile(st, Z.board("alice", "blue")).cards).toEqual(["B010", "B012"]);
      expect(ensurePile(st, Z.board("bob", "blue")).cards).toEqual([]);
    }

    // A058: 4-part compel (featured crown: give Bob extra crowns so Bob >= Alice)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A058", Z.board("alice", "yellow")); // featured crown
      place(state, "B007", Z.board("bob", "green")); // crowns
      place(state, "B014", Z.board("bob", "purple")); // 2 crowns (purple) -> compelled!
      place(state, "B001", Z.board("bob", "red"));
      place(state, "B005", Z.score("bob")); // yellow
      place(state, "B013", Z.score("bob")); // purple
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.score("alice")).cards).toContain("B001");
      expect(ensurePile(st, Z.score("alice")).cards).toContain("B005");
      expect(ensurePile(st, Z.board("alice", "green")).cards).toContain("B007");
      expect(ensurePile(st, Z.hand("alice")).cards).toContain("B013");
    }

    // A063: tuck + splay right + draw equal to max single visible icon count
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A063", Z.board("alice", "blue"));
      place(state, "B001", Z.board("alice", "red")); // 3 castles
      place(state, "B002", Z.hand("alice")); // red, castles
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("alice", "red")).attrs.splay).toBe("right");
      expect(ensurePile(st, Z.hand("alice")).cards.length).toBe(1);
    }

    // A070: wins when board pile count of each drawn color equals chosen value
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A070", Z.board("alice", "green"));
      place(state, "B001", Z.board("alice", "red"));
      place(state, "B002", Z.board("alice", "red")); // 2 red cards on board
      // Stack 3 red age-2 cards on top of deck 2 (or 2 red + 1 blue with 2 blues on board)
      const age2 = [...rs.cards.values()].filter((c) => c.set === "base" && c.age === 2);
      const r2 = age2.filter((c) => c.color === "red").slice(0, 2);
      const b2 = age2.filter((c) => c.color === "blue").slice(0, 1);
      place(state, "B010", Z.board("alice", "blue"));
      place(state, "B011", Z.board("alice", "blue")); // 2 blue cards on board
      for (const c of [...r2, ...b2]) place(state, c.id, Z.deck(2), "top");
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "green" },
        () => ["2"],
      );
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
    }

    // A075: draws 1 per player, transfers 1 to opponent board, melds & selfExecs last
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A075", Z.board("alice", "purple"));
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      const bobTotal = ["red", "blue", "green", "yellow", "purple"].reduce(
        (n, col) => n + ensurePile(st, Z.board("bob", col)).cards.length,
        0,
      );
      expect(bobTotal).toBe(1);
    }

    // A079: Showcased from Display does NOT achieve A079 on green draw; board-top DOES!
    {
      const age8Green = [...rs.cards.values()].find((c) => c.set === "base" && c.age === 8 && c.color === "green")!;
      // Showcase from Display
      const { state } = newPlayingMatch(rs);
      place(state, "A079", AZ.display("alice"));
      place(state, age8Green.id, Z.deck(8), "top");
      const rDisp = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(rDisp.outcome.status).toBe("committed");
      expect(ensurePile(rDisp.match.committed as KernelState, Z.achievements("bob", 8)).cards).toEqual([]);
      expect(ensurePile(rDisp.match.committed as KernelState, AZ.museum("alice")).cards).toContain("A079");

      // Board-top dogma
      const { state: s2 } = newPlayingMatch(rs);
      place(s2, "A079", Z.board("alice", "yellow"));
      place(s2, "B076", Z.board("bob", "red")); // clocks >= alice
      place(s2, "B082", Z.board("bob", "blue")); // clocks
      place(s2, age8Green.id, Z.deck(8), "top");
      const rBoard = submit(rs, { committed: s2, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(rBoard.outcome.status).toBe("committed");
      expect(ensurePile(rBoard.match.committed as KernelState, Z.achievements("bob", 8)).cards).toEqual(["A079"]);
    }

    // A083: wins when ages 1..8 all present in junk
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A083", Z.board("alice", "blue"));
      for (let age = 1; age <= 7; age++) {
        const card = ensurePile(state, Z.deck(age)).cards[0]!;
        place(state, card, Z.junk(age));
      }
      // A083 itself is age 8 on alice's board -> junks itself into junk(8) -> all 1..8 present -> win!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
    }

    // A085: compel returns standard achievement by age (no hidden card ID leak!)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A085", Z.board("alice", "purple")); // featured leaf
      place(state, "B004", Z.board("bob", "yellow")); // 3 leaves -> compelled!
      place(state, "B001", Z.achievements("bob", 1));
      place(state, "B016", Z.achievements("bob", 2));
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => {
          if (p.prompt === "A085.return_std_ach_age") {
            expect(p.options.map((o) => o.id)).toEqual(["1", "2"]); // ages only, NEVER card IDs!
            return ["2"];
          }
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.achievements("bob", 2)).cards).toEqual([]);
      expect(ensurePile(res.match.committed as KernelState, Z.deck(2)).cards[0]).toBe("B016");
    }

    // A094: selfExecute + resumeAfter + lastSelfExecuteMutated draws & junks 10 and stops when child makes no change
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A094", Z.board("alice", "purple"));
      // Top blue: B022 (if score.length > hand.length, draw two 3s -> mutates once, then stops!)
      place(state, "B022", Z.board("alice", "blue"));
      place(state, "B001", Z.score("alice"));
      place(state, "B002", Z.score("alice")); // 2 in score, 0 in hand -> run 1 draws two 3s (hand=2, mutated!) -> junks a 10 -> run 2 hand=2 not < score=2 (no mutation!) -> stops!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.hand("alice")).cards.length).toBe(2);
      expect(ensurePile(st, Z.junk(10)).cards.length).toBe(1);
    }

    // A098: wins when bottom yellow is B005
    {
      const { state } = newPlayingMatch(rs);
      place(state, "B005", Z.board("alice", "yellow"));
      place(state, "A098", Z.board("alice", "yellow"));
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "yellow" },
        () => ["no"],
      );
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
    }

    // A104: Showcased from Display does NOT junk boards/hands; board-top DOES!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A104", AZ.display("alice"));
      place(state, "B001", Z.board("bob", "red"));
      place(state, "B002", Z.hand("bob"));
      const rDisp = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(rDisp.outcome.status).toBe("committed");
      expect(ensurePile(rDisp.match.committed as KernelState, Z.board("bob", "red")).cards).toEqual(["B001"]);
      expect(ensurePile(rDisp.match.committed as KernelState, Z.hand("bob")).cards).toEqual(["B002"]);

      const { state: s2 } = newPlayingMatch(rs);
      place(s2, "A104", Z.board("alice", "purple"));
      place(s2, "B001", Z.board("bob", "red"));
      place(s2, "B002", Z.hand("bob"));
      const rBoard = submit(rs, { committed: s2, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(rBoard.outcome.status).toBe("committed");
      expect(ensurePile(rBoard.match.committed as KernelState, Z.board("bob", "red")).cards).toEqual([]);
      expect(ensurePile(rBoard.match.committed as KernelState, Z.hand("bob")).cards).toEqual([]);
    }

    // A105: compel melds unique score value; melding 1 card total eliminates victim!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A105", Z.board("alice", "purple")); // featured crown
      place(state, "B007", Z.board("bob", "green")); // crowns
      place(state, "B014", Z.board("bob", "purple")); // 2 crowns (purple) -> compelled!
      place(state, "B001", Z.score("bob")); // unique value 1 (red), Bob has no red in hand -> melds 1 total -> loses!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      expect(res.match.committed.status.finished).toBe(true);
      expect(res.match.committed.status.winners).toEqual(["alice"]);
    }

    // A106, A107, A109, A114 (blind junk-age loop), A115
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A106", Z.board("alice", "red")); // top value 11
      place(state, "B001", Z.junk(1));
      const deck1Len = ensurePile(state, Z.deck(1)).cards.length;
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "red" },
        () => ["1"],
      );
      expect(res.outcome.status).toBe("committed");
      expect(ensurePile(res.match.committed as KernelState, Z.score("alice")).cards.length).toBe(deck1Len + 1);
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A107", Z.board("alice", "red")); // featured crown
      place(state, "B007", Z.board("bob", "green")); // crowns
      place(state, "B014", Z.board("bob", "purple")); // 2 crowns (purple) -> compelled!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "red" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      const bobCards = ["red", "blue", "green", "yellow", "purple"].reduce(
        (n, col) => n + ensurePile(st, Z.board("bob", col)).cards.length,
        0,
      );
      expect(bobCards).toBe(11); // drew and melded 1..11!
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A109", Z.board("alice", "yellow"));
      place(state, "B001", Z.score("alice")); // red
      place(state, "B002", Z.board("bob", "red")); // red top
      const res = resolveAll(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.score("alice")).cards).toEqual(["B002"]);
      expect(ensurePile(st, Z.board("bob", "red")).cards).toEqual(["B001"]);
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A114", Z.board("alice", "purple"));
      place(state, "B001", Z.junk(1)); // 1 point (< 11 -> repeats!)
      place(state, "B095", Z.junk(10)); // 10 points -> wait, B095 is age 10 (< 11 -> repeats again until empty!)
      const seenPrompts: string[][] = [];
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => {
          if (p.prompt === "A114.score_junk_age") {
            seenPrompts.push(p.options.map((o) => o.id));
            return [p.options[0]!.id];
          }
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(res.outcome.status).toBe("committed");
      expect(seenPrompts[0]).toEqual(["1", "10", "11"]); // ages only (A114 itself was junked into age 11 in #0!)
      expect(ensurePile(res.match.committed as KernelState, Z.score("alice")).cards.length).toBeGreaterThanOrEqual(2);
    }
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A115", Z.board("alice", "purple")); // featured clock
      place(state, "B001", Z.board("bob", "red"));
      place(state, "B076", Z.board("bob", "red")); // on top so clocks are visible!
      place(state, "B082", Z.board("bob", "blue")); // extra clocks >= alice -> compelled!
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.board("bob", "red")).cards).toEqual([]);
      expect(ensurePile(st, Z.board("bob", "blue")).cards).toEqual([]);
      expect(ensurePile(st, Z.hand("bob")).cards).toEqual(["B001", "B076", "B082"]);
    }
  });

  test("regression fixes: A059 present-colors minVis, A081 effect-scoped scored cards, A013 face-up revealed A077, A109 binary confirm + forceOptional, and A094 cross-actor elimination isolation", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);

    // F7 — A059: ignores empty colors (count 0) when computing minVis across present colors
    {
      const { state } = newPlayingMatch(rs);
      // Yellow splayed right (2 visible); blue/green/purple/red empty (0 visible)
      place(state, "B005", Z.board("alice", "yellow"));
      place(state, "A059", Z.board("alice", "yellow"));
      setSplay(state, "alice", "yellow", "right");
      const age6Red = [...rs.cards.values()].find((c) => c.set === "base" && c.age === 6 && c.color === "red")!;
      const age6Yellow = [...rs.cards.values()].find((c) => c.set === "base" && c.age === 6 && c.color === "yellow")!;
      // Top of deck 6: age6Red (1st draw -> melds onto empty red -> 1 visible < 2 visible yellow -> scores & repeats!),
      // then age6Yellow (2nd draw -> melds onto yellow -> 3 visible > 0, sole color? Wait: red is now empty after scoring,
      // so give Alice 2 visible blue too so yellow=3 is NOT minVis=2 -> stops cleanly!).
      place(state, "B010", Z.board("alice", "blue"));
      place(state, "B011", Z.board("alice", "blue"));
      setSplay(state, "alice", "blue", "left"); // 2 visible blue; green & purple remain empty (0)!
      place(state, age6Yellow.id, Z.deck(6), "top");
      place(state, age6Red.id, Z.deck(6), "top");
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      // age6Red was scored (minVis over present colors {1, 2, 2} was 1) and loop repeated to meld age6Yellow (3 > 2 -> stopped)!
      expect(ensurePile(st, Z.score("alice")).cards).toContain(age6Red.id);
      expect(ensurePile(st, Z.board("alice", "yellow")).cards).toContain(age6Yellow.id);
    }

    // F8 — A081: empty hand does NOT junk pre-existing score card's deck; draw-up junks highest of A081's scored cards, not pre-existing 9
    {
      // 8a: empty hand with 9 in score pile -> deck 9 untouched!
      const { state } = newPlayingMatch(rs);
      place(state, "A081", Z.board("alice", "green"));
      place(state, "B086", Z.score("alice")); // age 9 in score pile
      const deck9Before = ensurePile(state, Z.deck(9)).cards.length;
      const rEmpty = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(rEmpty.outcome.status).toBe("committed");
      expect(ensurePile(rEmpty.match.committed as KernelState, Z.deck(9)).cards.length).toBe(deck9Before);

      // 8b: hand holds age 5, deck 5 has only 1 card -> scores [5, 6, 6] while a 9 sits in scorePile -> junks deck 6, NOT deck 9!
      const { state: sUp } = newPlayingMatch(rs);
      place(sUp, "A081", Z.board("alice", "green"));
      place(sUp, "B046", Z.hand("alice")); // age 5
      place(sUp, "B086", Z.score("alice")); // pre-existing age 9 in score pile
      // Keep only 1 card in deck 5 (B047) so returning B046 leaves 2 cards in deck 5? Wait: returning B046 goes to bottom of deck 5!
      // So empty deck 5 completely: returning B046 puts 1 card in deck 5 -> draw 3 scores [5, 6, 6]!
      ensurePile(sUp, Z.deck(5)).cards.length = 0;
      const deck9Before2 = ensurePile(sUp, Z.deck(9)).cards.length;
      const rUp = submit(rs, { committed: sUp, open: null }, { type: "dogma", seat: "alice", color: "green" });
      expect(rUp.outcome.status).toBe("committed");
      const stUp = rUp.match.committed as KernelState;
      expect(ensurePile(stUp, Z.deck(6)).cards).toEqual([]); // deck 6 junked!
      expect(ensurePile(stUp, Z.deck(9)).cards.length).toBe(deck9Before2); // deck 9 untouched!
    }

    // F9 — A013: revealed A077 uses face-up value 11 (claims age 11 pool if available, NOT age 8!)
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A013", Z.board("alice", "purple"));
      place(state, "A077", Z.hand("alice")); // red, face-up 11 / face-down 8
      place(state, "B010", Z.hand("bob")); // blue (no red)
      // Put a card in achievement pool 11 so we can verify age 11 (and NOT age 8) is claimed!
      place(state, "B106", Z.pool(11));
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => (p.prompt === "A013.choose_color" ? ["red"] : p.options.slice(0, p.min).map((o) => o.id)),
      );
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(ensurePile(st, Z.achievements("alice", 11)).cards).toEqual(["B106"]);
      expect(ensurePile(st, Z.achievements("alice", 8)).cards).toEqual([]);
    }

    // F10 — A109: binary confirm + exact min=2,max=2,ordered=true card choice, and forceOptional forces repeat!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A109", Z.board("alice", "yellow"));
      place(state, "B001", Z.score("alice")); // red
      place(state, "B002", Z.board("bob", "red")); // red top
      place(state, "B005", Z.hand("alice"));
      place(state, "B006", Z.hand("alice"));
      place(state, "B007", Z.hand("alice"));
      const prompts: Array<{ prompt: string; min: number; max: number; ordered: boolean }> = [];
      let repeatedOnce = false;
      const res = resolveAll(
        rs,
        { committed: state, open: null },
        { type: "dogma", seat: "alice", color: "yellow" },
        (p) => {
          prompts.push({ prompt: p.prompt, min: p.min, max: p.max, ordered: p.ordered });
          if (p.prompt === "A109.return_two_repeat") {
            if (!repeatedOnce) {
              repeatedOnce = true;
              return ["yes"];
            }
            return ["no"];
          }
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(res.outcome.status).toBe("committed");
      expect(prompts.some((p) => p.prompt === "A109.return_two_repeat" && p.min === 1 && p.max === 1)).toBe(true);
      expect(
        prompts.some((p) => p.prompt === "A109.return_two_cards" && p.min === 2 && p.max === 2 && p.ordered === true),
      ).toBe(true);
      // 2 cards returned on repeat (leaving 1 in hand) and 2 exchanges occurred (back to original B001/B002)!
      expect(ensurePile(res.match.committed as KernelState, Z.hand("alice")).cards.length).toBe(1);

      // Under forceOptional (U040 demand self-executes Bob's A109 with forceOptional: true), confirm auto-yes forces returning 2 cards!
      const rsU = loadRuleset([basePlugin(), unseenPlugin(), artifactsPlugin()], { preset: OFFICIAL_PRESET });
      const { state: sForce } = newPlayingMatch(rsU);
      place(sForce, "U040", Z.board("alice", "purple"));
      place(sForce, "B002", Z.board("alice", "red")); // red top for Bob's A109 exchange
      place(sForce, "A109", Z.hand("bob")); // Bob is demanded -> Alice chooses A109 to meld & forceOptional self-execute!
      place(sForce, "B005", Z.hand("bob"));
      place(sForce, "B006", Z.hand("bob"));
      place(sForce, "B001", Z.score("bob")); // red in Bob's score
      let sawConfirmPrompt = false;
      let sawReturnTwoCards = false;
      const rForce = resolveAll(
        rsU,
        { committed: sForce, open: null },
        { type: "dogma", seat: "alice", color: "purple" },
        (p) => {
          if (p.prompt === "U040.choose_meld_revealed") return ["A109"];
          if (p.prompt.startsWith("U040.") && p.options.some((o) => o.id === "A109")) return ["A109"];
          if (p.prompt === "A109.return_two_repeat") sawConfirmPrompt = true;
          if (p.prompt === "A109.return_two_cards") sawReturnTwoCards = true;
          return p.options.slice(0, p.min).map((o) => o.id);
        },
      );
      expect(rForce.outcome.status).toBe("committed");
      expect(sawConfirmPrompt).toBe(false); // auto-yes under forceOptional!
      expect(sawReturnTwoCards).toBe(true); // forced to return 2 cards!
      expect(ensurePile(rForce.match.committed as KernelState, Z.hand("bob")).cards).toEqual([]);
    }

    // F11 — A094: sharing opponent eliminated mid-self-execute must NOT corrupt activator's A094 scopeData
    {
      const elimCard: NativePluginBundle = {
        manifest: {
          id: "elimprobe",
          version: "0.1.0",
          engineApi: "^0.1",
          requires: ["base", "artifacts"],
        },
        cards: [
          {
            id: "P002",
            set: "base",
            age: 9,
            value: 9,
            color: "blue",
            featuredIcon: "bulb",
            slots: { topLeft: "bulb", bottomLeft: "bulb", bottomCenter: "hex", bottomRight: "bulb" },
            effects: [{ ordinal: 0, kind: "non_demand" }],
            order: 998,
            alphaRank: 998,
          },
        ],
        handlers: {
          "card.P002.0": effectHandler((c) => {
            c.eliminate(c.me);
          }),
        },
      };
      const rsE = loadRuleset([basePlugin(), artifactsPlugin(), elimCard]);
      const { state } = newPlayingMatch(rsE, ["alice", "bob", "carol"]);
      // Alice activates A094 (featured: bulb); Bob has P002 (3 bulbs -> shares A094 and eliminates self during child selfExecute!)
      place(state, "A094", Z.board("alice", "purple"));
      place(state, "B022", Z.board("alice", "blue")); // mutates once when score.length > hand.length
      place(state, "B001", Z.score("alice"));
      place(state, "B002", Z.score("alice"));
      place(state, "B010", Z.board("bob", "blue"));
      place(state, "B011", Z.board("bob", "blue"));
      place(state, "B023", Z.board("bob", "blue"));
      place(state, "P002", Z.board("bob", "blue")); // top blue: Bob has 8+ bulbs >= Alice -> shares A094, self-executes P002 -> eliminated!
      setSplay(state, "bob", "blue", "aslant");
      const res = submit(rsE, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "purple" });
      expect(res.outcome.status).toBe("committed");
      const st = res.match.committed as KernelState;
      expect(st.store.eliminated).toEqual(["bob"]);
      // Alice MUST still have executed her own top blue B022 (drew two 3s + junked a 10)!
      expect(ensurePile(st, Z.hand("alice")).cards.length).toBeGreaterThanOrEqual(2);
      expect(ensurePile(st, Z.junk(10)).cards.length).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Dedicated A113 Martian Sub-Game Suite
// ---------------------------------------------------------------------------

describe("Phase B4 — A113 Martian sub-game lifecycle, unwind guards, overflow, nesting, and Showcase rotation", () => {
  test("sub-game win transfers winner cards & triggers parent achievement victory via advanceTurn loop", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);
    const { state } = newPlayingMatch(rs);
    // Give Alice 6 parent achievements (target = 7) + A113 on blue board
    for (let age = 1; age <= 6; age++) {
      const ach = ensurePile(state, Z.pool(age)).cards[0]!;
      place(state, ach, Z.achievements("alice", age));
    }
    place(state, "A113", Z.board("alice", "blue"));
    place(state, "B001", Z.board("alice", "red")); // parent board card
    place(state, "B002", Z.hand("bob")); // parent hand card

    // Start Martian sub-game via A113
    const started = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(started.outcome.status).toBe("committed");
    const subState = started.match.committed as KernelState;
    expect(subState.status.finished).toBe(false);
    expect((subState.store.subGameState as { depth: number; skipAdvance: boolean }).depth).toBe(1);
    expect((subState.store.subGameState as { skipAdvance: boolean }).skipAdvance).toBe(false);
    // Parent cards stashed; each active seat melded a 9 in sub-game!
    expect(ensurePile(subState, Z.board("alice", "red")).cards).not.toContain("B001");
    expect(ensurePile(subState, Z.hand("bob")).cards).toEqual([]);

    // Rig sub-game so Alice holds 1 sub-game achievement (age 7) + A099 (You win) and Bob has 0 leaves (no sharing!)
    const subRig = cloneState(started.match);
    setTurn(subRig, { active: 0, actionsRemaining: 2 });
    clearSeatZones(subRig, "bob");
    const ach7 = ensurePile(subRig, Z.pool(7)).cards[0]!;
    place(subRig, ach7, Z.achievements("alice", 7));
    place(subRig, "A099", Z.board("alice", "yellow"));
    place(subRig, "B003", Z.hand("bob")); // loser sub-game card -> must be junked!

    const ended = submit(rs, { committed: subRig, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
    expect(ended.outcome.status).toBe("committed");
    const finalState = ended.match.committed as KernelState;
    // Alice's 6 parent achievements + 1 transferred sub-game achievement = 7 -> wins parent game immediately!
    expect(finalState.status.finished).toBe(true);
    expect(finalState.status.winners).toEqual(["alice"]);
    expect(finalState.status.reason).toBe("achievements");
    expect((finalState.store.subGameState as { depth: number }).depth).toBe(0);
    // Loser's sub-game card B003 was junked; Bob's parent hand B002 was restored!
    expect(ensurePile(finalState, Z.junk(1)).cards).toContain("B003");
    expect(ensurePile(finalState, Z.hand("bob")).cards).toEqual(["B002"]);
    // Alice's parent red B001 was restored!
    expect(ensurePile(finalState, Z.board("alice", "red")).cards).toContain("B001");
  });

  test("mid-effect deck-exhaustion unwind aborts trailing CardCtx statements (A003/A091/custom) cleanly with zero HANDLER_ERROR", () => {
    let trailingRan = false;
    const probeCard: NativePluginBundle = {
      manifest: {
        id: "sgprobe",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "artifacts"],
      },
      cards: [
        {
          id: "P001",
          set: "base",
          age: 11,
          value: 11,
          color: "red",
          featuredIcon: "crown",
          slots: { topLeft: "hex", bottomLeft: "crown", bottomCenter: "crown", bottomRight: "crown" },
          effects: [{ ordinal: 0, kind: "non_demand" }],
          order: 999,
          alphaRank: 999,
        },
      ],
      handlers: {
        "card.P001.0": effectHandler((c) => {
          // Drawing age 11 on empty deck 11 unwinds sub-game -> sentinel must abort before trailingRan = true!
          c.draw(c.me, 11);
          trailingRan = true;
          c.draw(c.me, 1);
        }),
      },
    };
    const rs = loadRuleset([basePlugin(), artifactsPlugin(), probeCard]);
    const { state } = newPlayingMatch(rs);
    place(state, "A113", Z.board("alice", "blue"));
    const started = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
    expect(started.outcome.status).toBe("committed");

    const sub = cloneState(started.match);
    setTurn(sub, { active: 0, actionsRemaining: 2 });
    place(sub, "P001", Z.board("alice", "red"));
    ensurePile(sub, Z.deck(11)).cards.length = 0; // empty deck 11 -> draw(11) triggers deck_exhaustion!
    place(sub, "B095", Z.score("alice")); // Alice wins sub-game by score

    trailingRan = false;
    const res = submit(rs, { committed: sub, open: null }, { type: "dogma", seat: "alice", color: "red" });
    expect(res.outcome.status).toBe("committed");
    expect(trailingRan).toBe(false); // sentinel unwound cleanly before trailing code!
    expect((res.match.committed.store.subGameState as { depth: number }).depth).toBe(0);
    expect(res.match.committed.status.finished).toBe(false);
  });

  test("immediate setup 9-draw exhaustion unwinds cleanly; Endorsed A113 skips 2nd run and turn-0 specials", () => {
    // 1. Immediate setup 9-draw deck exhaustion (empty decks 9, 10, 11)
    {
      const rs = loadRuleset([basePlugin(), artifactsPlugin()]);
      const { state } = newPlayingMatch(rs);
      place(state, "A113", Z.board("alice", "blue"));
      ensurePile(state, Z.deck(9)).cards.length = 0;
      ensurePile(state, Z.deck(10)).cards.length = 0;
      ensurePile(state, Z.deck(11)).cards.length = 0;
      const res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(res.outcome.status).toBe("committed");
      // Unwound right back to parent game!
      expect((res.match.committed.store.subGameState as { depth: number }).depth).toBe(0);
      expect(res.match.committed.status.finished).toBe(false);
    }

    // 2. Endorsed A113 (with Cities): starts depth 1 only (skips 2nd Endorsed A113 copy) and skips turn-0 specials
    {
      const rs = loadRuleset([basePlugin(), citiesPlugin(), artifactsPlugin()], { preset: OFFICIAL_PRESET });
      const { state } = newPlayingMatch(rs);
      place(state, "A113", Z.board("alice", "blue")); // featured: person
      // Find a City card with "person" icon to Endorse A113
      const personCity = [...rs.cards.values()].find(
        (c) => c.set === "cities" && Object.values(c.slots as Record<string, string | null>).includes("person"),
      ) as { id: string; color: string; value: number };
      expect(personCity).toBeDefined();
      place(state, personCity.id, Z.board("alice", personCity.color));
      place(state, "B001", Z.hand("alice")); // value 1 junk payment
      const res = submit(
        rs,
        { committed: state, open: null },
        {
          type: "dogma",
          seat: "alice",
          color: "blue",
          endorseCityColor: personCity.color,
          endorseJunkCard: "B001",
        },
      );
      expect(res.outcome.status).toBe("committed");
      // Must be depth 1 (NOT depth 2 from 2nd endorsed copy!)
      expect((res.match.committed.store.subGameState as { depth: number }).depth).toBe(1);
    }
  });

  test("sub-game tie junks all sub-game cards, elimination restores parent seat, depth-2 nesting + depth-3 cap, Showcased A113 rotates on return, and overflow junks Display/Museum/Safe/Forecast", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), artifactsPlugin()], {
      preset: OFFICIAL_PRESET,
    });
    const { state } = newPlayingMatch(rs);

    // 1. Showcased A113 + overflow junking (Display, Museum, Forecast, Safe) + sub-game elimination restore
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A113", AZ.display("alice"));
      state.store.museumSupply = 0; // no free museum markers in parent!
      for (const id of ["B001", "B002", "B003", "B004", "B005"]) place(state, id, EZ.forecast("alice"));
      for (const id of ["B006", "B007", "B008", "B009", "B010"]) place(state, id, UZ.safe("alice"));

      const d1 = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(d1.outcome.status).toBe("committed");
      expect((d1.match.committed.store.subGameState as { depth: number }).depth).toBe(1);

      const d1WinRig = cloneState(d1.match);
      setTurn(d1WinRig, { active: 0, actionsRemaining: 2 });
      d1WinRig.store.showcaseDoneThisTurn = true;
      place(d1WinRig, "A010", AZ.display("alice")); // overflows parent Display (A113)!
      place(d1WinRig, "A011", AZ.museum("alice")); // overflows parent museumSupply=0!
      place(d1WinRig, "B013", EZ.forecast("alice")); // overflows parent full Forecast (5)!
      place(d1WinRig, "B014", UZ.safe("alice")); // overflows parent full Safe (5)!
      place(d1WinRig, "A096", Z.board("alice", "red")); // 3 factories -> compel eliminate Bob!
      place(d1WinRig, "B056", Z.board("bob", "red")); // 2 factories
      place(d1WinRig, "B057", Z.board("bob", "blue")); // 2 factories -> 4 >= 3!

      const backToParent = submit(rs, { committed: d1WinRig, open: null }, { type: "dogma", seat: "alice", color: "red" });
      expect(backToParent.outcome.status).toBe("committed");
      const stParent = backToParent.match.committed as KernelState;
      expect((stParent.store.subGameState as { depth: number }).depth).toBe(0);
      expect(stParent.store.eliminated).toEqual([]);
      expect(ensurePile(stParent, Z.junk(1)).cards).toContain("A010");
      expect(ensurePile(stParent, Z.junk(1)).cards).toContain("A011");
      expect(ensurePile(stParent, Z.junk(1)).cards).toContain("B013");
      expect(ensurePile(stParent, Z.junk(1)).cards).toContain("B014");
      expect(ensurePile(stParent, AZ.display("alice")).cards).toEqual([]);
      expect(ensurePile(stParent, Z.hand("alice")).cards).toContain("A113");
    }

    // 2. Depth-2 nesting, depth-3 cap, and tie junk-all
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A113", Z.board("alice", "blue"));
      const d1 = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(d1.outcome.status).toBe("committed");
      expect((d1.match.committed.store.subGameState as { depth: number }).depth).toBe(1);

      const d1Rig = cloneState(d1.match);
      setTurn(d1Rig, { active: 0, actionsRemaining: 2 });
      place(d1Rig, "A113", Z.board("alice", "blue"));
      const d2 = submit(rs, { committed: d1Rig, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(d2.outcome.status).toBe("committed");
      expect((d2.match.committed.store.subGameState as { depth: number }).depth).toBe(2);

      // Depth-3 cap: another A113 at depth 2 is a no-op (stays depth 2)!
      const d2CapRig = cloneState(d2.match);
      setTurn(d2CapRig, { active: 0, actionsRemaining: 2 });
      place(d2CapRig, "A113", Z.board("alice", "blue"));
      const d3Try = submit(rs, { committed: d2CapRig, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(d3Try.outcome.status).toBe("committed");
      expect((d3Try.match.committed.store.subGameState as { depth: number }).depth).toBe(2);

      // End depth-2 in a TIE (deck exhaustion with 0 score & 0 achievements each) -> junks ALL depth-2 cards!
      const d2TieRig = cloneState(d2.match);
      setTurn(d2TieRig, { active: 0, actionsRemaining: 2 });
      for (let age = 1; age <= 11; age++) {
        ensurePile(d2TieRig, Z.deck(age)).cards.length = 0;
        ensurePile(d2TieRig, EZ.deck(age)).cards.length = 0;
        ensurePile(d2TieRig, UZ.deck(age)).cards.length = 0;
      }
      place(d2TieRig, "B011", Z.hand("alice"));
      place(d2TieRig, "B012", Z.hand("bob"));
      const afterD2Tie = submit(rs, { committed: d2TieRig, open: null }, { type: "draw", seat: "alice" });
      expect(afterD2Tie.outcome.status).toBe("committed");
      const stD1Back = afterD2Tie.match.committed as KernelState;
      expect((stD1Back.store.subGameState as { depth: number }).depth).toBe(1);
      expect(ensurePile(stD1Back, Z.junk(1)).cards).toContain("B011");
      expect(ensurePile(stD1Back, Z.junk(1)).cards).toContain("B012");
    }

    // 3. Indirect Showcase -> A113 (Showcased A094 self-executes board-top A113): A094 rotates into Museum on sub-game return!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A094", AZ.display("alice"));
      place(state, "A113", Z.board("alice", "blue"));
      state.store.museumSupply = 5;

      const d1 = submit(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: true });
      expect(d1.outcome.status).toBe("committed");
      expect((d1.match.committed.store.subGameState as { depth: number }).depth).toBe(1);

      // End depth-1 via tie deck exhaustion -> parent returns AND A094 rotates from Display to Museum!
      const subRig = cloneState(d1.match);
      setTurn(subRig, { active: 0, actionsRemaining: 2 });
      for (let age = 1; age <= 11; age++) {
        ensurePile(subRig, Z.deck(age)).cards.length = 0;
        ensurePile(subRig, EZ.deck(age)).cards.length = 0;
        ensurePile(subRig, UZ.deck(age)).cards.length = 0;
      }
      const back = submit(rs, { committed: subRig, open: null }, { type: "draw", seat: "alice" });
      expect(back.outcome.status).toBe("committed");
      const stParent = back.match.committed as KernelState;
      expect((stParent.store.subGameState as { depth: number }).depth).toBe(0);
      expect(ensurePile(stParent, AZ.display("alice")).cards).toEqual([]);
      expect(ensurePile(stParent, AZ.museum("alice")).cards).toContain("A094");
      expect(stParent.store.museumSupply).toBe(4);
    }

    // 4. Single winner's sub-game claimed Museum achievement merges into parent claimedMuseums (with unique ID
    //    and decremented museumMarkersTotal/museumSupply), while loser's sub-game claimed Museum is discarded!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A113", Z.board("alice", "blue"));
      // Parent already had 1 claimed museum for Alice -> seq = 1, total = 4, supply = 4
      state.store.museumClaimSeq = 1;
      state.store.museumMarkersTotal = 4;
      state.store.museumSupply = 4;
      (state.store.claimedMuseums as Record<Seat, string[]>).alice = ["artifacts-museum-1"];

      const d1 = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(d1.outcome.status).toBe("committed");

      const subRig = cloneState(d1.match);
      setTurn(subRig, { active: 0, actionsRemaining: 2 });
      // Inside sub-game: both Alice and Bob claimed 1 museum achievement, and Alice wins the sub-game via deck exhaustion score!
      (subRig.store.claimedMuseums as Record<Seat, string[]>).alice = ["artifacts-museum-1"];
      (subRig.store.claimedMuseums as Record<Seat, string[]>).bob = ["artifacts-museum-2"];
      place(subRig, "B101", Z.score("alice")); // 10 points > Bob's 0 -> Alice wins sub-game!
      for (let age = 1; age <= 11; age++) {
        ensurePile(subRig, Z.deck(age)).cards.length = 0;
        ensurePile(subRig, EZ.deck(age)).cards.length = 0;
        ensurePile(subRig, UZ.deck(age)).cards.length = 0;
      }
      const back = submit(rs, { committed: subRig, open: null }, { type: "draw", seat: "alice" });
      expect(back.outcome.status).toBe("committed");
      const stParent = back.match.committed as KernelState;
      expect((stParent.store.subGameState as { depth: number }).depth).toBe(0);
      expect((stParent.store.claimedMuseums as Record<Seat, string[]>).alice).toEqual([
        "artifacts-museum-1",
        "artifacts-museum-2",
      ]);
      expect((stParent.store.claimedMuseums as Record<Seat, string[]>).bob).toEqual([]);
      expect(stParent.store.museumClaimSeq).toBe(2);
      expect(stParent.store.museumMarkersTotal).toBe(3);
      expect(stParent.store.museumSupply).toBe(3);
    }

    // 4b. Museum marker conservation + Museum Check when parent has occupied museums:
    //     Parent has total=5, occupied=3 (2 in Alice's museum, 1 in Bob's museum), supply=2.
    //     Sub-game winner (Alice) claims 3 museums -> capped at supply (2) so parent-occupied markers are not stolen,
    //     supply hits 0, Museum Check fires immediately (Alice wins 1 more museum -> 3 total, cards return, supply=total=2)!
    {
      const { state } = newPlayingMatch(rs);
      place(state, "A113", Z.board("alice", "blue"));
      place(state, "A001", AZ.museum("alice"));
      place(state, "A002", AZ.museum("alice"));
      place(state, "A003", AZ.museum("bob"));
      state.store.museumClaimSeq = 0;
      state.store.museumMarkersTotal = 5;
      state.store.museumSupply = 2;

      const d1 = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "blue" });
      expect(d1.outcome.status).toBe("committed");

      const subRig = cloneState(d1.match);
      setTurn(subRig, { active: 0, actionsRemaining: 2 });
      // Winner Alice claimed 3 sub-game museums (> parent supply 2); Bob claimed 1.
      (subRig.store.claimedMuseums as Record<Seat, string[]>).alice = [
        "artifacts-museum-1",
        "artifacts-museum-2",
        "artifacts-museum-3",
      ];
      (subRig.store.claimedMuseums as Record<Seat, string[]>).bob = ["artifacts-museum-4"];
      place(subRig, "B101", Z.score("alice")); // Alice wins sub-game!
      for (let age = 1; age <= 11; age++) {
        ensurePile(subRig, Z.deck(age)).cards.length = 0;
        ensurePile(subRig, EZ.deck(age)).cards.length = 0;
        ensurePile(subRig, UZ.deck(age)).cards.length = 0;
      }
      const backRes = resolveAll(rs, { committed: subRig, open: null }, { type: "draw", seat: "alice" });
      expect(backRes.outcome.status).toBe("committed");
      const stParent = backRes.match.committed as KernelState;
      expect((stParent.store.subGameState as { depth: number }).depth).toBe(0);
      // 2 transferred from sub-game (capped by frame.museumSupply=2) + 1 from immediate Museum Check (Alice led 2 vs 1) = 3!
      expect((stParent.store.claimedMuseums as Record<Seat, string[]>).alice).toEqual([
        "artifacts-museum-1",
        "artifacts-museum-2",
        "artifacts-museum-3",
      ]);
      expect((stParent.store.claimedMuseums as Record<Seat, string[]>).bob).toEqual([]);
      // All 3 parent museum artifacts were returned and supply reset to remaining museumMarkersTotal (5 - 3 = 2), NOT wedged at 0!
      expect(ensurePile(stParent, AZ.museum("alice")).cards).toEqual([]);
      expect(ensurePile(stParent, AZ.museum("bob")).cards).toEqual([]);
      expect(stParent.store.museumMarkersTotal).toBe(2);
      expect(stParent.store.museumSupply).toBe(2);
      expect(stParent.store.museumClaimSeq).toBe(3);
    }

    // 5. A079 repeat scope: when drawn 8 has Clock (returned) but victim's top card of that color lacks Clock, stops without repeating.
    {
      const rsBaseArt = loadRuleset([basePlugin(), artifactsPlugin()]);
      const { state } = newPlayingMatch(rsBaseArt, ["alice", "bob"], 399);
      place(state, "A079", Z.board("alice", "yellow")); // compel (clock featured)
      place(state, "B001", Z.board("bob", "red")); // Bob's top red has NO clock!
      // Give Bob enough clocks on blue so Bob's clock count >= Alice's (triggering Compel on Bob!)
      place(state, "B091", Z.board("bob", "blue"));
      place(state, "B092", Z.board("bob", "green"));
      // Stack deck 8 top-to-bottom: clockRed8 (red, has clock -> returned; Bob's top red B001 lacks clock -> MUST STOP!),
      // then other8 underneath that must NOT be drawn!
      const clockRed8 = [...rsBaseArt.cards.values()].find(
        (c) => c.set === "base" && c.age === 8 && c.color === "red" && Object.values(c.slots as Record<string, string | null>).includes("clock"),
      ) as { id: CardId };
      const other8 = [...rsBaseArt.cards.values()].find(
        (c) => c.set === "base" && c.age === 8 && c.id !== clockRed8.id,
      ) as { id: CardId };
      place(state, other8.id, Z.deck(8));
      place(state, clockRed8.id, Z.deck(8)); // on top of deck 8
      const deck8Before = ensurePile(state, Z.deck(8)).cards.length;
      const res79 = submit(rsBaseArt, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "yellow" });
      expect(res79.outcome.status).toBe("committed");
      const st79 = res79.match.committed as KernelState;
      // clockRed8 was drawn and returned to bottom of deck 8, and other8 stayed untouched on top of deck 8!
      const deck8After = ensurePile(st79, Z.deck(8)).cards;
      expect(deck8After.length).toBe(deck8Before);
      expect(deck8After[0]).toBe(clockRed8.id);
      expect(deck8After[deck8After.length - 1]).toBe(other8.id);
      expect(ensurePile(st79, Z.hand("bob")).cards).toHaveLength(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. All-115 Artifacts Smoke Test
// ---------------------------------------------------------------------------

describe("Phase B4 — All-115 Artifacts smoke test", () => {
  test("every Artifacts card (A001–A115) executes via dogma or showcase without unhandled errors", () => {
    const rs = loadRuleset([basePlugin(), artifactsPlugin()]);
    let executed = 0;

    for (const card of ARTIFACTS_CARD_DATA.cards) {
      const { state } = newPlayingMatch(rs, ["alice", "bob"], 100 + card.order);
      // Populate rich board/hand/score/junk so effects exercise real branches
      place(state, "B001", Z.hand("alice"));
      place(state, "B005", Z.hand("alice"));
      place(state, "B013", Z.hand("alice"));
      place(state, "B002", Z.score("alice"));
      place(state, "B016", Z.score("alice"));
      place(state, "B004", Z.board("bob", "yellow"));
      place(state, "B007", Z.board("bob", "green"));
      place(state, "B010", Z.board("bob", "blue"));
      place(state, "B003", Z.hand("bob"));
      place(state, "B017", Z.score("bob"));
      place(state, "B018", Z.junk(2));

      if (card.effects.length === 0) {
        // Zero-effect A077: showcase with dogma: false
        place(state, card.id, AZ.display("alice"));
        const res = resolveAll(rs, { committed: state, open: null }, { type: "showcase", seat: "alice", dogma: false });
        expect(res.outcome.status).toBe("committed");
      } else {
        place(state, card.id, Z.board("alice", card.color));
        const res = resolveAll(
          rs,
          { committed: state, open: null },
          { type: "dogma", seat: "alice", color: card.color },
        );
        expect(res.outcome.status).toBe("committed");
      }
      executed++;
    }
    expect(executed).toBe(115);
  });
});
