import {
  chooseCardValue,
  confirm,
  maybeSplay,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  achieveHighestJunkIfEligible,
  drawAndForeshadow,
  forecastRemaining,
  foreshadow,
  hasCardsInAgeDecks,
  meldAllInChosenOrder,
} from "./helpers.ts";

export const age5: Record<string, CardEffect[]> = {
  E046: [
    // Echo: draw and tuck a 4.
    (c) => {
      c.drawAndTuck(c.me, 4);
    },
    // Bounded reveal-6 loop: meld on factory, else foreshadow and stop.
    (c) => {
      for (let guard = 0; guard < 120; guard++) {
        const drawn = c.drawAndReveal(c.me, 6);
        if (drawn === null) break;
        if (c.hasIcon(drawn, "factory")) {
          c.meld(c.me, drawn, "hand");
        } else {
          foreshadow(c, c.me, drawn, "hand");
          break;
        }
      }
    },
    // Foreseen: score top card of each non-red color.
    (c) => {
      if (!c.isForeseen) return;
      for (const t of c.topCards(c.me)) {
        if (t.color !== "red") c.score(c.me, t.card, "board_top");
      }
    },
  ],

  E047: [
    // Demand: move non-red leaf/factory tops to activator; unforeseen triggers foreshadow 6.
    (c) => {
      let transferred = 0;
      for (const t of c.topCards(c.me)) {
        if (t.color !== "red" && (c.hasIcon(t.card, "leaf") || c.hasIcon(t.card, "factory"))) {
          if (c.transfer({ from: c.me, to: c.activator, card: t.card, source: "board_top", dest: "board_top" })) {
            c.markDemandTransferred();
            transferred++;
          }
        }
      }
      if (transferred > 0 && !c.isForeseen) {
        drawAndForeshadow(c, c.me, 6);
      }
    },
    // Draw and foreshadow a 6.
    (c) => {
      drawAndForeshadow(c, c.me, 6);
    },
  ],

  E048: [
    // Foreseen: meld all cards from hand in chosen order.
    (c) => {
      if (!c.isForeseen) return;
      meldAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "meld_all_hand" });
    },
    // Return all hand cards; for each top card with a bonus (in color order), draw and junk achievement of that bonus value.
    (c) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_all_hand" });
      for (const t of c.topCards(c.me)) {
        const bonuses = c.cardBonusValues(t.card);
        if (bonuses.length === 0) continue;
        const bonus = chooseCardValue(c, bonuses, { prompt: "choose_top_bonus" });
        if (bonus === null) continue;
        c.draw(c.me, bonus);
        c.junkAchievement(bonus);
      }
    },
  ],

  E049: [
    // Echo: score a top card from board without factory.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "factory"));
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_score_non_factory", cards: eligible, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "board_top");
    },
    // Draw and tuck a 4; if top card of tucked card's color has value < 4, draw and score a 4.
    (c) => {
      const tucked = c.drawAndTuck(c.me, 4);
      if (tucked === null) return;
      const top = c.topCard(c.me, c.colorOf(tucked));
      if (top !== null && c.value(top) < 4) {
        c.drawAndScore(c.me, 4);
      }
    },
    // Optional splay green right.
    (c) => {
      maybeSplay(c, ["green"], "right", { prompt: "splay_green_right" });
    },
  ],

  E050: [
    // Draw and score value equal to a bonus occurring >= 2 times on your board, if any.
    (c) => {
      const counts = new Map<number, number>();
      for (const b of c.visibleBonuses(c.me)) {
        counts.set(b, (counts.get(b) ?? 0) + 1);
      }
      const repeated = [...counts.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .map(([val]) => val);
      const chosen = chooseCardValue(c, repeated, { prompt: "choose_repeated_bonus" });
      if (chosen !== null) c.drawAndScore(c.me, chosen);
    },
    // Optional splay purple right.
    (c) => {
      maybeSplay(c, ["purple"], "right", { prompt: "splay_purple_right" });
    },
    // If >= 6 visible bonuses on your board, claim echoes-wealth.
    (c) => {
      if (c.visibleBonuses(c.me).length >= 6) {
        c.claimSpecial(c.me, "echoes-wealth");
      }
    },
  ],

  E051: [
    // Demand: return a top card from board of value < 3.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.value(id) < 3);
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "return_top_under_3", cards: eligible, min: 1, max: 1 })[0];
      if (picked && c.returnCard(c.me, picked, "board_top")) {
        c.markDemandReturned();
      }
    },
    // Choose deck 3, 4, or 5; optionally junk it; if junked > 0, achieve highest junk card if eligible.
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_deck_3_4_5",
        options: [{ id: "3" }, { id: "4" }, { id: "5" }],
        min: 1,
        max: 1,
      });
      if (!picked) return;
      const age = Number(picked);
      if (!hasCardsInAgeDecks(c, age)) return;
      if (!confirm(c, "junk_chosen_deck")) return;
      if (c.junkDeck(age) > 0) {
        achieveHighestJunkIfEligible(c, c.me, "achieve_junk");
      }
    },
  ],

  E052: [
    // Echo: draw and tuck a 5.
    (c) => {
      c.drawAndTuck(c.me, 5);
    },
    // Demand: draw and tuck a 5, then return top card of tucked card's color.
    (c) => {
      const tucked = c.drawAndTuck(c.me, 5);
      if (tucked === null) return;
      const top = c.topCard(c.me, c.colorOf(tucked));
      if (top !== null && c.returnCard(c.me, top, "board_top")) {
        c.markDemandReturned();
      }
    },
    // Return a top card from board.
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const picked =
        tops.length === 1
          ? tops[0]
          : c.chooseCards({ prompt: "return_top", cards: tops, min: 1, max: 1 })[0];
      if (picked) c.returnCard(c.me, picked, "board_top");
    },
    // Junk all cards in the 6 deck.
    (c) => {
      c.junkDeck(6);
    },
  ],

  E053: [
    // Echo: meld bottom green card (only when green pile has >= 2 cards).
    (c) => {
      const green = c.pile(c.me, "green").cards;
      if (green.length >= 2) c.meld(c.me, green[0]!, "board_bottom");
    },
    // Bounded loop: draw and meld (topYellowValue + 1); repeat while melded card is yellow,
    // or (isForeseen and melded card is red or purple).
    (c) => {
      for (let guard = 0; guard < 120; guard++) {
        const topYellow = c.topCard(c.me, "yellow");
        const val = (topYellow !== null ? c.value(topYellow) : 0) + 1;
        const melded = c.drawAndMeld(c.me, val);
        if (melded === null) break;
        const color = c.colorOf(melded);
        const repeat = color === "yellow" || (c.isForeseen && (color === "red" || color === "purple"));
        if (!repeat) break;
      }
    },
  ],

  E054: [
    // Echo: draw matching any active seat's hand value (numeric options only).
    (c) => {
      const values: number[] = [];
      for (const seat of c.activePlayers()) {
        for (const id of c.hand(seat)) values.push(c.value(id));
      }
      const val = chooseCardValue(c, values, { prompt: "echo_draw_hand_value" });
      if (val !== null) c.draw(c.me, val);
    },
    // If 5 top cards with 5 distinct values, return mandatory clamped 5 score cards, then draw & score each top value ascending.
    (c) => {
      const tops = c.topCards(c.me);
      if (tops.length !== 5) return;
      const vals = tops.map((t) => c.value(t.card));
      if (new Set(vals).size !== 5) return;

      const score = c.scorePile(c.me);
      const count = Math.min(5, score.length);
      if (count > 0) {
        if (score.length <= count) {
          returnAllInChosenOrder(c, c.me, score, "score", { prompt: "return_score_order" });
        } else {
          const chosen = c.chooseCards({
            prompt: "return_5_score",
            cards: score,
            min: count,
            max: count,
            ordered: true,
          });
          for (const id of chosen) c.returnCard(c.me, id, "score");
        }
      }

      for (const val of vals.sort((a, b) => a - b)) {
        c.drawAndScore(c.me, val);
      }
    },
  ],

  E055: [
    // Echo: draw matching any active seat's score-pile value (numeric options only).
    (c) => {
      const values: number[] = [];
      for (const seat of c.activePlayers()) {
        for (const id of c.scorePile(seat)) values.push(c.value(id));
      }
      const val = chooseCardValue(c, values, { prompt: "echo_draw_score_value" });
      if (val !== null) c.draw(c.me, val);
    },
    // Bounded loop: foreshadow a hand card; draw & reveal same value; if > top same color (empty = 0), meld & stop;
    // otherwise return it and optionally repeat when hand non-empty and forecast has room.
    (c) => {
      for (let guard = 0; guard < 120; guard++) {
        const hand = c.hand(c.me);
        if (hand.length === 0 || forecastRemaining(c, c.me) === 0) break;
        const picked =
          hand.length === 1
            ? hand[0]
            : c.chooseCards({ prompt: "foreshadow_hand", cards: hand, min: 1, max: 1 })[0];
        if (!picked) break;
        const val = c.value(picked);
        if (!foreshadow(c, c.me, picked, "hand")) break;

        const drawn = c.drawAndReveal(c.me, val);
        if (drawn === null) break;
        const topSameColor = c.topCard(c.me, c.colorOf(drawn));
        const topVal = topSameColor !== null ? c.value(topSameColor) : 0;
        if (c.value(drawn) > topVal && c.meld(c.me, drawn, "hand")) {
          break;
        }
        c.returnCard(c.me, drawn, "hand");
        if (c.hand(c.me).length === 0 || forecastRemaining(c, c.me) === 0) break;
        if (!confirm(c, "repeat_effect")) break;
      }
    },
  ],
};
