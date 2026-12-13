/**
 * §A11 atomicity: inject a fault at each depth of a multi-decision chain and
 * require committed state to equal the pre-action state, with the chain voided.
 *
 * The chain: alice dogmas Philosophy (B025, featured bulb). Bob has as many
 * bulbs, so he shares. Four decisions across two seats:
 *   1. bob: splay a colour left   2. alice: splay a colour left
 *   3. bob: score a hand card     4. alice: score a hand card
 * then the share-bonus draw for alice.
 */
import { describe, expect, test } from "bun:test";
import {
  answer,
  hashData,
  resolve,
  submit,
  type Ctx,
  type KernelState,
  type MatchRecord,
  type OpCtx,
  type Outcome,
  type PluginBundle,
  type Ruleset,
} from "@innovation/engine";
import { basePlugin, Z } from "../src/index.ts";
import { baseRuleset, emptyHand, freshMatch, pileCards, place, setTurn } from "./fixtures.ts";

const DOGMA = { type: "dogma", seat: "alice", color: "purple" } as const;
const SCRIPT: Array<{ seat: string; answer: string[] }> = [
  { seat: "bob", answer: ["blue"] },
  { seat: "alice", answer: ["red"] },
  { seat: "bob", answer: ["B006"] },
  { seat: "alice", answer: ["B004"] },
];

function chainFixture(ruleset: Ruleset): MatchRecord {
  const match = freshMatch(ruleset, "atomicity");
  const state = structuredClone(match.committed);
  emptyHand(state, "alice");
  emptyHand(state, "bob");
  place(state, "B025", Z.board("alice", "purple"));
  place(state, "B002", Z.board("alice", "red"));
  place(state, "B003", Z.board("alice", "red"));
  place(state, "B004", Z.hand("alice"));
  place(state, "B005", Z.hand("alice"));
  place(state, "B010", Z.board("bob", "blue"));
  place(state, "B012", Z.board("bob", "blue"));
  place(state, "B001", Z.board("bob", "red"));
  place(state, "B006", Z.hand("bob"));
  setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
  return { committed: state, open: null };
}

/** Plays the scripted chain until it commits, is voided, or is rejected. */
function playChain(
  ruleset: Ruleset,
  start: MatchRecord,
  budgets?: { ops: number },
): { match: MatchRecord; outcome: Outcome; depth: number } {
  const options = budgets ? { budgets } : {};
  let step = submit(ruleset, start, { ...DOGMA }, options);
  let depth = 0;
  while (step.outcome.status === "pending") {
    const next = SCRIPT[depth]!;
    expect(step.outcome.pending.seat).toBe(next.seat);
    step = answer(ruleset, step.match, next.seat, next.answer, options);
    depth++;
  }
  return { match: step.match, outcome: step.outcome, depth };
}

/**
 * An independent copy of the pre-action state. On rejection or voiding the
 * returned record may be the very object passed in, so comparing against
 * `before.committed` itself would compare an object with itself.
 */
function snapshotOf(before: MatchRecord): { committed: KernelState; hash: string } {
  return { committed: structuredClone(before.committed), hash: hashData(before.committed) };
}

function expectUntouched(
  result: { match: MatchRecord; outcome: Outcome },
  before: MatchRecord,
  snapshot: { committed: KernelState; hash: string },
): void {
  expect(result.match.open).toBeNull();
  expect(before.open).toBeNull();
  expect(before.committed).toEqual(snapshot.committed);
  expect(result.match.committed).toEqual(snapshot.committed);
  expect(hashData(result.match.committed)).toBe(snapshot.hash);
}

