import {
  chooseColor,
  extremeCards,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  boardValue,
  claimAvailableAchievement,
  junkAvailableAchievement,
  pickCard,
  scorePileValue,
} from "./helpers.js";

export const age5: Record<string, CardEffect[]> = {
  // A046
  A046: [
    (c) => {
      const eligibleColors = c
        .colors()
        .filter((color) => c.visibleCardCount(c.me, color) > c.visibleCardCount(c.activator, color));
      const color = chooseColor(c, eligibleColors, { prompt: "choose_more_visible_color" });
      if (color === null) return;
      for (const id of [...c.pile(c.activator, color).cards]) {
        c.transfer({ from: c.activator, to: c.activator, card: id, source: "board_any", dest: "score" });
      }
      let moved = false;
      for (const id of [...c.pile(c.me, color).cards]) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_any", dest: "board_top" })) {
          moved = true;
        }
      }
      if (moved) c.markDemandTransferred();
    },
  ],

  // A047
  A047: [
    (c) => {
      if (c.scorePile(c.me).length === 0) {
        const color = chooseColor(c, c.colors(), { prompt: "score_color" });
        if (color === null) return;
        for (const id of [...c.pile(c.me, color).cards]) {
          c.score(c.me, id, "board_any");
        }
      } else {
        returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_score" });
      }
    },
  ],

  // A048
  A048: [
    (c) => {
      if (!c.isMyTurn()) return;
      const candidates: string[] = [];
      for (const opp of c.opponents(c.me)) {
        for (const { card } of c.topCards(opp)) {
          if (card !== "A048" && c.hasEffects(card)) candidates.push(card);
        }
      }
      const picked = pickCard(c, candidates, { prompt: "super_exec_other" });
      if (picked !== null) c.superExecute(c.me, picked);
    },
  ],

  // A049
  A049: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 6);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      c.returnCard(c.me, drawn, "hand");
      const top = c.topCard(c.me, color);
      const val = top !== null ? boardValue(c, top) : 0;
      const melded = c.drawAndMeld(c.me, val);
      if (melded !== null) c.selfExecute(c.me, melded);
    },
  ],

  // A050
  A050: [
    (c) => {
      for (;;) {
        const melded = c.drawAndMeld(c.me, 5);
        if (melded === null || c.colorOf(melded) === "green") break;
      }
    },
  ],

  // A051
  A051: [
    (c) => {
      for (const color of c.colors()) {
        const pile = c.pile(c.me, color).cards;
        if (pile.length > 0) c.score(c.me, pile[0]!, "board_bottom");
      }
      const picked = pickCard(c, c.scorePile(c.me), { prompt: "meld_from_score" });
      if (picked === null || !c.meld(c.me, picked, "score")) return;
      c.splay(c.me, c.colorOf(picked), "right");
      c.junkDeck(boardValue(c, picked));
    },
  ],

  // A052
  A052: [
    (c) => {
      let sum = 0;
      const lowHand = extremeCards(c, c.hand(c.me), "lowest", false);
      const hPick = pickCard(c, lowHand, { prompt: "return_low_hand" });
      if (hPick !== null && c.returnCard(c.me, hPick, "hand")) {
        sum += scorePileValue(c, hPick);
      }
      const tops = c.topCards(c.me).map((t) => t.card);
      const lowBoard = extremeCards(c, tops, "lowest", true);
      const bPick = pickCard(c, lowBoard, { prompt: "return_low_board" });
      if (bPick !== null && c.returnCard(c.me, bPick, "board_top")) {
        sum += boardValue(c, bPick);
      }
      c.drawAndScore(c.me, Math.max(1, sum));
    },
  ],

  // A053
  A053: [
    (c) => {
      const nonBlueTops = c
        .topCards(c.me)
        .filter((t) => t.color !== "blue")
        .map((t) => t.card);
      const returned = returnAllInChosenOrder(c, c.me, nonBlueTops, "board_top", { prompt: "return_non_blue" });
      const vals = returned.map((id) => boardValue(c, id)).sort((a, b) => a - b);
      for (const v of vals) c.drawAndMeld(c.me, v + 1);
    },
  ],

  // A054
  A054: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 6);
      if (drawn === null) return;
      if (c.colorOf(drawn) === "red") {
        claimAvailableAchievement(c, { standardOnly: true, prompt: "claim_std" });
      } else {
        junkAvailableAchievement(c, undefined, false, "junk_std");
      }
    },
  ],

  // A055
  A055: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "meld_hand" });
      if (picked !== null && c.meld(c.me, picked, "hand")) {
        claimAvailableAchievement(c, { ages: [boardValue(c, picked)], prompt: "claim_matching" });
        return;
      }
      const avail = c.availableAchievementAges();
      if (avail.length > 0) c.junkDeck(avail[0]!);
    },
  ],
};
