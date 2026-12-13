import {
  chooseCardValue,
  chooseColor,
  drawMany,
  returnAllInChosenOrder,
  valueOptions,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import {
  boardValue,
  junkAvailableAchievement,
  pickCard,
  scorePileValue,
} from "./helpers.js";

export const age4: Record<string, CardEffect[]> = {
  // A036
  A036: [
    (c) => {
      const vals: number[] = [];
      for (let v = 1; v <= c.maxAge(); v++) {
        if (v !== 5) vals.push(v);
      }
      const chosen = chooseCardValue(c, vals, { prompt: "choose_non_five" });
      if (chosen === null) return;
      let pilesReturned = 0;
      for (const seat of c.activePlayers()) {
        const matching = c.scorePile(seat).filter((id) => scorePileValue(c, id) === chosen);
        if (matching.length === 0) continue;
        const moved = returnAllInChosenOrder(c, seat, matching, "score", { prompt: "return_score_val" });
        if (moved.length > 0) pilesReturned++;
      }
      const scored: CardId[] = [];
      for (let i = 0; i < pilesReturned; i++) {
        const card = c.drawAndScore(c.me, 5);
        if (card !== null) scored.push(card);
      }
      if (scored.length > 0 && scored.every((id) => scorePileValue(c, id) === 5)) {
        c.junkDeck(chosen);
      }
    },
  ],

  // A037
  A037: [
    (c) => {
      // Activator chooses value blindly (1..maxAge) so victim's hidden score pile never leaks.
      const [picked] = c.chooseOptions({
        seat: c.activator,
        prompt: "choose_blind_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (picked === undefined) return;
      const val = Number(picked);
      const matching = c.scorePile(c.me).filter((id) => scorePileValue(c, id) === val);
      let movedAny = false;
      for (const id of matching) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "score", dest: "score" })) {
          movedAny = true;
        }
      }
      if (!movedAny) return;
      c.markDemandTransferred();
      const boardMatches = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => boardValue(c, id) === val);
      const boardPick = pickCard(c, boardMatches, { prompt: "transfer_board_val" });
      if (boardPick !== null) {
        c.transfer({ from: c.me, to: c.activator, card: boardPick, source: "board_top", dest: "board_top" });
      }
    },
  ],

  // A038
  A038: [
    (c) => {
      const crownTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "crown"));
      let moved = false;
      for (const id of crownTops) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_top", dest: "score" })) {
          moved = true;
        }
      }
      if (moved) c.markDemandTransferred();
    },
    (c) => {
      const crownTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "crown"));
      const picked = pickCard(c, crownTops, { prompt: "score_crown_top" });
      if (picked !== null) c.score(c.me, picked, "board_top");
    },
  ],

  // A039
  A039: [
    (c) => {
      const maxGuess = c.hand(c.me).length + 5;
      const [numPick] = c.chooseOptions({
        prompt: "choose_number",
        options: valueOptions(0, maxGuess),
        min: 1,
        max: 1,
      });
      if (numPick === undefined) return;
      const guess = Number(numPick);
      const color = chooseColor(c, c.colors(), { prompt: "choose_color" });
      if (color === null) return;
      drawMany(c, c.me, 4, 5);
      const hand = c.revealZone(c.me, "hand");
      const matching = hand.filter((id) => c.colorOf(id) === color);
      if (matching.length === guess) {
        for (const id of matching) c.score(c.me, id, "hand");
        c.splay(c.me, color, "right");
      } else {
        returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
      }
    },
  ],

  // A040
  A040: [
    (c) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
    },
    (c) => {
      drawMany(c, c.me, 4, 3);
      const greens = c.hand(c.me).filter((id) => c.colorOf(id) === "green");
      const picked = pickCard(c, greens, { prompt: "meld_green" });
      if (picked !== null) c.meld(c.me, picked, "hand");
      const topGreen = c.topCard(c.me, "green");
      if (topGreen !== null) c.junkDeck(boardValue(c, topGreen));
    },
  ],

  // A041
  A041: [
    (c) => {
      if (c.hand(c.me).length >= 4) return;
      const nonGreenTops = c
        .topCards(c.me)
        .filter((t) => t.color !== "green")
        .map((t) => t.card);
      const returned = returnAllInChosenOrder(c, c.me, nonGreenTops, "board_top", { prompt: "return_non_green" });
      drawMany(c, c.me, 5, returned.length);
    },
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "meld_hand" });
      if (picked !== null) c.meld(c.me, picked, "hand");
    },
  ],

  // A042
  A042: [
    (c) => {
      const count = c.countColorsWithIcon(c.me, "castle");
      if (count <= 0) return;
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const n = Math.min(count, score.length);
      const chosen =
        score.length <= n ? [...score] : c.chooseCards({ prompt: "transfer_score", cards: score, min: n, max: n });
      let moved = false;
      for (const id of chosen) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "score", dest: "score" })) {
          moved = true;
        }
      }
      if (moved) c.markDemandTransferred();
    },
    (c) => {
      const castles = c.iconCount(c.me, "castle");
      if (castles > 0) junkAvailableAchievement(c, [castles], false, "junk_castle_ach");
    },
  ],

  // A043
  A043: [
    (c) => {
      for (;;) {
        const picked = pickCard(c, c.scorePile(c.me), { prompt: "return_score" });
        if (picked === null || !c.returnCard(c.me, picked, "score")) break;
        const retIcons = new Set(c.slotIcons(picked));
        const d5 = c.draw(c.me, 5);
        const d6 = c.draw(c.me, 6);
        const drawn = [d5, d6].filter((id): id is string => id !== null);
        const matching = drawn.filter((id) => c.slotIcons(id).some((ic) => retIcons.has(ic)));
        if (matching.length > 0) {
          const toReveal = pickCard(c, matching, { prompt: "reveal_matching" });
          if (toReveal !== null) c.reveal(c.me, toReveal, "hand");
          break;
        }
        const stillInHand = drawn.filter((id) => c.hand(c.me).includes(id));
        returnAllInChosenOrder(c, c.me, stillInHand, "hand", { prompt: "return_drawn" });
      }
    },
  ],

  // A044
  A044: [
    (c) => {
      const hand = c.revealZone(c.me, "hand");
      if (hand.length === 5 && new Set(hand.map((id) => c.colorOf(id))).size === 5) {
        c.win(c.me);
      }
    },
  ],

  // A045
  A045: [
    (c) => {
      const freq = new Map<number, number>();
      for (const { card } of c.topCards(c.me)) {
        const v = boardValue(c, card);
        freq.set(v, (freq.get(v) ?? 0) + 1);
      }
      const uniqueVals = [...freq.entries()]
        .filter(([, n]) => n === 1)
        .map(([v]) => v)
        .sort((a, b) => a - b);
      for (const v of uniqueVals) c.drawAndScore(c.me, v);
    },
  ],
};
