import {
  extremeCards,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  boardValue,
  claimAvailableAchievement,
  junkAvailableAchievement,
  maxVisibleSingleIconInPile,
  pickCard,
  scorePileValue,
} from "./helpers.ts";

export const age6: Record<string, CardEffect[]> = {
  // A056
  A056: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "reveal_hand" });
      if (picked === null) return;
      c.reveal(c.me, picked, "hand");
      const val = boardValue(c, picked);
      const actVals = new Set(c.topCards(c.activator).map((t) => boardValue(c, t.card)));
      if (actVals.has(val)) {
        const ret1 = c.returnCard(c.me, picked, "hand");
        const boardCards = [...c.pile(c.me, c.colorOf(picked)).cards];
        const ret2 = returnAllInChosenOrder(c, c.me, boardCards, "board_any", { prompt: "return_board_color" });
        if (ret1 || ret2.length > 0) c.markDemandReturned();
      }
    },
  ],

  // A057
  A057: [
    (c) => {
      let moved = false;
      const highHand = extremeCards(c, c.hand(c.me), "highest", false);
      const hPick = pickCard(c, highHand, { prompt: "transfer_high_hand" });
      if (hPick !== null && c.transfer({ from: c.me, to: c.activator, card: hPick, source: "hand", dest: "hand" })) {
        moved = true;
      }
      const highScore = extremeCards(c, c.scorePile(c.me), "highest", false);
      const sPick = pickCard(c, highScore, { prompt: "transfer_high_score" });
      if (sPick !== null && c.transfer({ from: c.me, to: c.activator, card: sPick, source: "score", dest: "score" })) {
        moved = true;
      }
      const factoryTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "factory"));
      const highFactory = extremeCards(c, factoryTops, "highest", true);
      const fPick = pickCard(c, highFactory, { prompt: "transfer_high_factory" });
      if (
        fPick !== null &&
        c.transfer({ from: c.me, to: c.activator, card: fPick, source: "board_top", dest: "board_top" })
      ) {
        moved = true;
      }
      if (moved) c.markDemandTransferred();
    },
  ],

  // A058
  A058: [
    (c) => {
      let moved = false;
      if (c.transferTopCard(c.me, c.activator, "red", "score") !== null) moved = true;
      if (c.transferTopCard(c.me, c.activator, "green", "board_top") !== null) moved = true;
      const yellowScores = c.scorePile(c.me).filter((id) => c.colorOf(id) === "yellow");
      const yPick = pickCard(c, yellowScores, { prompt: "transfer_yellow_score" });
      if (yPick !== null && c.transfer({ from: c.me, to: c.activator, card: yPick, source: "score", dest: "score" })) {
        moved = true;
      }
      const purpleScores = c.scorePile(c.me).filter((id) => c.colorOf(id) === "purple");
      const pPick = pickCard(c, purpleScores, { prompt: "transfer_purple_score" });
      if (pPick !== null && c.transfer({ from: c.me, to: c.activator, card: pPick, source: "score", dest: "hand" })) {
        moved = true;
      }
      if (moved) c.markDemandTransferred();
    },
  ],

  // A059
  A059: [
    (c) => {
      for (;;) {
        const melded = c.drawAndMeld(c.me, 6);
        if (melded === null) break;
        const color = c.colorOf(melded);
        const presentCounts = c
          .colors()
          .map((col) => c.visibleCardCount(c.me, col))
          .filter((n) => n > 0);
        const minVis = Math.min(...presentCounts);
        if (c.visibleCardCount(c.me, color) === minVis) {
          if (c.score(c.me, melded, "board_top")) continue;
        }
        break;
      }
    },
  ],

  // A060
  A060: [
    (c) => {
      c.drawAndScore(c.me, 1);
      const sum = c.scorePile(c.me).reduce((acc, id) => acc + scorePileValue(c, id), 0);
      const val = Math.ceil(sum / 5);
      c.drawAndScore(c.me, Math.max(1, val));
      if (val > 0) c.junkDeck(val);
    },
  ],

  // A061
  A061: [
    (c) => {
      const chosen = c.chooseOptions({
        prompt: "choose_three_colors",
        options: c.colors().map((col) => ({ id: col })),
        min: 3,
        max: 3,
      });
      const drawn = c.drawAndReveal(c.me, 8);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      if (chosen.includes(color)) {
        c.score(c.me, drawn, "hand");
        c.splay(c.me, color, "up");
      } else {
        const scoreMatches = c.scorePile(c.me).filter((id) => c.colorOf(id) === color);
        returnAllInChosenOrder(c, c.me, scoreMatches, "score", { prompt: "return_score_color" });
        if (c.canSplay(c.me, color, "none")) c.splay(c.me, color, "none");
      }
    },
  ],

  // A062
  A062: [
    (c) => {
      let count = 0;
      let sum = 0;
      const hPick = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      if (hPick !== null && c.returnCard(c.me, hPick, "hand")) {
        count++;
        sum += scorePileValue(c, hPick);
      }
      const bPick = pickCard(
        c,
        c.topCards(c.me).map((t) => t.card),
        { prompt: "return_top" },
      );
      if (bPick !== null && c.returnCard(c.me, bPick, "board_top")) {
        count++;
        sum += boardValue(c, bPick);
      }
      if (count === 2 && sum === 10) {
        c.drawAndScore(c.me, 10);
      } else if (sum > 0) {
        c.junkDeck(sum);
      }
    },
  ],

  // A063
  A063: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "tuck_hand" });
      if (picked === null || !c.tuck(c.me, picked, "hand")) return;
      const color = c.colorOf(picked);
      c.splay(c.me, color, "right");
      const maxIcons = maxVisibleSingleIconInPile(c, c.me, color);
      c.draw(c.me, Math.max(1, maxIcons));
    },
  ],

  // A064
  A064: [
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      const highest = extremeCards(c, tops, "highest", true);
      const picked = pickCard(c, highest, { prompt: "choose_highest_color" });
      if (picked === null) return;
      const color = c.colorOf(picked);
      const pile = c.pile(c.me, color).cards;
      if (pile.length > 1) {
        c.meld(c.me, pile[0]!, "board_bottom");
      }
    },
    (c) => {
      claimAvailableAchievement(c, { standardOnly: true, prompt: "claim_std" });
      junkAvailableAchievement(c, undefined, false, "junk_std");
    },
  ],

  // A065
  A065: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const n = Math.min(2, hand.length);
      const chosen =
        hand.length <= n ? [...hand] : c.chooseCards({ prompt: "reveal_return_two", cards: hand, min: n, max: n });
      for (const id of chosen) c.reveal(c.me, id, "hand");
      const returned = returnAllInChosenOrder(c, c.me, chosen, "hand", { prompt: "return_order" });
      if (returned.length === 2) {
        const [a, b] = returned;
        if (boardValue(c, a!) === boardValue(c, b!)) {
          c.draw(c.me, boardValue(c, a!) + 1);
        }
        if (c.colorOf(a!) === c.colorOf(b!)) {
          claimAvailableAchievement(c, { prompt: "claim_same_color" });
        }
      }
    },
  ],
};
