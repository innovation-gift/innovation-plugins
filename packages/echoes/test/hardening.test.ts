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
import { unseenPlugin } from "@innovation/unseen";
import officialPresetJson from "../../../presets/official.json";
import { echoesPlugin } from "../src/index.ts";

const OFFICIAL_PRESET = officialPresetJson as ConfigLayer;

// ---------------------------------------------------------------------------
// Independent Ground-Truth Leak Oracle for [base, echoes] & [base, unseen, echoes]
// ---------------------------------------------------------------------------

type AnyKEvent = Parameters<typeof redactEvent>[0];

function staticCanSee(vis: Visibility, viewer: Seat | null, owner?: Seat): boolean {
  if (vis === "all") return true;
  if (vis === "none") return false;
  return viewer !== null && owner !== undefined && viewer === owner;
}

function groundTruthVis(
  ruleset: Ruleset,
  ownerCanSeeSafe: boolean,
  state: KernelState,
  ref: PileRef,
  viewer: Seat | null,
): { cards: boolean; count: boolean } {
  const zone = ruleset.zones.get(ref.zone);
  if (!zone) return { cards: false, count: false };
  let cards = staticCanSee(zone.cards, viewer, ref.seat);
  const count = staticCanSee(zone.count, viewer, ref.seat);
  if (ref.zone === "safe" && ownerCanSeeSafe && viewer !== null && ref.seat === viewer) {
    cards = true;
  }
  if (!state.status.finished && viewer !== null && ref.seat !== undefined) {
    if (ref.zone === "hand" || ref.zone === "score" || (ref.zone === "safe" && ownerCanSeeSafe)) {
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

class EchoesComboLeakOracle {
  readonly viewers: ReadonlyArray<Seat | null>;
  readonly allCardIds: ReadonlySet<string>;
  readonly everKnown = new Map<Seat | null, Set<CardId>>();

  constructor(
    readonly ruleset: Ruleset,
    seats: readonly Seat[],
    readonly ownerCanSeeSafe: boolean,
  ) {
    this.viewers = [...seats, null];
    this.allCardIds = new Set(ruleset.cards.keys());
    for (const v of this.viewers) this.everKnown.set(v, new Set());
  }

  observeState(state: KernelState): void {
    for (const pile of Object.values(state.piles)) {
      for (const viewer of this.viewers) {
        const vis = groundTruthVis(this.ruleset, this.ownerCanSeeSafe, state, pile.ref, viewer);
        if (vis.cards) {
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

  private assertNoUnknownCardIds(viewer: Seat | null, payload: unknown, context: string): void {
    const known = this.everKnown.get(viewer)!;
    for (const s of collectStrings(payload)) {
      if (this.allCardIds.has(s) && !known.has(s)) {
        throw new Error(`LEAK (${context}) for viewer=${String(viewer)}: unseen card ${s}`);
      }
      const dot = s.indexOf(".");
      if (dot > 0) {
        const prefix = s.slice(0, dot);
        if (this.allCardIds.has(prefix) && !known.has(prefix)) {
          throw new Error(
            `LEAK (${context}) for viewer=${String(viewer)}: prompt prefix leaked unseen card ${prefix} in ${s}`,
          );
        }
      }
    }
  }

  assertViewClean(state: KernelState, view: MatchView, viewer: Seat | null, context: string): void {
    for (const pv of view.piles) {
      const ref: PileRef = {
        zone: pv.zone,
        ...(pv.seat !== undefined ? { seat: pv.seat } : {}),
        ...(pv.key !== undefined ? { key: pv.key } : {}),
      };
      const vis = groundTruthVis(this.ruleset, this.ownerCanSeeSafe, state, ref, viewer);
      if (!vis.cards && pv.cards !== undefined) {
        throw new Error(`LEAK (${context}): hidden pile ${pileKey(ref)} exposed cards to viewer=${String(viewer)}`);
      }
      if (pv.zone === "forecast" && !vis.cards && pv.count && pv.count > 0) {
        expect(pv.backs).toBeDefined();
        expect(pv.backs!.length).toBe(pv.count);
        for (const back of pv.backs!) {
          expect(Object.keys(back).sort()).toEqual(["age", "set"]);
        }
      }
    }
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

function runFuzzGame(
  rs: Ruleset,
  matchId: string,
  seatCount: number,
  seed: number,
  bogusAction: (seats: Seat[]) => Action,
): void {
  const seats = makeSeats(seatCount);
  const randInt = makeRng(seed * 7919);
  let { match } = startMatch(rs, { matchId, seats, seed });
  const transcript: Array<
    | { kind: "action"; action: Action }
    | { kind: "answer"; seat: Seat; selected: string[] }
  > = [];

  let steps = 0;
  const MAX_STEPS = 3500;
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
      const bogus = bogusAction(seats);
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

  // Deterministic replay from scratch must produce the exact same final state hash.
  let { match: replay } = startMatch(rs, { matchId, seats, seed });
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

function runLeakGame(rs: Ruleset, matchId: string, seatCount: number, seed: number, ownerCanSeeSafe: boolean): void {
  const seats = makeSeats(seatCount);
  const randInt = makeRng(seed * 6151);
  const started = startMatch(rs, { matchId, seats, seed });
  let match = started.match;
  const oracle = new EchoesComboLeakOracle(rs, seats, ownerCanSeeSafe);
  oracle.observeState(match.committed);
  oracle.observeEvents(started.events);

  for (const viewer of oracle.viewers) {
    oracle.assertViewClean(match.committed, matchView(rs, match, viewer), viewer, `${matchId}:init`);
    oracle.assertEventsClean(started.events, viewer, `${matchId}:init`);
    if (viewer !== null) oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `${matchId}:init`);
  }

  let steps = 0;
  const MAX_STEPS = 3500;
  while (!match.committed.status.finished && steps < MAX_STEPS) {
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
      oracle.assertViewClean(activeState, view, viewer, `${matchId}:step=${steps}`);
      if (outcome.status === "committed" || outcome.status === "pending") {
        oracle.assertEventsClean(outcome.newEvents, viewer, `${matchId}:step=${steps}`);
      }
      if (viewer !== null && !match.open) {
        oracle.assertLegalClean(matchLegal(rs, match, viewer), viewer, `${matchId}:step=${steps}`);
      }
    }
  }
  expect(match.committed.status.finished).toBe(true);
}

async function runServerHardeningMatch(spec: {
  label: string;
  plugins: string[];
  preset?: ConfigLayer;
  seed: number;
  driftedRegistry: () => PluginRegistry;
  validRegistry: () => PluginRegistry;
}): Promise<void> {
  const dbPath = join(tmpdir(), `innovation-b2c-${spec.label}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
  let srv = createServer({ store: new SqliteMatchStore(dbPath), registry: spec.validRegistry() });

  const req = async <T = unknown>(
    app: ReturnType<typeof createServer>["app"],
    method: string,
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: T }> => {
    const headers: Record<string, string> = {};
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      }),
    );
    return { status: res.status, body: (await res.json()) as T };
  };

  try {
    const created = await req<{ matchId: string; joinCodes: Record<string, string> }>(srv.app, "POST", "/matches", {
      body: {
        seats: ["alice", "bob"],
        plugins: spec.plugins,
        ...(spec.preset !== undefined ? { preset: spec.preset } : {}),
      },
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

    // Open SSE stream for bob and collect frames.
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

    const randInt = makeRng(spec.seed);
    let cmdSeq = 0;

    const playOneStep = async (app: ReturnType<typeof createServer>["app"]): Promise<boolean> => {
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
        if (!pending.own) throw new Error("expected chooser to receive own pending choice");
        const enabled = pending.options.filter((o) => o.enabled !== false).map((o) => o.id);
        const max = Math.min(pending.max, enabled.length);
        const min = Math.min(pending.min, max);
        const count = min === max ? min : min + randInt(max - min + 1);
        const selected = enabled.slice(0, count);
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
        const bSnap = await req<{ version: number; view: MatchView; legalActions: Action[] }>(
          app,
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
      const res = await req<{ view: MatchView }>(app, "POST", `/matches/${matchId}/commands`, {
        token: tokens[actor],
        body: { commandId: `cmd-${++cmdSeq}`, expectedVersion, action: clientAction },
      });
      expect(res.status).toBe(200);
      return res.body.view.status.finished;
    };

    // Play 12 steps before restarting SQLite mid-match.
    let finished = false;
    for (let i = 0; i < 12 && !finished; i++) {
      finished = await playOneStep(srv.app);
    }

    // Close SSE and verify monotonic streamSeq + zero internal-field leaks.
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

    // Restart with drifted codeHash -> must fail closed with RULESET_MISMATCH.
    const driftedSrv = createServer({ store: new SqliteMatchStore(dbPath), registry: spec.driftedRegistry() });
    try {
      const driftedSnap = await req(driftedSrv.app, "GET", `/matches/${matchId}`, { token: tokens.alice });
      expect(driftedSnap.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(driftedSnap.body)).toContain("RULESET_MISMATCH");
    } finally {
      driftedSrv.close();
    }

    // Restart with valid registry and play to completion.
    srv = createServer({ store: new SqliteMatchStore(dbPath), registry: spec.validRegistry() });
    for (let step = 0; step < 3000 && !finished; step++) {
      finished = await playOneStep(srv.app);
    }
    expect(finished).toBe(true);

    // Verify full replay bundle and codeHash drift rejection.
    const replayRes = await req<ReplayBundle>(srv.app, "GET", `/matches/${matchId}/replay`, { token: tokens.alice });
    expect(replayRes.status).toBe(200);
    const verified = verifyReplayBundle(spec.validRegistry(), replayRes.body);
    expect(verified.status.finished).toBe(true);
    expect(() => verifyReplayBundle(spec.driftedRegistry(), replayRes.body)).toThrow("RULESET_MISMATCH");
  } finally {
    srv.close();
    const { rmSync } = await import("node:fs");
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${dbPath}${suffix}`, { force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// 1. [base, echoes] Fuzz-to-termination Matrix (12 seeded 2–5p games)
// ---------------------------------------------------------------------------

describe("Phase B2c — [base, echoes] & [base, unseen, echoes] hardening suites", () => {
  test("[base, echoes] fuzz matrix: 12 seeded 2–5p games terminate cleanly, replay identically, and satisfy validateAction parity", () => {
    const matrix: Array<{
      seed: number;
      seatCount: number;
      deckOrder: "echoes_first" | "base_first";
      foreseenDogmaOptional: boolean;
    }> = [
      { seed: 1101, seatCount: 2, deckOrder: "echoes_first", foreseenDogmaOptional: true },
      { seed: 1102, seatCount: 2, deckOrder: "echoes_first", foreseenDogmaOptional: false },
      { seed: 1103, seatCount: 2, deckOrder: "base_first", foreseenDogmaOptional: true },
      { seed: 1104, seatCount: 3, deckOrder: "echoes_first", foreseenDogmaOptional: true },
      { seed: 1105, seatCount: 3, deckOrder: "base_first", foreseenDogmaOptional: false },
      { seed: 1106, seatCount: 3, deckOrder: "echoes_first", foreseenDogmaOptional: false },
      { seed: 1107, seatCount: 4, deckOrder: "echoes_first", foreseenDogmaOptional: true },
      { seed: 1108, seatCount: 4, deckOrder: "base_first", foreseenDogmaOptional: true },
      { seed: 1109, seatCount: 4, deckOrder: "echoes_first", foreseenDogmaOptional: false },
      { seed: 1110, seatCount: 5, deckOrder: "echoes_first", foreseenDogmaOptional: true },
      { seed: 1111, seatCount: 5, deckOrder: "base_first", foreseenDogmaOptional: false },
      { seed: 1112, seatCount: 5, deckOrder: "echoes_first", foreseenDogmaOptional: false },
    ];

    for (const cfg of matrix) {
      const rs = loadRuleset([basePlugin(), echoesPlugin()], {
        match: {
          config: {
            echoes: {
              draw: { deckOrder: cfg.deckOrder },
              forecast: { foreseenDogmaOptional: cfg.foreseenDogmaOptional },
            },
          },
        },
      });
      runFuzzGame(rs, `b2c-echoes-fuzz-${cfg.seed}`, cfg.seatCount, cfg.seed, (seats) => ({
        type: "achieve",
        seat: seats[0]!,
        age: 99,
      }));
    }
  }, 60_000);

  // ---------------------------------------------------------------------------
  // 2. [base, unseen, echoes] + presets/official.json Combo Fuzz Matrix (8 games)
  // ---------------------------------------------------------------------------

  test("[base, unseen, echoes] + official preset fuzz matrix: 8 seeded 2–5p games terminate cleanly, replay identically, and satisfy validateAction parity", () => {
    const matrix: Array<{
      seed: number;
      seatCount: number;
      ownerCanSee: boolean;
      foreseenDogmaOptional: boolean;
    }> = [
      { seed: 1201, seatCount: 2, ownerCanSee: false, foreseenDogmaOptional: true },
      { seed: 1202, seatCount: 2, ownerCanSee: true, foreseenDogmaOptional: false },
      { seed: 1203, seatCount: 3, ownerCanSee: false, foreseenDogmaOptional: true },
      { seed: 1204, seatCount: 3, ownerCanSee: true, foreseenDogmaOptional: true },
      { seed: 1205, seatCount: 4, ownerCanSee: false, foreseenDogmaOptional: false },
      { seed: 1206, seatCount: 4, ownerCanSee: true, foreseenDogmaOptional: true },
      { seed: 1207, seatCount: 5, ownerCanSee: false, foreseenDogmaOptional: true },
      { seed: 1208, seatCount: 5, ownerCanSee: true, foreseenDogmaOptional: false },
    ];

    for (const cfg of matrix) {
      const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin()], {
        preset: OFFICIAL_PRESET,
        match: {
          config: {
            unseen: { safe: { ownerCanSee: cfg.ownerCanSee } },
            echoes: { forecast: { foreseenDogmaOptional: cfg.foreseenDogmaOptional } },
          },
        },
      });
      runFuzzGame(rs, `b2c-combo-fuzz-${cfg.seed}`, cfg.seatCount, cfg.seed, (seats) => ({
        type: "achieve",
        seat: seats[0]!,
        fromSafeIndex: 99,
      }));
    }
  }, 60_000);

  // ---------------------------------------------------------------------------
  // 3. Independent Ground-Truth Leak Property Suite (+ Anti-Vacuity Check)
  // ---------------------------------------------------------------------------

  test("independent ground-truth leak property suite: full [base, echoes] and [base, unseen, echoes] games have zero leaks, and planted leak kills oracle", () => {
    // [base, echoes] full games
    for (const cfg of [
      { seed: 1301, seatCount: 2 },
      { seed: 1302, seatCount: 3 },
      { seed: 1303, seatCount: 4 },
    ]) {
      const rs = loadRuleset([basePlugin(), echoesPlugin()]);
      runLeakGame(rs, `b2c-leak-echoes-${cfg.seed}`, cfg.seatCount, cfg.seed, false);
    }

    // [base, unseen, echoes] + official preset full games (ownerCanSee false & true)
    for (const cfg of [
      { seed: 1304, seatCount: 2, ownerCanSee: false },
      { seed: 1305, seatCount: 2, ownerCanSee: true },
      { seed: 1306, seatCount: 3, ownerCanSee: false },
    ]) {
      const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin()], {
        preset: OFFICIAL_PRESET,
        match: { config: { unseen: { safe: { ownerCanSee: cfg.ownerCanSee } } } },
      });
      runLeakGame(rs, `b2c-leak-combo-${cfg.seed}`, cfg.seatCount, cfg.seed, cfg.ownerCanSee);
    }

    // Negative anti-vacuity guard: a planted hidden Echoes deck card ID MUST throw LEAK.
    const rsCheck = loadRuleset([basePlugin(), echoesPlugin()]);
    const { match: mNeg } = startMatch(rsCheck, { matchId: "b2c-neg", seats: ["alice", "bob"], seed: 999 });
    const negOracle = new EchoesComboLeakOracle(rsCheck, ["alice", "bob"], false);
    negOracle.observeState(mNeg.committed);
    const hiddenDeckCard = mNeg.committed.piles[pileKey({ zone: "echoesDeck", key: "8" })]!.cards[0]!;
    const poisonedView = structuredClone(matchView(rsCheck, mNeg, "alice")) as unknown as Record<string, unknown>;
    poisonedView.pending = {
      own: true,
      index: 0,
      seat: "alice",
      prompt: `${hiddenDeckCard}.secret`,
      options: [{ id: hiddenDeckCard }],
    };
    expect(() =>
      negOracle.assertViewClean(mNeg.committed, poisonedView as unknown as MatchView, "alice", "anti-vacuity"),
    ).toThrow("LEAK");
  }, 60_000);

  // ---------------------------------------------------------------------------
  // 4. Server HTTP + SSE + SQLite Full-Game Replay Verification
  // ---------------------------------------------------------------------------

  test("server HTTP + SSE + SQLite full games for [base, echoes] and [base, unseen, echoes] survive mid-match restart, stream leak-free monotonic SSE, and pass verifyReplayBundle", async () => {
    await runServerHardeningMatch({
      label: "echoes",
      plugins: ["base", "echoes"],
      seed: 515151,
      validRegistry: () => new PluginRegistry({ plugins: [basePlugin(), echoesPlugin()] }),
      driftedRegistry: () =>
        new PluginRegistry({ plugins: [basePlugin(), { ...echoesPlugin(), codeHash: "0".repeat(64) }] }),
    });

    await runServerHardeningMatch({
      label: "combo",
      plugins: ["base", "unseen", "echoes"],
      preset: OFFICIAL_PRESET,
      seed: 616161,
      validRegistry: () => new PluginRegistry({ plugins: [basePlugin(), unseenPlugin(), echoesPlugin()] }),
      driftedRegistry: () =>
        new PluginRegistry({
          plugins: [basePlugin(), unseenPlugin(), { ...echoesPlugin(), codeHash: "0".repeat(64) }],
        }),
    });
  }, 60_000);

  test("U091 in [base, unseen, echoes] reveals an Echoes deck card and executes only its non-demand effect without running echo effects", () => {
    const rigBundle = {
      manifest: {
        id: "rig",
        version: "0.1.0",
        engineApi: "^0.1",
        requires: ["base", "unseen", "echoes"],
        ops: [{ id: "rigSetup", handler: "opRigSetup" }],
        actions: [{ id: "rigSetup", handler: "actRigSetup", validate: "allow" }],
      },
      handlers: {
        allow: () => null,
        opRigSetup(ctx: import("@innovation/engine").OpCtx) {
          const locate = (card: CardId): PileRef => {
            const c = ctx.card(card) as unknown as { age: number; color: string };
            const piles: PileRef[] = [
              { zone: "deck", key: String(c.age) },
              { zone: "unseenDeck", key: String(c.age) },
              { zone: "echoesDeck", key: String(c.age) },
              { zone: "achievementPool", key: String(c.age) },
              { zone: "junk", key: String(c.age) },
            ];
            for (const seat of ctx.seats()) {
              piles.push(
                { zone: "hand", seat },
                { zone: "score", seat },
                { zone: "safe", seat },
                { zone: "forecast", seat },
                { zone: "board", seat, key: c.color },
                { zone: "achievements", seat, key: String(c.age) },
              );
            }
            const found = piles.find((p) => ctx.pile(p).cards.includes(card));
            if (!found) throw new Error(`missing ${card}`);
            return found;
          };
          // Put U091 on alice's green board; B001 (age 1) in alice's hand so E001's echo would tuck it if mistakenly run.
          ctx.move("U091", locate("U091"), { zone: "board", seat: "alice", key: "green" }, "top");
          ctx.move("B001", locate("B001"), { zone: "hand", seat: "alice" }, "top");
          // Put B013 (demand-only) on top of deck:1 and E001 (echo + 2 non_demand) on top of echoesDeck:1.
          ctx.move("B013", locate("B013"), { zone: "deck", key: "1" }, "top");
          ctx.move("E001", locate("E001"), { zone: "echoesDeck", key: "1" }, "top");
        },
        actRigSetup(ctx: import("@innovation/engine").Ctx) {
          ctx.op("rigSetup", {});
        },
      },
    };
    const rs = loadRuleset([basePlugin(), unseenPlugin(), echoesPlugin(), rigBundle], {
      preset: OFFICIAL_PRESET,
      match: { config: { base: { setup: { firstPlayerRule: "host_first" } } } },
    });
    let m = startMatch(rs, { matchId: "u091-echoes-no-echo", seats: ["alice", "bob"], seed: 707 }).match;
    for (const seat of ["alice", "bob"] as const) {
      const card = m.committed.piles[pileKey({ zone: "hand", seat })]!.cards[0]!;
      m = submit(rs, m, { type: "initial_meld", seat, card }).match;
    }
    m = submit(rs, m, { type: "rigSetup", seat: "alice" }).match;

    const forecastBefore = m.committed.piles[pileKey({ zone: "forecast", seat: "alice" })]?.cards.length ?? 0;
    let res = submit(rs, m, { type: "dogma", seat: "alice", color: "green" });
    m = res.match;
    let step = 0;
    while (res.outcome.status === "pending") {
      const p = res.outcome.pending;
      const choice =
        p.prompt === "U091.choose_deck" ? [step++ === 0 ? "echoesDeck:1" : "deck:1"] : p.options.slice(0, p.min).map((o) => o.id);
      res = answer(rs, m, p.seat, choice);
      m = res.match;
    }
    expect(res.outcome.status).toBe("committed");
    // E001's 1st non-demand effect ran (foreshadowed a 2), E001 was returned to echoesDeck:1 bottom,
    // and B001 remained in alice's hand (E001's echo effect did NOT tuck it!).
    expect(m.committed.piles[pileKey({ zone: "forecast", seat: "alice" })]!.cards.length).toBe(forecastBefore + 1);
    expect(m.committed.piles[pileKey({ zone: "hand", seat: "alice" })]!.cards).toContain("B001");
    expect(m.committed.piles[pileKey({ zone: "echoesDeck", key: "1" })]!.cards[0]).toBe("E001");
  });
});
