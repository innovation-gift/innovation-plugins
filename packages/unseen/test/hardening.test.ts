import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basePlugin } from "@innovation/base";
import {
  answer,
  hashData,
  loadRuleset,
  matchLegal,
  matchView,
  nextInt,
  pileKey,
  redactEvent,
  seedToState,
  startMatch,
  submit,
  validateAction,
  type Action,
  type CardId,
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
import { unseenPlugin } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle for [base, unseen]
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
}

function unseenGroundTruthVis(
  ruleset: Ruleset,
  ownerCanSee: boolean,
  state: KernelState,
  ref: PileRef,
  viewer: Seat | null,
): { cards: boolean; count: boolean } {
  const zone = ruleset.zones.get(ref.zone);
  if (!zone) return { cards: false, count: false };
  let cards = staticCanSee(zone.cards, viewer, ref.seat);
  const count = staticCanSee(zone.count, viewer, ref.seat);
  if (ref.zone === "safe" && ownerCanSee && viewer !== null && ref.seat === viewer) {
    cards = true;
  }
  if (!state.status.finished && viewer !== null && ref.seat !== undefined) {
    if (ref.zone === "hand" || ref.zone === "score" || (ref.zone === "safe" && ownerCanSee)) {
      const stack = (state.store.delegatedViewer as Array<{ owner: Seat; viewer: Seat }>) ?? [];
      if (stack.some((entry) => entry.owner === ref.seat && entry.viewer === viewer)) {
        cards = true;
      }
    }
  }
  return { cards, count };
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectStrings(v, out);
    }
  }
  return out;
}

class UnseenLeakOracle {
  readonly ruleset: Ruleset;
  readonly ownerCanSee: boolean;
  readonly viewers: ReadonlyArray<Seat | null>;
  readonly allCardIds: ReadonlySet<string>;
  readonly everKnown = new Map<Seat | null, Set<CardId>>();

  constructor(ruleset: Ruleset, seats: readonly Seat[], ownerCanSee: boolean) {
    this.ruleset = ruleset;
    this.ownerCanSee = ownerCanSee;
    this.viewers = [...seats, null];
    this.allCardIds = new Set(ruleset.cards.keys());
    for (const v of this.viewers) this.everKnown.set(v, new Set());
  }

  observeState(state: KernelState): void {
    for (const pile of Object.values(state.piles)) {
      for (const viewer of this.viewers) {
        const vis = unseenGroundTruthVis(this.ruleset, this.ownerCanSee, state, pile.ref, viewer);
        if (vis.cards) {
          const known = this.everKnown.get(viewer)!;
          for (const card of pile.cards) known.add(card);
        }
      }
    }
  }

  observeEvents(events: readonly AnyKEvent[]): void {
    for (const ev of events) {
      if (ev.type === "reveal") {
        for (const viewer of this.viewers) {
          if (ev.visibleTo === "all" || (Array.isArray(ev.visibleTo) && viewer !== null && ev.visibleTo.includes(viewer))) {
            this.everKnown.get(viewer)!.add(ev.card);
          }
        }
      } else if (ev.type === "move") {
        for (const viewer of this.viewers) {
          if (ev.visibleTo === "all" || (Array.isArray(ev.visibleTo) && viewer !== null && ev.visibleTo.includes(viewer))) {
            this.everKnown.get(viewer)!.add(ev.card);
          }
        }
      }
    }
  }

  private assertNoUnknownCardIds(viewer: Seat | null, payload: unknown, context: string): void {
    const known = this.everKnown.get(viewer)!;
    const strings = collectStrings(payload);
    for (const s of strings) {
      // Check both exact card IDs and card-ID-prefixed prompts like "U030.choose_safe_4"
      if (this.allCardIds.has(s) && !known.has(s)) {
        throw new Error(`LEAK (${context}) for viewer=${String(viewer)}: unseen card ${s}`);
      }
      const dot = s.indexOf(".");
      if (dot > 0) {
        const prefix = s.slice(0, dot);
        if (this.allCardIds.has(prefix) && !known.has(prefix)) {
          throw new Error(`LEAK (${context}) for viewer=${String(viewer)}: prompt prefix leaked unseen card ${prefix} in ${s}`);
        }
      }
    }
  }

