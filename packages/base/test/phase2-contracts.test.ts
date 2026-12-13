import { describe, expect, test } from "bun:test";
import {
  answer,
  loadRuleset,
  matchLegal,
  matchView,
  redactEvent,
  submit,
  type Ctx,
  type Json,
  type KEvent,
  type MatchRecord,
  type OpCtx,
  type PluginBundle,
} from "@innovation/engine";
import { basePlugin, Z, type EffectInput, type EffectOutput } from "../src/index.ts";
import { emptyHand, freshMatch, pileCards, place, setTurn } from "./fixtures.ts";

/**
 * Phase 2 executable contract tests (docs/architecture/01-engine-server-base.md §A3, §A5, §A9).
 */

describe("Phase 2 integration contracts", () => {
  test(
    "multi-plugin composition: additive/gated legal, op/action interceptors with choice, query modifier, cross-plugin dogma, and codeHash",
    () => {
      const makeExt = (codeHash: string): PluginBundle => ({
        codeHash,
        manifest: {
          id: "toyext",
          version: "0.1.0",
          engineApi: "^0.1",
          requires: ["base"],
          zones: [{ id: "vault", owner: "seat", keyed: false, cards: "owner", count: "all" }],
          store: [
            { id: "mustGate", scope: "seat", visibility: "all", initial: false },
            { id: "bonusActive", scope: "seat", visibility: "all", initial: false },
            { id: "extDogmaRan", scope: "shared", visibility: "all", initial: 0 },
          ],
          ops: [
            { id: "clearGate", handler: "opClearGate" },
            { id: "vaultAchieve", handler: "opVaultAchieve" },
            { id: "markExtDogma", handler: "opMarkExtDogma" },
          ],
          actions: [{ id: "gate_action", handler: "actGate" }],
          legal: "extLegal",
          hooks: [{ id: "toyext.gateFilter", point: "legalFilter", handler: "filterLegal" }],
          interceptors: [
            { id: "toyext.drawBump", op: "draw", stage: "instead", handler: "intDraw" },
            // Partner op from an unloaded plugin: must skip silently when optional: true.
            { id: "toyext.partnerMissing", op: "foreshadow", stage: "before", handler: "intNoop", optional: true },
          ],
          actionInterceptors: [
            { id: "toyext.achieveVault", action: "achieve", stage: "instead", handler: "intAchieveVault" },
          ],
          modifiers: [{ id: "toyext.scoreBonus", query: "base.scoreTotal", handler: "modScoreTotal" }],
        },
        cards: [
          {
            id: "T001",
            set: "toyext",
            age: 1,
            value: 1,
            color: "blue",
            featuredIcon: "bulb",
            slots: { topLeft: "hex", bottomLeft: "bulb", bottomMiddle: "bulb", bottomRight: "bulb" },
            effects: [{ ordinal: 0, kind: "non_demand" }],
            order: 999,
            alphaRank: 999,
          },
        ],
        handlers: {
          opClearGate(ctx: OpCtx, args: { seat: string }) {
            ctx.setStore("mustGate", false, args.seat);
          },
          opVaultAchieve(ctx: OpCtx, args: { seat: string; card: string }) {
            ctx.move(args.card, { zone: "vault", seat: args.seat }, Z.achievements(args.seat, 1));
          },
          opMarkExtDogma(ctx: OpCtx) {
            ctx.setStore("extDogmaRan", ctx.store<number>("extDogmaRan") + 1);
          },
          actGate(ctx: Ctx, action: { seat: string }) {
            ctx.op("clearGate", { seat: action.seat });
          },
          extLegal(ctx: Ctx, input: { seat: string }) {
            const out: Json[] = [];
            if (ctx.store<boolean>("mustGate", input.seat)) {
              out.push({ type: "gate_action", seat: input.seat });
            }
            if (ctx.pile({ zone: "vault", seat: input.seat }).cards.length > 0) {
              out.push({ type: "achieve", seat: input.seat, fromExtVault: true });
            }
            return out;
          },
          filterLegal(ctx: Ctx, input: { seat: string; actions: Array<{ type: string }> }) {
            if (!ctx.store<boolean>("mustGate", input.seat)) return { actions: input.actions };
            return { actions: input.actions.filter((a) => a.type === "gate_action") };
          },
          intDraw(ctx: Ctx, input: { args: { seat: string; age: number } }) {
            const [mode] = ctx.choose({
              seat: input.args.seat,
              prompt: "toyext.draw_mode",
              options: [{ id: "normal" }, { id: "bump" }],
              min: 1,
              max: 1,
            });
            if (mode === "bump") {
              return { action: "modify", args: { ...input.args, age: input.args.age + 1 } };
            }
            return { action: "pass" };
          },
          intNoop() {
            return null;
          },
          intAchieveVault(ctx: Ctx, input: { args: { seat: string; fromExtVault?: boolean } }) {
            if (!input.args.fromExtVault) return { action: "pass" };
            const vault = ctx.pile({ zone: "vault", seat: input.args.seat }).cards;
            if (vault.length === 0) ctx.reject("EMPTY_VAULT");
            ctx.op("spendAction");
            ctx.op("vaultAchieve", { seat: input.args.seat, card: vault[0]! });
            return { action: "replace", result: null };
          },
          modScoreTotal(ctx: Ctx, input: { input: { seat: string }; value: number }) {
            return ctx.store<boolean>("bonusActive", input.input.seat) ? input.value + 5 : input.value;
          },
          "card.T001.0"(ctx: Ctx, input: EffectInput): EffectOutput {
            ctx.op("markExtDogma");
            return {
              scope: {
                demandTransferred: input.scope.demandTransferred,
                demandReturned: input.scope.demandReturned,
                data: input.scope.data,
              },
              requests: [],
            };
          },
        },
      });

      const rulesetA = loadRuleset([basePlugin(), makeExt("hash_v1")]);
      const rulesetB = loadRuleset([basePlugin(), makeExt("hash_v2")]);
      // 1. Bundle codeHash changes ruleset.hash even when version/manifest match.
      expect(rulesetA.hash).not.toBe(rulesetB.hash);

      const match = freshMatch(rulesetA, "phase2-compose");
      const state = structuredClone(match.committed);
      emptyHand(state, "alice");
      emptyHand(state, "bob");
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 3, turnNumber: 2, turnsStarted: 2 });
      place(state, "T001", Z.board("alice", "blue"));
      place(state, "B010", { zone: "vault", seat: "alice" });
      (state.store.mustGate as Record<string, Json>).alice = true;
      (state.store.bonusActive as Record<string, Json>).alice = true;
      let current: MatchRecord = { committed: state, open: null };

      // 2. Additive legal + legalFilter gate: only gate_action is legal while mustGate is true.
      const gatedLegal = matchLegal(rulesetA, current, "alice") as Array<Record<string, Json>>;
      expect(gatedLegal).toEqual([{ type: "gate_action", seat: "alice" }]);

      // Clear the gate via the expansion's free action.
      let step = submit(rulesetA, current, { type: "gate_action", seat: "alice" });
      expect(step.outcome.status).toBe("committed");
      current = step.match;

      // 3. After gate clears: base actions + expansion achieve variant + query-unlocked age-1 achieve + T001 dogma.
      const openLegal = matchLegal(rulesetA, current, "alice") as Array<Record<string, Json>>;
      expect(openLegal.some((a) => a.type === "achieve" && a.age === 1)).toBe(true); // unlocked by +5 score modifier
      expect(openLegal.some((a) => a.type === "achieve" && a.fromExtVault === true)).toBe(true);
      expect(openLegal.some((a) => a.type === "dogma" && a.card === "T001")).toBe(true);

      // 4. Op interceptor with mid-chain choice: bumping draw age 1 -> draws an age-2 card.
      step = submit(rulesetA, current, { type: "draw", seat: "alice" });
      expect(step.outcome.status).toBe("pending");
      if (step.outcome.status !== "pending") throw new Error("expected pending");
      expect(step.outcome.pending.prompt).toBe("toyext.draw_mode");
      step = answer(rulesetA, step.match, "alice", ["bump"]);
      expect(step.outcome.status).toBe("committed");
      const drawnId = pileCards(step.match.committed, Z.hand("alice"))[0]!;
      expect(rulesetA.cards.get(drawnId)?.age).toBe(2);
      current = step.match;

      // 5. Action interceptor (`instead` on achieve): achieves B010 directly from the expansion vault.
      step = submit(rulesetA, current, { type: "achieve", seat: "alice", fromExtVault: true });
      expect(step.outcome.status).toBe("committed");
      expect(pileCards(step.match.committed, Z.achievements("alice", 1))).toContain("B010");
      expect(pileCards(step.match.committed, { zone: "vault", seat: "alice" })).toEqual([]);
      current = step.match;

      // 6. Cross-plugin dogma via ctx.cardOwner(): base's actDogma invokes toyext's card.T001.0 handler.
      step = submit(rulesetA, current, { type: "dogma", seat: "alice", color: "blue" });
      expect(step.outcome.status).toBe("committed");
      expect(step.match.committed.store.extDogmaRan).toBe(1);
    },
  );

  test(
    "leak-safe event redaction, private reveal, dynamic visibility hook, and delta newEvents across multi-decision chains",
    () => {
      const peekExt: PluginBundle = {
        manifest: {
          id: "peekext",
          version: "0.1.0",
          engineApi: "^0.1",
          requires: ["base"],
          zones: [{ id: "shadow", owner: "seat", keyed: false, cards: "none", count: "none" }],
          store: [
            { id: "hiddenNote", scope: "seat", visibility: "none", initial: null },
            { id: "peekHand", scope: "shared", visibility: "none", initial: false },
          ],
          ops: [
            { id: "shadowStep", handler: "opShadowStep" },
            { id: "privatePeek", handler: "opPrivatePeek" },
            { id: "setPeek", handler: "opSetPeek" },
          ],
          actions: [{ id: "spy_chain", handler: "actSpyChain", validate: "allow" }],
          hooks: [{ id: "peekext.handVis", point: "visibility", handler: "handVisibility" }],
        },
        handlers: {
          allow: () => null,
          opShadowStep(ctx: OpCtx, args: { seat: string; card: string }) {
            ctx.move(args.card, { zone: "shadow", seat: args.seat }, { zone: "shadow", seat: args.seat }, "bottom");
            ctx.setStore("hiddenNote", "touched", args.seat);
          },
          opPrivatePeek(ctx: OpCtx, args: { target: string; viewer: string; card: string }) {
            ctx.reveal(args.card, Z.hand(args.target), [args.viewer]);
          },
          opSetPeek(ctx: OpCtx, args: { enabled: boolean }) {
            ctx.setStore("peekHand", args.enabled);
          },
          handVisibility(
            ctx: Ctx,
            input: { zone: string; seat?: string; viewer: string | null; defaultCards: boolean; defaultCount: boolean },
          ) {
            if (input.zone === "hand" && input.seat === "bob" && input.viewer === "alice" && ctx.store<boolean>("peekHand")) {
              return { cards: true, count: true };
            }
            return { cards: input.defaultCards, count: input.defaultCount };
          },
          actSpyChain(ctx: Ctx, action: { seat: string }) {
            const shadowCard = ctx.pile({ zone: "shadow", seat: "bob" }).cards[0]!;
            const bobHandCard = ctx.pile(Z.hand("bob")).cards[0]!;
            ctx.op("shadowStep", { seat: "bob", card: shadowCard });
            ctx.op("privatePeek", { target: "bob", viewer: action.seat, card: bobHandCard });
            ctx.op("setPeek", { enabled: true });

            ctx.choose({
              seat: action.seat,
              prompt: "peekext.step1",
              options: [{ id: "ok" }],
              min: 1,
              max: 1,
            });
            ctx.op("draw", { seat: action.seat, age: 1 });
            ctx.choose({
              seat: "bob",
              prompt: "peekext.step2",
              options: [{ id: "ok" }],
              min: 1,
              max: 1,
            });
            ctx.op("setPeek", { enabled: false });
          },
        },
      };

      const ruleset = loadRuleset([basePlugin(), peekExt]);
      const match = freshMatch(ruleset, "phase2-visibility");
      const state = structuredClone(match.committed);
      setTurn(state, { phase: "playing", active: 0, actionsRemaining: 2, turnNumber: 2, turnsStarted: 2 });
      place(state, "B015", { zone: "shadow", seat: "bob" });
      const bobCard = pileCards(state, Z.hand("bob"))[0]!;

      // Step 1: submit opens the chain with peekHand = true.
      const step1 = submit(ruleset, { committed: state, open: null }, { type: "spy_chain", seat: "alice" });
      expect(step1.outcome.status).toBe("pending");
      if (step1.outcome.status !== "pending") throw new Error("expected pending");
      expect(step1.outcome.newEvents.length).toBeGreaterThan(0);

      // Dynamic visibility: Alice sees Bob's hand cards while peekHand is true; spectator does not.
      const alicePendingView = matchView(ruleset, step1.match, "alice");
      const specPendingView = matchView(ruleset, step1.match, null);
      const bobHandForAlice = alicePendingView.piles.find((p) => p.zone === "hand" && p.seat === "bob");
      const bobHandForSpec = specPendingView.piles.find((p) => p.zone === "hand" && p.seat === "bob");
      expect(bobHandForAlice?.cards).toContain(bobCard);
      expect(bobHandForSpec?.cards).toBeUndefined();

      // Leak-safe redaction: op, hidden store, hidden-zone move are null for all; private reveal visible to Alice only.
      const allPendingEvents = step1.outcome.newEvents;
      for (const ev of allPendingEvents) {
        if (ev.type === "op") {
          expect(redactEvent(ev, "alice")).toBeNull();
          expect(redactEvent(ev, "bob")).toBeNull();
        }
        if (ev.type === "store" && (ev.id === "hiddenNote" || ev.id === "peekHand")) {
          expect(redactEvent(ev, "alice")).toBeNull();
          expect(redactEvent(ev, "bob")).toBeNull();
        }
        if (ev.type === "move" && ev.to.zone === "shadow") {
          expect(redactEvent(ev, "alice")).toBeNull();
          expect(redactEvent(ev, "bob")).toBeNull();
        }
        if (ev.type === "reveal") {
          expect(redactEvent(ev, "alice")).not.toBeNull();
          expect(redactEvent(ev, "bob")).toBeNull();
          expect(redactEvent(ev, null)).toBeNull();
        }
      }

      // Step 2 & 3: answer delta newEvents must be strictly disjoint and reconstruct the full committed event list.
      const step2 = answer(ruleset, step1.match, "alice", ["ok"]);
      expect(step2.outcome.status).toBe("pending");
      if (step2.outcome.status !== "pending") throw new Error("expected pending");
      expect(step2.outcome.newEvents.length).toBeGreaterThan(0);
      expect(step2.outcome.newEvents[0]!.seq).toBeGreaterThan(
        step1.outcome.newEvents[step1.outcome.newEvents.length - 1]!.seq,
      );

      const step3 = answer(ruleset, step2.match, "bob", ["ok"]);
      expect(step3.outcome.status).toBe("committed");
      if (step3.outcome.status !== "committed") throw new Error("expected committed");
      expect(step3.outcome.newEvents.length).toBeGreaterThan(0);
      expect([...step1.outcome.newEvents, ...step2.outcome.newEvents, ...step3.outcome.newEvents]).toEqual([
        ...step3.outcome.events,
      ] as unknown as KEvent[]);

      // After commit (peekHand = false), dynamic visibility expires and Alice can no longer see Bob's hand.
      const aliceAfterView = matchView(ruleset, step3.match, "alice");
      expect(aliceAfterView.piles.find((p) => p.zone === "hand" && p.seat === "bob")?.cards).toBeUndefined();
    },
  );
});
