import {
  drawAndScoreMany,
  extremeCards,
  returnAllInChosenOrder,
  valueOptions,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { junkAvailableAchievement, pickCard, scorePileValue } from "./helpers.js";

export const age9: Record<string, CardEffect[]> = {
  // A086
  A086: [
    (c) => {
      let moved = false;
      for (const { color, card } of c.topCards(c.me)) {
        if (!c.hasDemand(card)) continue;
        const pile = c.pile(c.me, color).cards;
        const bottoms = pile.slice(0, Math.min(2, pile.length));
        for (const id of bottoms) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_any", dest: "score" })) {
            moved = true;
          }
        }
      }
      if (moved) c.markDemandTransferred();
    },
    (c) => {
      const demandTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasDemand(id));
      const picked = pickCard(c, demandTops, { prompt: "score_demand_top" });
      if (picked !== null && c.score(c.me, picked, "board_top")) {
        c.draw(c.me, 10);
      }
    },
  ],

  // A087
  A087: [
    (c) => {
      const hand9 = c.hand(c.me).filter((id) => scorePileValue(c, id) === 9);
      const hPick = pickCard(c, hand9, { prompt: "transfer_hand_nine" });
      if (hPick !== null && c.transfer({ from: c.me, to: c.activator, card: hPick, source: "hand", dest: "hand" })) {
        c.markDemandTransferred();
        return;
      }
      const score9 = c.scorePile(c.me).filter((id) => scorePileValue(c, id) === 9);
      const sPick = pickCard(c, score9, { prompt: "transfer_score_nine" });
      if (sPick !== null && c.transfer({ from: c.me, to: c.activator, card: sPick, source: "score", dest: "score" })) {
        c.markDemandTransferred();
        return;
      }
      c.win(c.activator);
    },
    (c) => {
      const highest = extremeCards(
        c,
        c.topCards(c.me).map((t) => t.card),
        "highest",
        true,
      );
      const picked = pickCard(c, highest, { prompt: "score_highest_top" });
      if (picked !== null) c.score(c.me, picked, "board_top");
    },
  ],

  // A088
  A088: [
    (c) => {
      const clockTops = c.topCards(c.me).filter((t) => c.hasIcon(t.card, "clock")).length;
      drawAndScoreMany(c, c.me, 9, clockTops);
    },
    (c) => {
      const n = c.scorePile(c.me).length;
      if (n > 0) c.junkDeck(n);
    },
  ],

  // A089
  A089: [
    (c) => {
      const m1 = c.drawAndMeld(c.me, 10);
      const m2 = c.drawAndMeld(c.me, 10);
      if (m1 !== null && m2 !== null && c.colorOf(m1) === c.colorOf(m2)) {
        c.win(c.me);
      }
    },
  ],

  // A090
  A090: [
    (c) => {
      for (const color of c.colors()) {
        if (c.canSplay(c.me, color, "none")) c.splay(c.me, color, "none");
      }
    },
    (c) => {
      const eligible = c.colors().filter((col) => c.canSplay(c.me, col, "up"));
      if (eligible.length === 0) return;
      const n = Math.min(2, eligible.length);
      const chosen =
        eligible.length <= n
          ? eligible
          : c.chooseOptions({
              prompt: "splay_up_two",
              options: eligible.map((col) => ({ id: col })),
              min: n,
              max: n,
            });
      for (const col of chosen) c.splay(c.me, col, "up");
    },
  ],

  // A091
  A091: [
    (c) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
      const drawn: CardId[] = [];
      for (let i = 0; i < 5; i++) {
        const card = c.drawAndReveal(c.me, 9);
        if (card !== null) drawn.push(card);
      }
      if (new Set(drawn.map((id) => c.colorOf(id))).size === 5) {
        c.win(c.me);
      }
    },
  ],

  // A092
  A092: [
    (c) => {
      const sameActor = c.scopeData<string>("a092Actor") === c.me;
      let runs = sameActor ? (c.scopeData<number>("a092Runs") ?? 0) : 0;
      c.setScopeData("a092Actor", c.me);
      while (runs < 32) {
        const melded = c.drawAndMeld(c.me, 9);
        if (melded === null) {
          c.setScopeData("a092Runs", 0);
          return;
        }
        const hasClock = c.hasIcon(melded, "clock");
        runs++;
        if (c.hasEffects(melded)) {
          c.setScopeData("a092Runs", hasClock ? runs : 0);
          const queued = c.selfExecute(c.me, melded, { resumeAfter: hasClock });
          if (!queued) {
            c.setScopeData("a092Runs", 0);
          }
          return;
        }
        if (!hasClock) {
          c.setScopeData("a092Runs", 0);
          return;
        }
      }
      c.setScopeData("a092Runs", 0);
    },
  ],

  // A093
  A093: [
    (c) => {
      const returned = returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_score" });
      c.drawAndScore(c.me, Math.max(1, returned.length));
    },
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_junk_val",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (picked !== undefined) c.junkDeck(Number(picked));
    },
  ],

  // A094
  A094: [
    (c) => {
      const sameActor = c.scopeData<string>("a094Actor") === c.me;
      const phase = sameActor ? (c.scopeData<string>("a094Phase") ?? "idle") : "idle";
      let runs = sameActor ? (c.scopeData<number>("a094Runs") ?? 0) : 0;
      c.setScopeData("a094Actor", c.me);
      if (phase === "resumed") {
        if (!c.lastSelfExecuteMutated()) {
          c.setScopeData("a094Phase", "idle");
          c.setScopeData("a094Runs", 0);
          return;
        }
        const drawn = c.draw(c.me, 10);
        if (drawn !== null) c.junk(c.me, drawn, "hand");
      } else {
        runs = 0;
      }
      if (runs >= 32) {
        c.setScopeData("a094Phase", "idle");
        c.setScopeData("a094Runs", 0);
        return;
      }
      const topBlue = c.topCard(c.me, "blue");
      if (topBlue === null || !c.hasEffects(topBlue)) {
        c.setScopeData("a094Phase", "idle");
        c.setScopeData("a094Runs", 0);
        return;
      }
      c.setScopeData("a094Phase", "resumed");
      c.setScopeData("a094Runs", runs + 1);
      if (!c.selfExecute(c.me, topBlue, { resumeAfter: true })) {
        c.setScopeData("a094Phase", "idle");
        c.setScopeData("a094Runs", 0);
      }
    },
  ],

  // A095
  A095: [
    (c) => {
      const hPick = pickCard(c, c.hand(c.me), { prompt: "score_hand_opt", optional: true });
      if (hPick !== null) c.score(c.me, hPick, "hand");
      const sPick = pickCard(c, c.scorePile(c.me), { prompt: "take_score_opt", optional: true });
      if (sPick !== null) c.transfer({ from: c.me, to: c.me, card: sPick, source: "score", dest: "hand" });
      if (c.scoreTotal(c.me) === 25) c.win(c.me);
    },
    (c) => {
      junkAvailableAchievement(c, undefined, false, "junk_std");
    },
  ],
};