  assertViewClean(state: KernelState, view: MatchView, viewer: Seat | null, context: string): void {
    // 1. Check every pile in the view matches ground-truth visibility (no hidden cards shown).
    for (const pv of view.piles) {
      const ref: PileRef = { zone: pv.zone, ...(pv.seat !== undefined ? { seat: pv.seat } : {}), ...(pv.key !== undefined ? { key: pv.key } : {}) };
      const vis = unseenGroundTruthVis(this.ruleset, this.ownerCanSee, state, ref, viewer);
      if (!vis.cards && pv.cards !== undefined) {
        throw new Error(`LEAK (${context}): hidden pile ${pileKey(ref)} exposed cards to viewer=${String(viewer)}`);
      }
    }
    // 2. Check no unknown card ID appears anywhere in view (piles, pending options/prompt, store).
    this.assertNoUnknownCardIds(viewer, view, context);
  }

  assertEventsClean(events: readonly AnyKEvent[], viewer: Seat | null, context: string): void {
    for (const ev of events) {
      const red = redactEvent(ev, viewer);
      if (red === null) continue;
      if ("seq" in (red as Record<string, unknown>)) {
        throw new Error(`LEAK (${context}): raw seq leaked in RedactedEvent`);
      }
      this.assertNoUnknownCardIds(viewer, red, `${context}:event:${red.type}`);
    }
  }

  assertLegalClean(legal: readonly unknown[], viewer: Seat | null, context: string): void {
    this.assertNoUnknownCardIds(viewer, legal, `${context}:legal`);
  }
}

function makeSeats(n: number): Seat[] {
  return ["alice", "bob", "cara", "dave", "erin"].slice(0, n);
}

function makeRng(seed: number): (maxExclusive: number) => number {
  let st = seedToState(seed);
  return (maxExclusive: number) => {
    const out = nextInt(st, maxExclusive);
    st = out.nextState;
    return out.value;
  };
}

function pickRandomAnswer(
  randInt: (maxExclusive: number) => number,
  pending: NonNullable<MatchRecord["open"]>["pending"],
): string[] {
  const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
  const max = Math.min(pending.max, enabled.length);
  const min = Math.min(pending.min, max);
  const count = min === max ? min : min + randInt(max - min + 1);
  const pool = [...enabled];
  const picked: string[] = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    const idx = randInt(pool.length);
    picked.push(pool.splice(idx, 1)[0]!);
  }
  return picked;
}