describe("atomicity of a multi-decision chain", () => {
  const ruleset = baseRuleset();

  test("without faults the four-decision chain commits once, at the end", () => {
    const before = chainFixture(ruleset);
    const snapshot = structuredClone(before);
    const result = playChain(ruleset, before);
    expect(result.outcome.status).toBe("committed");
    expect(result.depth).toBe(4);
    expect(before).toEqual(snapshot); // the input record is never mutated

    const after = result.match.committed;
    expect(after.version).toBe(before.committed.version + 1);
    expect(after.piles["board|bob|blue"]!.attrs.splay).toBe("left");
    expect(after.piles["board|alice|red"]!.attrs.splay).toBe("left");
    expect(pileCards(after, Z.score("bob"))).toEqual(["B006"]);
    expect(pileCards(after, Z.score("alice"))).toEqual(["B004"]);
    // Share bonus: bob changed state while sharing, so alice drew one card.
    expect(pileCards(after, Z.hand("alice"))).toHaveLength(2);
    expect((after.store.turn as { actionsRemaining: number }).actionsRemaining).toBe(1);
  });

  test("an op-budget fault at every op index, at every decision depth, leaves committed state untouched", () => {
    const before = chainFixture(ruleset);
    let answers: string[][] = [];
    let total = 0;
    for (;;) {
      const r = resolve(ruleset, before.committed, { ...DOGMA }, answers);
      if (r.kind === "fault" || r.kind === "rejected") throw new Error(JSON.stringify(r.error));
      total = r.stats.ops;
      if (r.kind === "done") break;
      answers = [...answers, SCRIPT[answers.length]!.answer];
    }
    // spendAction, splay (bob), splay (alice), score (bob), score (alice), share-bonus draw.
    expect(total).toBe(6);

    const snapshot = snapshotOf(before);
    const depths = new Set<number>();
    for (let budget = 0; budget < total; budget++) {
      const result = playChain(ruleset, before, { ops: budget });
      expect(result.outcome.status).toBe("voided");
      if (result.outcome.status === "voided") {
        expect(result.outcome.error.code).toBe("BUDGET_EXCEEDED");
        expect(result.outcome.notices).toEqual([{ type: "resolution_voided", error: result.outcome.error }]);
      }
      expectUntouched(result, before, snapshot);
      depths.add(result.depth);
    }
    expect([...depths].sort()).toEqual([0, 1, 2, 3, 4]);

    // With the exact budget the same chain commits.
    expect(playChain(ruleset, before, { ops: total }).outcome.status).toBe("committed");
  });

  test("a plugin bug thrown at each depth voids the whole chain", () => {
    const faultyRuleset = (handler: string, when: (args: Record<string, unknown>) => boolean): Ruleset => {
      const bundle = basePlugin();
      const original = bundle.handlers[handler] as (ctx: Ctx | OpCtx, args: Record<string, unknown>) => unknown;
      const wrapped: PluginBundle = {
        ...bundle,
        handlers: {
          ...bundle.handlers,
          [handler]: (ctx: OpCtx, args: Record<string, unknown>) => {
            if (when(args)) throw new Error("injected fault");
            return original(ctx, args);
          },
        },
      };
      return baseRuleset(wrapped);
    };
    const cases: Array<{ name: string; ruleset: Ruleset; depth: number }> = [
      { name: "bob's first effect", ruleset: faultyRuleset("card.B025.0", (a) => a.actor === "bob"), depth: 0 },
      { name: "bob's splay", ruleset: faultyRuleset("opSplay", (a) => a.seat === "bob"), depth: 1 },
      { name: "alice's splay", ruleset: faultyRuleset("opSplay", (a) => a.seat === "alice"), depth: 2 },
      { name: "bob's score", ruleset: faultyRuleset("opScore", (a) => a.seat === "bob"), depth: 3 },
      { name: "the share-bonus draw", ruleset: faultyRuleset("opDraw", (a) => a.seat === "alice"), depth: 4 },
    ];
    for (const c of cases) {
      const before = chainFixture(c.ruleset);
      const snapshot = snapshotOf(before);
      const result = playChain(c.ruleset, before);
      expect({ name: c.name, depth: result.depth }).toEqual({ name: c.name, depth: c.depth });
      expect(result.outcome.status).toBe("voided");
      if (result.outcome.status === "voided") {
        expect(result.outcome.error.code).toBe("HANDLER_ERROR");
        expect(result.outcome.notices).toEqual([{ type: "resolution_voided", error: result.outcome.error }]);
      }
      expectUntouched(result, before, snapshot);
    }
  });

  test("while the chain is open, nothing but the pending chooser's answer is accepted", () => {
    const before = chainFixture(ruleset);
    const opened = submit(ruleset, before, { ...DOGMA }).match;
    expect(opened.open?.pending.seat).toBe("bob");
    expect(opened.committed).toEqual(before.committed);

    const other = submit(ruleset, opened, { type: "draw", seat: "alice" });
    expect(other.outcome.status).toBe("rejected");
    if (other.outcome.status === "rejected") expect(other.outcome.error.code).toBe("RESOLUTION_OPEN");

    const wrongSeat = answer(ruleset, opened, "alice", ["red"]);
    expect(wrongSeat.outcome.status).toBe("rejected");
    if (wrongSeat.outcome.status === "rejected") expect(wrongSeat.outcome.error.code).toBe("NOT_PENDING_CHOOSER");
    expect(wrongSeat.match).toBe(opened);
  });
});
