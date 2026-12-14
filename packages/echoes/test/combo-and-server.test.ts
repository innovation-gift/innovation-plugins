import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import { Z, type TurnState } from "@innovation/card-sdk";
import {
  answer,
  loadRuleset,
  matchLegal,
  matchView,
  pileKey,
  redactEvent,
  startMatch,
  submit,
  type Action,
  type CardId,
  type ConfigLayer,
  type KernelState,
  type MatchRecord,
  type MatchView,
  type PileRef,
  type Ruleset,
  type Seat,
  type Visibility,
} from "@innovation/engine";
import {
  createServer,
  PluginRegistry,
  SqliteMatchStore,
  verifyReplayBundle,
  type ReplayBundle,
} from "@innovation/server";
import { unseenPlugin, UZ } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import { echoesPlugin, EZ } from "../src/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

function cloneState(m: MatchRecord): KernelState {
  return structuredClone(m.committed) as KernelState;
}

function removeEverywhere(state: KernelState, card: CardId): void {
  for (const pile of Object.values(state.piles)) {
    const idx = pile.cards.indexOf(card);
    if (idx !== -1) pile.cards.splice(idx, 1);
  }
}

function ensurePile(state: KernelState, ref: PileRef): { ref: PileRef; cards: CardId[]; attrs: Record<string, unknown> } {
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

function setSplay(state: KernelState, seat: Seat, color: string, splay: string): void {
  ensurePile(state, Z.board(seat, color)).attrs.splay = splay;
}

function setTurn(state: KernelState, patch: Partial<TurnState>): void {
  const prev = state.store.turn as unknown as TurnState;
  state.store.turn = { ...prev, ...patch } as unknown as KernelState["store"][string];
}

type AnyKEvent = Parameters<typeof redactEvent>[0];
function outcomeEvents(outcome: { status: string; events?: readonly AnyKEvent[] }): readonly AnyKEvent[] {
  return outcome.events ?? [];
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

function comboGroundTruthCanSeeCards(
  rs: Ruleset,
  ownerCanSeeSafe: boolean,
  ref: PileRef,
  viewer: Seat | null,
): boolean {
  const zone = rs.zones.get(ref.zone);
  if (!zone) return false;
  if (ref.zone === "safe" && ownerCanSeeSafe && viewer !== null && ref.seat === viewer) return true;
  if (zone.cards === "all") return true;
  if (zone.cards === "owner") return viewer !== null && ref.seat === viewer;
  return false;
}

describe("Phase B2a — presets/official.json compatibility & [base, unseen, echoes] combo", () => {
  test("presets/official.json loads cleanly with [base], [base, unseen], [base, echoes], and [base, unseen, echoes]", () => {
    const base = basePlugin();
    const unseen = unseenPlugin();
    const echoes = echoesPlugin();

    expect(() => loadRuleset([base], { preset: OFFICIAL_PRESET })).not.toThrow();
    expect(() => loadRuleset([base, unseen], { preset: OFFICIAL_PRESET })).not.toThrow();
    expect(() => loadRuleset([base, echoes], { preset: OFFICIAL_PRESET })).not.toThrow();

    const combo = loadRuleset([base, unseen, echoes], { preset: OFFICIAL_PRESET });
    expect(combo.slots.get("setup.deal")?.winner.plugin).toBe("echoes");
    expect(combo.slots.get("draw.selectDeck")?.winner.plugin).toBe("echoes");
    expect(combo.hooks.get("meldTriggers")?.map((h) => h.id)).toEqual(["echoes.promote"]);
  });

  test("[base, unseen, echoes] without preset fails closed with RULE_CONFLICT on setup.deal / draw.selectDeck", () => {
    expect(() => loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin()])).toThrow(/RULE_CONFLICT/);
  });

  test("[base, unseen, echoes] + official preset: +2 target, safe + forecast active together, anonymity tracking, promote + foreseenDogma, U090 off-board echo isolation, and zero leaks", () => {
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin()], { preset: OFFICIAL_PRESET });
    const { match } = startMatch(rs, { matchId: "combo-1", seats: ["alice", "bob"], seed: 42 });

    // +2 achievement target: base 2p (6) + unseen (1) + echoes (1) = 8!
    expect(match.committed.store.target).toBe(8);
    expect(match.committed.store.specialPool as string[]).toContain("unseen-anonymity");
    expect(match.committed.store.specialPool as string[]).toContain("echoes-destiny");

    // Set up a rich cross-expansion state:
    // - Alice has U090 (top purple, super-executes a secret from safe!) on board
    // - Alice has E001 (red, echo: tuck a 1) in SAFE (off-board secret!)
    // - Alice has E038 (yellow) and a splayed-left RED board pile with a DIFFERENT red echo? Wait: E001 is the only red echo in B2a,
    //   so put E032 (blue, echo: drawAndForeshadow 4) in SAFE, and E043 (blue, echo: drawAndForeshadow 5) on Alice's blue board!
    //   When U090 super-executes E032 from SAFE, ONLY E032's echo (drawAndForeshadow 4) must run — E043's echo (drawAndForeshadow 5) on board MUST NOT run!
    const state = cloneState(match);
    setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
    place(state, "U090", Z.board("alice", "green"));
    place(state, "B004", Z.board("alice", "yellow")); // 3 leaves so Bob does not share E032's echo
    place(state, "E032", UZ.safe("alice"));
    place(state, "E043", Z.board("alice", "blue")); // unrelated top blue echo card on board!
    place(state, "E038", EZ.deck(4), "top"); // E032 echo draws echoes 4 -> E038 into forecast!
    place(state, "E114", EZ.deck(11), "top");
    const echoes5Before = [...state.piles[pileKey(EZ.deck(5))]!.cards]; // If E043 echo wrongly ran, it would draw from echoesDeck(5)!
    place(state, "B001", UZ.safe("bob"));
    place(state, "B002", EZ.forecast("bob"));

    // Run U090 dogma: super-executes E032 from safe!
    let res = submit(rs, { committed: state, open: null }, { type: "dogma", seat: "alice", color: "green" });
    // Drive any pending choices deterministically (choosing index 0 for secret, declining optional return in E032).
    const allEvents: AnyKEvent[] = [...outcomeEvents(res.outcome)];
    const allCardIds = new Set(rs.cards.keys());
    const everKnown = new Map<Seat | null, Set<CardId>>([
      ["alice", new Set()],
      ["bob", new Set()],
      [null, new Set()],
    ]);
    const recordKnownFromState = (s: KernelState) => {
      for (const pile of Object.values(s.piles)) {
        for (const v of ["alice", "bob", null] as const) {
          if (comboGroundTruthCanSeeCards(rs, false, pile.ref, v)) {
            for (const c of pile.cards) everKnown.get(v)!.add(c);
          }
        }
      }
    };
    const recordKnownFromEvents = (evs: readonly Parameters<typeof redactEvent>[0][]) => {
      for (const ev of evs) {
        if (ev.type === "move" || ev.type === "reveal") {
          for (const v of ["alice", "bob", null] as const) {
            if (ev.visibleTo === "all" || (Array.isArray(ev.visibleTo) && v !== null && ev.visibleTo.includes(v))) {
              everKnown.get(v)!.add(ev.card);
            }
          }
        }
      }
    };
    const checkNoLeaks = (s: KernelState, m: MatchRecord, evs: readonly Parameters<typeof redactEvent>[0][]) => {
      recordKnownFromState(s);
      recordKnownFromEvents(evs);
      for (const v of ["alice", "bob", null] as const) {
        const view = matchView(rs, m, v);
        const known = everKnown.get(v)!;
        for (const str of collectStrings(view)) {
          if (allCardIds.has(str) && !known.has(str)) {
            throw new Error(`COMBO LEAK in view for viewer=${String(v)}: ${str}`);
          }
        }
        for (const ev of evs) {
          const red = redactEvent(ev, v);
          if (!red) continue;
          for (const str of collectStrings(red)) {
            if (allCardIds.has(str) && !known.has(str)) {
              throw new Error(`COMBO LEAK in event for viewer=${String(v)}: ${str}`);
            }
          }
        }
      }
    };

    recordKnownFromState(state);
    while (res.outcome.status === "pending") {
      checkNoLeaks(res.match.open!.previewState as KernelState, res.match, outcomeEvents(res.outcome));
      const pending = res.match.open!.pending;
      let picked: string[];
      if (pending.prompt === "U090.choose_u090_mode") {
        // Safeguard a pool card instead of drawing age 11 so E114 stays in echoesDeck(11).
        picked = ["safeguard_pool"];
      } else if (pending.prompt === "U090.reveal_secret_u090") {
        // Reveal & super-execute E032 at index 0 in safe(alice).
        picked = ["0"];
      } else if (pending.prompt === "E032.return_bonus_forecast") {
        picked = [];
      } else {
        picked =
          pending.min === 0
            ? []
            : pending.options.filter((o) => o.enabled !== false).slice(0, pending.min).map((o) => o.id);
      }
      res = answer(rs, res.match, pending.seat, picked);
      allEvents.push(...outcomeEvents(res.outcome));
    }
    expect(res.outcome.status).toBe("committed");
    checkNoLeaks(res.match.committed, res.match, outcomeEvents(res.outcome));

    // E032's echo ran (ONLY E038 is in Alice's forecast), and E043's echo on board DID NOT run (echoesDeck(5) & E114 unchanged)!
    expect(res.match.committed.piles[pileKey(EZ.forecast("alice"))]!.cards).toEqual(["E038"]);
    expect(res.match.committed.piles[pileKey(EZ.deck(5))]!.cards).toEqual(echoes5Before);
    expect(res.match.committed.piles[pileKey(EZ.deck(11))]!.cards).toContain("E114");
    // Bob's secret B001 and forecast B002 stayed completely unknown to Alice and spectator!
    expect(everKnown.get("alice")!.has("B001")).toBe(false);
    expect(everKnown.get("alice")!.has("B002")).toBe(false);
    expect(everKnown.get(null)!.has("B001")).toBe(false);
    expect(everKnown.get(null)!.has("B002")).toBe(false);

    // Also verify unseen-anonymity flag + echoes.promote + foreseenDogma work together:
    // Alice has E030 (age 3) in forecast and melds age-4 B036 -> promotes E030 -> foreseenDogma achieves E030 -> sets everClaimedStandard!
    const s2 = cloneState(res.match);
    setTurn(s2, { active: 0, actionsRemaining: 2 });
    place(s2, "B036", Z.hand("alice"));
    place(s2, "E030", EZ.forecast("alice"));
    place(s2, "B056", Z.score("alice")); // 6
    place(s2, "B066", Z.score("alice")); // 7
    place(s2, "B016", Z.score("alice")); // 2 -> score 15 (+ bonus 3 = 18 >= 15)
    place(s2, "B026", Z.deck(3), "top"); // red age 3 (Alice has tied top 4s B036 & E043 -> draws Base)

    let r2 = submit(rs, { committed: s2, open: null }, { type: "meld", seat: "alice", card: "B036" });
    expect(r2.outcome.status).toBe("pending");
    expect(r2.match.open!.pending.prompt).toBe("echoes.promote");
    r2 = answer(rs, r2.match, "alice", ["E030"]);
    expect(r2.outcome.status).toBe("pending");
    expect(r2.match.open!.pending.prompt).toBe("echoes.foreseen_dogma:E030");
    r2 = answer(rs, r2.match, "alice", ["yes"]);
    expect(r2.outcome.status).toBe("pending");
    expect(r2.match.open!.pending.prompt).toBe("E030.echo_draw_age");
    r2 = answer(rs, r2.match, "alice", ["3"]);
    expect(r2.outcome.status).toBe("pending");
    expect(r2.match.open!.pending.prompt).toBe("E030.meld_echo_card");
    r2 = answer(rs, r2.match, "alice", ["B026"]);
    expect(r2.outcome.status).toBe("committed");
    // E030 achieved via achieveCard inside foreseenDogma -> unseen's afterStandardAchieve marked everClaimedStandard!
    expect((r2.match.committed.store.everClaimedStandard as Record<Seat, boolean>).alice).toBe(true);
  });
});