describe("Phase B1b — [base, unseen] Fuzz-to-termination, leak property oracle, and server replay", () => {
  test("kernel fuzz matrix: 12 seeded 2–5p [base, unseen] games across configs terminate cleanly, replay identically, and satisfy validateAction parity", () => {
    const matrix: Array<{ seed: number; seatCount: number; ownerCanSee: boolean; deckOrder: "unseen_first" | "base_first" }> = [
      { seed: 801, seatCount: 2, ownerCanSee: false, deckOrder: "unseen_first" },
      { seed: 802, seatCount: 2, ownerCanSee: true, deckOrder: "unseen_first" },
      { seed: 803, seatCount: 2, ownerCanSee: false, deckOrder: "base_first" },
      { seed: 804, seatCount: 3, ownerCanSee: false, deckOrder: "unseen_first" },
      { seed: 805, seatCount: 3, ownerCanSee: true, deckOrder: "base_first" },
      { seed: 806, seatCount: 3, ownerCanSee: false, deckOrder: "unseen_first" },
      { seed: 807, seatCount: 4, ownerCanSee: false, deckOrder: "unseen_first" },
      { seed: 808, seatCount: 4, ownerCanSee: true, deckOrder: "unseen_first" },
      { seed: 809, seatCount: 4, ownerCanSee: false, deckOrder: "base_first" },
      { seed: 810, seatCount: 5, ownerCanSee: false, deckOrder: "unseen_first" },
      { seed: 811, seatCount: 5, ownerCanSee: true, deckOrder: "unseen_first" },
      { seed: 812, seatCount: 5, ownerCanSee: false, deckOrder: "base_first" },
    ];

    for (const cfg of matrix) {
      const rs = loadRuleset([basePlugin(), unseenPlugin()], {
        match: {
          config: {
            unseen: {
              safe: { ownerCanSee: cfg.ownerCanSee },
              draw: { deckOrder: cfg.deckOrder },
            },
          },
        },
      });
      const seats = makeSeats(cfg.seatCount);
      const randInt = makeRng(cfg.seed * 7919);
      let { match } = startMatch(rs, { matchId: `b1b-fuzz-${cfg.seed}`, seats, seed: cfg.seed });
      const transcript: Array<
        | { kind: "action"; action: Action }
        | { kind: "answer"; seat: Seat; selected: string[] }
      > = [];

      let steps = 0;
      const MAX_STEPS = 2500;
      while (!match.committed.status.finished && steps < MAX_STEPS) {
        steps++;
        if (match.open) {
          const p = match.open.pending;
          const selected = pickRandomAnswer(randInt, p);
          transcript.push({ kind: "answer", seat: p.seat, selected });
          const res = answer(rs, match, p.seat, selected);
          expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
          match = res.match;
          continue;
        }
        const legal: Action[] = [];
        for (const seat of seats) {
          for (const a of matchLegal(rs, match, seat)) legal.push(a as Action);
        }
        expect(legal.length).toBeGreaterThan(0);
        const chosen = legal[randInt(legal.length)]!;
        // Positive validateAction parity
        expect(validateAction(rs, match, chosen)).toEqual({ ok: true });
        // Sampled negative validateAction parity every 25 steps
        if (steps % 25 === 0) {
          const bogus: Action = { type: "achieve", seat: seats[0]!, fromSafeIndex: 99 };
          expect(validateAction(rs, match, bogus).ok).toBe(false);
          expect(submit(rs, match, bogus).outcome.status).toBe("rejected");
        }
        transcript.push({ kind: "action", action: chosen });
        const res = submit(rs, match, chosen);
        expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
        match = res.match;
      }

      expect(match.committed.status.finished).toBe(true);
      const finalHash = hashData(match.committed);

      // Deterministic replay from scratch must produce the exact same final state hash!
      let { match: replay } = startMatch(rs, { matchId: `b1b-fuzz-${cfg.seed}`, seats, seed: cfg.seed });
      for (const entry of transcript) {
        const res =
          entry.kind === "action"
            ? submit(rs, replay, entry.action)
            : answer(rs, replay, entry.seat, entry.selected);
        expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
        replay = res.match;
      }
      expect(hashData(replay.committed)).toBe(finalHash);
    }
  }, 60_000);

  test("independent ground-truth leak property suite: full [base, unseen] games (ownerCanSee false & true + spectator) have zero leaks, and planted secret leak kills oracle", () => {
    const configs: Array<{ seed: number; seatCount: number; ownerCanSee: boolean }> = [
      { seed: 901, seatCount: 2, ownerCanSee: false },
      { seed: 902, seatCount: 2, ownerCanSee: true },
      { seed: 903, seatCount: 3, ownerCanSee: false },
      { seed: 904, seatCount: 3, ownerCanSee: true },
      { seed: 905, seatCount: 4, ownerCanSee: false },
    ];

    for (const cfg of configs) {
      const rs = loadRuleset([basePlugin(), unseenPlugin()], {
        match: { config: { unseen: { safe: { ownerCanSee: cfg.ownerCanSee } } } },
      });
      const seats = makeSeats(cfg.seatCount);
      const randInt = makeRng(cfg.seed * 6151);
      const started = startMatch(rs, { matchId: `b1b-leak-${cfg.seed}`, seats, seed: cfg.seed });
      let match = started.match;
      const oracle = new UnseenLeakOracle(rs, seats, cfg.ownerCanSee);
      oracle.observeState(match.committed);
      oracle.observeEvents(started.events);

      for (const viewer of oracle.viewers) {
        oracle.assertViewClean(match.committed, matchView(rs, match, viewer), viewer, `seed=${cfg.seed}:init`);
        oracle.assertEventsClean(started.events, viewer, `seed=${cfg.seed}:init`);
        if (viewer !== null) oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `seed=${cfg.seed}:init`);
      }

      let steps = 0;
      while (!match.committed.status.finished && steps < 2500) {
        steps++;
        let outcome;
        if (match.open) {
          const p = match.open.pending;
          const res = answer(rs, match, p.seat, pickRandomAnswer(randInt, p));
          expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
          match = res.match;
          outcome = res.outcome;
        } else {
          const legal: Action[] = [];
          for (const seat of seats) {
            for (const a of matchLegal(rs, match, seat)) legal.push(a as Action);
          }
          const chosen = legal[randInt(legal.length)]!;
          const res = submit(rs, match, chosen);
          expect(res.outcome.status === "committed" || res.outcome.status === "pending").toBe(true);
          match = res.match;
          outcome = res.outcome;
        }

        const activeState = (match.open ? match.open.previewState : match.committed) as KernelState;
        oracle.observeState(activeState);
        if (outcome.status === "committed" || outcome.status === "pending") {
          oracle.observeEvents(outcome.newEvents);
        }

        for (const viewer of oracle.viewers) {
          const view = matchView(rs, match, viewer);
          oracle.assertViewClean(activeState, view, viewer, `seed=${cfg.seed}:step=${steps}`);
          if (outcome.status === "committed" || outcome.status === "pending") {
            oracle.assertEventsClean(outcome.newEvents, viewer, `seed=${cfg.seed}:step=${steps}`);
          }
          if (viewer !== null && !match.open) {
            oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `seed=${cfg.seed}:step=${steps}`);
          }
        }
      }
      expect(match.committed.status.finished).toBe(true);
    }

    // Negative anti-vacuity guard: a planted hidden-card leak MUST fail the oracle!
    const rsCheck = loadRuleset([basePlugin(), unseenPlugin()]);
    const { match: mNeg } = startMatch(rsCheck, { matchId: "b1b-neg", seats: ["alice", "bob"], seed: 999 });
    const negOracle = new UnseenLeakOracle(rsCheck, ["alice", "bob"], false);
    negOracle.observeState(mNeg.committed);
    const hiddenDeckCard = mNeg.committed.piles[pileKey({ zone: "unseenDeck", key: "5" })]!.cards[0]!;
    const poisonedView = structuredClone(matchView(rsCheck, mNeg, "alice")) as unknown as Record<string, unknown>;
    poisonedView.pending = { own: true, index: 0, seat: "alice", prompt: `${hiddenDeckCard}.secret`, options: [{ id: hiddenDeckCard }] };
    expect(() => negOracle.assertViewClean(mNeg.committed, poisonedView as unknown as MatchView, "alice", "anti-vacuity")).toThrow("LEAK");
  }, 60_000);

  test("server HTTP + SSE + SQLite full [base, unseen] game runs to completion, streams leak-free monotonic SSE, and passes verifyReplayBundle", async () => {
    const dbPath = join(tmpdir(), `innovation-b1b-srv-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const registry = new PluginRegistry({ plugins: [basePlugin(), unseenPlugin()] });
    const srv = createServer({ store: new SqliteMatchStore(dbPath), registry });

    const req = async <T = unknown>(
      method: string,
      path: string,
      opts: { token?: string; body?: unknown } = {},
    ): Promise<{ status: number; body: T }> => {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (opts.body !== undefined) headers["Content-Type"] = "application/json";
      const res = await srv.app.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        }),
      );
      return { status: res.status, body: (await res.json()) as T };
    };

    try {
      const created = await req<{ matchId: string; joinCodes: Record<string, string> }>("POST", "/matches", {
        body: { seats: ["alice", "bob"], plugins: ["base", "unseen"] },
      });
      expect(created.status).toBe(201);
      const matchId = created.body.matchId;

      const tokens: Record<Seat, string> = {};
      for (const seat of ["alice", "bob"]) {
        const joined = await req<{ token: string }>("POST", `/matches/${matchId}/join`, {
          body: { joinCode: created.body.joinCodes[seat] },
        });
        expect(joined.status).toBe(200);
        tokens[seat] = joined.body.token;
      }

      // Open SSE stream for bob and collect frames in the background.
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
      const bobSseText: string[] = [];
      let sseBuf = "";
      const pumpSse = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            bobSseText.push(chunk);
            sseBuf += chunk;
            const blocks = sseBuf.split("\n\n");
            sseBuf = blocks.pop() ?? "";
            for (const block of blocks) {
              const idLine = block.split("\n").find((l) => l.startsWith("id: "));
              if (idLine) bobStreamSeqs.push(Number(idLine.slice(4)));
            }
          }
        } catch {
          // stream closed on shutdown
        }
      })();

      // Play full game over HTTP to completion.
      const randInt = makeRng(424242);
      let cmdSeq = 0;
      let finished = false;
      for (let step = 0; step < 2500 && !finished; step++) {
        // Inspect alice & bob snapshots to find who acts or answers.
        const aSnap = await req<{
          version: number;
          view: MatchView;
          legalActions: Action[];
          resolution: { resolutionId: string; choiceIndex: number } | null;
        }>("GET", `/matches/${matchId}`, { token: tokens.alice });
        expect(aSnap.status).toBe(200);
        if (aSnap.body.view.status.finished) {
          finished = true;
          break;
        }

        if (aSnap.body.resolution && aSnap.body.view.pending) {
          const chooser = aSnap.body.view.pending.seat;
          const cSnap =
            chooser === "alice"
              ? aSnap
              : await req<{
                  version: number;
                  view: MatchView;
                  legalActions: Action[];
                  resolution: { resolutionId: string; choiceIndex: number } | null;
                }>("GET", `/matches/${matchId}`, { token: tokens[chooser]! });
          const pending = cSnap.body.view.pending!;
          if (!pending.own) throw new Error("expected chooser to receive own pending choice");
          const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
          const max = Math.min(pending.max, enabled.length);
          const min = Math.min(pending.min, max);
          const count = min === max ? min : min + randInt(max - min + 1);
          const selected = enabled.slice(0, count);
          const ans = await req<{ view: MatchView }>("POST", `/matches/${matchId}/commands`, {
            token: tokens[chooser],
            body: {
              commandId: `cmd-${++cmdSeq}`,
              resolutionId: cSnap.body.resolution!.resolutionId,
              choiceIndex: cSnap.body.resolution!.choiceIndex,
              selected,
            },
          });
          expect(ans.status).toBe(200);
          finished = ans.body.view.status.finished;
          continue;
        }

        let actor: Seat = "alice";
        let actions = aSnap.body.legalActions;
        let expectedVersion = aSnap.body.version;
        if (actions.length === 0) {
          const bSnap = await req<{ version: number; view: MatchView; legalActions: Action[] }>(
            "GET",
            `/matches/${matchId}`,
            { token: tokens.bob },
          );
          actor = "bob";
          actions = bSnap.body.legalActions;
          expectedVersion = bSnap.body.version;
        }
        expect(actions.length).toBeGreaterThan(0);
        const rawAction = actions[randInt(actions.length)]!;
        const { seat: _omit, ...clientAction } = rawAction as Record<string, unknown>;
        const res = await req<{ view: MatchView }>("POST", `/matches/${matchId}/commands`, {
          token: tokens[actor],
          body: { commandId: `cmd-${++cmdSeq}`, expectedVersion, action: clientAction },
        });
        expect(res.status).toBe(200);
        finished = res.body.view.status.finished;
      }

      expect(finished).toBe(true);

      // Verify full replay bundle from finished match!
      const replayRes = await req<ReplayBundle>("GET", `/matches/${matchId}/replay`, { token: tokens.alice });
      expect(replayRes.status).toBe(200);
      const verified = verifyReplayBundle(registry, replayRes.body);
      expect(verified.status.finished).toBe(true);

      // Verify codeHash drift fails closed with RULESET_MISMATCH!
      const drifted = new PluginRegistry({
        plugins: [basePlugin(), { ...unseenPlugin(), codeHash: "0".repeat(64) }],
      });
      expect(() => verifyReplayBundle(drifted, replayRes.body)).toThrow("RULESET_MISMATCH");

      // Close SSE and confirm strictly monotonic per-seat streamSeq (0 gaps!) and zero raw seed/rng leaks.
      srv.close();
      await pumpSse;
      expect(bobStreamSeqs.length).toBeGreaterThan(0);
      for (let i = 1; i < bobStreamSeqs.length; i++) {
        expect(bobStreamSeqs[i]!).toBe(bobStreamSeqs[i - 1]! + 1);
      }
      const allSse = bobSseText.join("");
      expect(allSse).not.toContain('"rng"');
      expect(allSse).not.toContain('"seed"');
      expect(allSse).not.toContain('"delegatedViewer"');
    } finally {
      srv.close();
      const { rmSync } = await import("node:fs");
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }
  }, 60_000);
});