describe("Phase B2a — Server HTTP+SSE+SQLite restart and replay with [base, unseen, echoes] + presets/official.json", () => {
  test("creates match with official preset, streams SSE, restarts SQLite cleanly mid-match, verifies replay bundle, and rejects codeHash drift", async () => {
    const dbPath = join(tmpdir(), `innovation-b2a-combo-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    const makeRegistry = (echoes = echoesPlugin()) =>
      new PluginRegistry({
        plugins: [basePlugin(), unseenPlugin(), echoes],
        presets: { official: OFFICIAL_PRESET },
      });

    let srv = createServer({
      store: new SqliteMatchStore(dbPath),
      registry: makeRegistry(),
    });

    async function req<T = unknown>(
      app: typeof srv.app,
      method: string,
      path: string,
      opts: { token?: string; body?: unknown } = {},
    ): Promise<{ status: number; body: T }> {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers["Content-Type"] = "application/json";
      const res = await app.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers,
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        }),
      );
      return { status: res.status, body: (await res.json()) as T };
    }

    try {
      const created = await req<{ matchId: string; joinCodes: Record<string, string> }>(srv.app, "POST", "/matches", {
        body: { seats: ["alice", "bob"], plugins: ["base", "unseen", "echoes"], preset: "official" },
      });
      expect(created.status).toBe(201);
      const matchId = created.body.matchId;

      const tokens: Record<Seat, string> = {};
      for (const seat of ["alice", "bob"]) {
        const joined = await req<{ token: string }>(srv.app, "POST", `/matches/${matchId}/join`, {
          body: { joinCode: created.body.joinCodes[seat] },
        });
        expect(joined.status).toBe(200);
        tokens[seat] = joined.body.token;
      }

      // Open SSE stream for bob.
      const sseRes = await srv.app.fetch(
        new Request(`http://localhost/matches/${matchId}/stream`, {
          method: "GET",
          headers: { Authorization: `Bearer ${tokens.bob}` },
        }),
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      const bobStreamSeqs: number[] = [];
      let sseBuf = "";
      const pumpSse = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            sseBuf += decoder.decode(value, { stream: true });
            const blocks = sseBuf.split("\n\n");
            sseBuf = blocks.pop() ?? "";
            for (const block of blocks) {
              const idLine = block.split("\n").find((l) => l.startsWith("id: "));
              if (idLine) bobStreamSeqs.push(Number(idLine.slice(4)));
            }
          }
        } catch {
          // stream closed on restart/shutdown
        }
      })();

      // Complete both initial melds + take several turn actions (including a restart mid-match!).
      let cmdSeq = 0;
      const playStep = async (app: typeof srv.app) => {
        const aSnap = await req<{
          version: number;
          view: MatchView;
          legalActions: Action[];
          resolution: { resolutionId: string; choiceIndex: number } | null;
        }>(app, "GET", `/matches/${matchId}`, { token: tokens.alice });
        expect(aSnap.status).toBe(200);
        if (aSnap.body.view.status.finished) return true;

        if (aSnap.body.resolution && aSnap.body.view.pending) {
          const chooser = aSnap.body.view.pending.seat;
          const cSnap =
            chooser === "alice"
              ? aSnap
              : await req<typeof aSnap.body>(app, "GET", `/matches/${matchId}`, { token: tokens[chooser]! });
          const pending = cSnap.body.view.pending!;
          if (!pending.own) throw new Error("expected chooser to see own pending choice");
          const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
          const selected = enabled.slice(0, pending.min);
          const ans = await req<{ view: MatchView }>(app, "POST", `/matches/${matchId}/commands`, {
            token: tokens[chooser],
            body: {
              commandId: `cmd-${++cmdSeq}`,
              resolutionId: cSnap.body.resolution!.resolutionId,
              choiceIndex: cSnap.body.resolution!.choiceIndex,
              selected,
            },
          });
          expect(ans.status).toBe(200);
          return ans.body.view.status.finished;
        }

        let actor: Seat = "alice";
        let actions = aSnap.body.legalActions;
        let expectedVersion = aSnap.body.version;
        if (actions.length === 0) {
          const bSnap = await req<typeof aSnap.body>(app, "GET", `/matches/${matchId}`, { token: tokens.bob });
          actor = "bob";
          actions = bSnap.body.legalActions;
          expectedVersion = bSnap.body.version;
        }
        // Prefer dogma/meld/draw deterministically so we exercise expansion cards and finish quickly.
        const chosen =
          actions.find((a) => a.type === "initial_meld") ??
          actions.find((a) => a.type === "achieve") ??
          actions.find((a) => a.type === "meld") ??
          actions.find((a) => a.type === "draw") ??
          actions[0]!;
        const { seat: _omit, ...clientAction } = chosen as Record<string, unknown>;
        const res = await req<{ view: MatchView }>(app, "POST", `/matches/${matchId}/commands`, {
          token: tokens[actor],
          body: { commandId: `cmd-${++cmdSeq}`, expectedVersion, action: clientAction },
        });
        expect(res.status).toBe(200);
        return res.body.view.status.finished;
      };

      // Play 6 commands on server instance 1.
      for (let i = 0; i < 6; i++) {
        if (await playStep(srv.app)) break;
      }

      // Close SSE and restart server from SQLite!
      srv.close();
      await pumpSse;
      expect(bobStreamSeqs.length).toBeGreaterThan(0);
      for (let i = 1; i < bobStreamSeqs.length; i++) {
        expect(bobStreamSeqs[i]!).toBe(bobStreamSeqs[i - 1]! + 1);
      }

      // Restart with drifted echoes codeHash -> must fail closed with RULESET_MISMATCH on match load!
      const driftedSrv = createServer({
        store: new SqliteMatchStore(dbPath),
        registry: makeRegistry({ ...echoesPlugin(), codeHash: "0".repeat(64) }),
      });
      try {
        const driftedSnap = await req<{ error: { code: string } }>(driftedSrv.app, "GET", `/matches/${matchId}`, {
          token: tokens.alice,
        });
        expect(driftedSnap.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(driftedSnap.body)).toContain("RULESET_MISMATCH");
      } finally {
        driftedSrv.close();
      }

      // Restart with matching registry -> resumes cleanly and plays to completion!
      srv = createServer({
        store: new SqliteMatchStore(dbPath),
        registry: makeRegistry(),
      });
      const afterRestart = await req<{ view: MatchView }>(srv.app, "GET", `/matches/${matchId}`, {
        token: tokens.alice,
      });
      expect(afterRestart.status).toBe(200);
      expect(afterRestart.body.view.store.target).toBe(8);

      let finished = afterRestart.body.view.status.finished;
      for (let i = 0; i < 1200 && !finished; i++) {
        finished = await playStep(srv.app);
      }
      expect(finished).toBe(true);

      // Verify replay bundle with matching registry and confirm codeHash drift fails closed!
      const replayRes = await req<ReplayBundle>(srv.app, "GET", `/matches/${matchId}/replay`, {
        token: tokens.alice,
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.preset).toEqual(OFFICIAL_PRESET);
      const verified = verifyReplayBundle(makeRegistry(), replayRes.body);
      expect(verified.status.finished).toBe(true);

      expect(() => verifyReplayBundle(makeRegistry({ ...echoesPlugin(), codeHash: "0".repeat(64) }), replayRes.body)).toThrow(
        /RULESET_MISMATCH/,
      );
    } finally {
      srv.close();
      const { rmSync } = await import("node:fs");
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }
  }, 60_000);
});
