import {
  drawAndScoreMany,
  drawMany,
  extremeCards,
  maybeSplay,
  returnAllInChosenOrder,
  valueOptions,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import {
  forecastRemaining,
  foreshadow,
  isEligibleToAchieve,
  junkAnyAvailableAchievement,
} from "./helpers.ts";

/** Picks a card of `value` from `opp`'s score pile by set only (never exposing hidden card IDs). */
function pickOpponentScoreCardBySet(c: CardCtx, opp: Seat, value: number, promptPrefix: string): CardId | null {
  const matching = c.scorePile(opp).filter((id) => c.value(id) === value);
  if (matching.length === 0) return null;
  const sets = [...new Set(matching.map((id) => c.setOf(id)))].sort();
  const chosenSet =
    sets.length === 1
      ? sets[0]!
      : c.chooseOptions({
          prompt: `${promptPrefix}_set`,
          options: sets.map((s) => ({ id: s })),
          min: 1,
          max: 1,
        })[0];
  if (!chosenSet) return null;
  return matching.find((id) => c.setOf(id) === chosenSet) ?? null;
}

export const age8: Record<string, CardEffect[]> = {
  E076: [
    // Echo: meld a card from hand with leaf (reveal hand if none).
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const eligible = hand.filter((id) => c.hasIcon(id, "leaf"));
      if (eligible.length === 0) {
        c.revealZone(c.me, "hand");
        return;
      }
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_meld_leaf", cards: eligible, min: 1, max: 1 })[0];
      if (picked) c.meld(c.me, picked, "hand");
    },
    // Demand: return score card with clock (reveal on shortfall or reveal chosen), return top with clock; if both, junk achievementCount achievements.
    (c) => {
      const score = c.scorePile(c.me);
      const eligibleScore = score.filter((id) => c.hasIcon(id, "clock"));
      let returnedScore = false;
      if (eligibleScore.length === 0) {
        if (score.length > 0) c.revealZone(c.me, "score");
      } else {
        const pickedScore =
          eligibleScore.length === 1
            ? eligibleScore[0]
            : c.chooseCards({ prompt: "return_clock_score", cards: eligibleScore, min: 1, max: 1 })[0];
        if (pickedScore) {
          c.reveal(c.me, pickedScore, "score");
          if (c.returnCard(c.me, pickedScore, "score")) {
            returnedScore = true;
            c.markDemandReturned();
          }
        }
      }

      const eligibleTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "clock"));
      let returnedTop = false;
      if (eligibleTops.length > 0) {
        const pickedTop =
          eligibleTops.length === 1
            ? eligibleTops[0]
            : c.chooseCards({ prompt: "return_clock_top", cards: eligibleTops, min: 1, max: 1 })[0];
        if (pickedTop && c.returnCard(c.me, pickedTop, "board_top")) {
          returnedTop = true;
          c.markDemandReturned();
        }
      }

      if (!returnedScore || !returnedTop) return;
      const count = c.achievementCount(c.me);
      for (let i = 0; i < count; i++) {
        if (!junkAnyAvailableAchievement(c, c.me, "junk_achievement")) break;
      }
    },
  ],

  E077: [
    // Demand: transfer all hand cards without clock to activator hand; reveal remaining hand if non-empty.
    (c) => {
      const nonClock = c.hand(c.me).filter((id) => !c.hasIcon(id, "clock"));
      for (const id of nonClock) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
        }
      }
      if (c.hand(c.me).length > 0) {
        c.revealZone(c.me, "hand");
      }
    },
    // Foreseen: junk all cards from all boards.
    (c) => {
      if (!c.isForeseen) return;
      for (const seat of c.activePlayers()) {
        for (const color of c.colors()) {
          for (const id of [...c.pile(seat, color).cards]) {
            c.junk(seat, id, "board_any");
          }
        }
      }
    },
  ],

  E078: [
    // Echo: optional hand score.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "echo_score_hand", cards: hand, min: 0, max: 1 });
      if (picked) c.score(c.me, picked, "hand");
    },
    // Demand: return all score cards matching any of your top card values.
    (c) => {
      const topVals = new Set(c.topCards(c.me).map((t) => c.value(t.card)));
      if (topVals.size === 0) return;
      const matching = c.scorePile(c.me).filter((id) => topVals.has(c.value(id)));
      const moved = returnAllInChosenOrder(c, c.me, matching, "score", { prompt: "return_matching_score" });
      if (moved.length > 0) c.markDemandReturned();
    },
    // Junk all cards in the 9 deck.
    (c) => {
      c.junkDeck(9);
    },
  ],

  E079: [
    // Echo: draw a 7.
    (c) => {
      c.draw(c.me, 7);
    },
    // Draw and score a 7.
    (c) => {
      c.drawAndScore(c.me, 7);
    },
    // Draw a 7.
    (c) => {
      c.draw(c.me, 7);
    },
    // Foreseen: draw and score seven 7.
    (c) => {
      if (c.isForeseen) drawAndScoreMany(c, c.me, 7, 7);
    },
  ],

  E080: [
    // Draw and tuck three 8; repeat if any tucked card is green (bounded).
    (c) => {
      for (let iter = 0; iter < 120; iter++) {
        let tuckedGreen = false;
        for (let i = 0; i < 3; i++) {
          const tucked = c.drawAndTuck(c.me, 8);
          if (tucked !== null && c.colorOf(tucked) === "green") tuckedGreen = true;
        }
        if (!tuckedGreen) break;
      }
    },
    // Optional splay red up.
    (c) => {
      maybeSplay(c, ["red"], "up", { prompt: "splay_red_up" });
    },
  ],

  E081: [
    // Echo: return all cards from hand and draw two 8.
    (c) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "echo_return_hand" });
      drawMany(c, c.me, 8, 2);
    },
    // Return 1 score card -> draw & score two (val - 1).
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const picked =
        score.length === 1
          ? score[0]
          : c.chooseCards({ prompt: "return_score_card", cards: score, min: 1, max: 1 })[0];
      if (!picked) return;
      const val = c.value(picked);
      if (c.returnCard(c.me, picked, "score")) {
        drawAndScoreMany(c, c.me, Math.max(1, val - 1), 2);
      }
    },
  ],

  E082: [
    // For each color with bulb draw 9 (+10 if foreseen); meld one, return rest; if melded B104, win.
    (c) => {
      const bulbColors = c.countColorsWithIcon(c.me, "bulb");
      if (bulbColors <= 0) return;
      const drawn: CardId[] = [];
      for (let i = 0; i < bulbColors; i++) {
        const d = c.draw(c.me, 9);
        if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
      }
      if (c.isForeseen) {
        for (let i = 0; i < bulbColors; i++) {
          const d = c.draw(c.me, 10);
          if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
        }
      }
      if (drawn.length === 0) return;
      const toMeld =
        drawn.length === 1
          ? drawn[0]
          : c.chooseCards({ prompt: "meld_drawn", cards: drawn, min: 1, max: 1 })[0];
      if (!toMeld) return;
      const meldedOk = c.meld(c.me, toMeld, "hand");
      const rest = drawn.filter((id) => id !== toMeld && c.hand(c.me).includes(id));
      returnAllInChosenOrder(c, c.me, rest, "hand", { prompt: "return_rest_drawn" });
      if (meldedOk && toMeld === "B104") c.win(c.me);
    },
  ],

  E083: [
    // Echo: draw and tuck an 8.
    (c) => {
      c.drawAndTuck(c.me, 8);
    },
    // Choose a value; for each color with leaf draw that value; foreshadow any number of them.
    (c) => {
      const leafColors = c.countColorsWithIcon(c.me, "leaf");
      if (leafColors <= 0) return;
      const [valStr] = c.chooseOptions({
        prompt: "choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (!valStr) return;
      const val = Number(valStr);
      const drawn: CardId[] = [];
      for (let i = 0; i < leafColors; i++) {
        const d = c.draw(c.me, val);
        if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
      }
      const cap = forecastRemaining(c, c.me);
      if (drawn.length > 0 && cap > 0) {
        const chosen = c.chooseCards({
          prompt: "foreshadow_drawn",
          cards: drawn,
          min: 0,
          max: Math.min(drawn.length, cap),
        });
        for (const id of chosen) foreshadow(c, c.me, id, "hand");
      }
    },
    // Return all cards from your hand.
    (c) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_all_hand" });
    },
    // Optional splay yellow up.
    (c) => {
      maybeSplay(c, ["yellow"], "up", { prompt: "splay_yellow_up" });
    },
  ],

  E084: [
    // For each even bonus on board, draw that value; if foreseen, transfer drawn cards to available achievements.
    (c) => {
      const evenBonuses = c.visibleBonuses(c.me).filter((v) => v % 2 === 0);
      if (evenBonuses.length === 0) return;
      const drawn: CardId[] = [];
      for (const v of evenBonuses) {
        const d = c.draw(c.me, v);
        if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
      }
      if (c.isForeseen) {
        for (const id of drawn) {
          if (c.hand(c.me).includes(id)) {
            c.transfer({ from: c.me, to: c.me, card: id, source: "hand", dest: Z.pool(c.age(id)) });
          }
        }
      }
    },
    // Return lowest hand card once per visible odd bonus.
    (c) => {
      const oddCount = c.visibleBonuses(c.me).filter((v) => v % 2 === 1).length;
      for (let i = 0; i < oddCount; i++) {
        const lowest = extremeCards(c, c.hand(c.me), "lowest");
        if (lowest.length === 0) break;
        const picked =
          lowest.length === 1
            ? lowest[0]
            : c.chooseCards({ prompt: "return_lowest_hand", cards: lowest, min: 1, max: 1 })[0];
        if (!picked) break;
        c.returnCard(c.me, picked, "hand");
      }
    },
  ],

  E085: [
    // Echo: draw and meld an 8.
    (c) => {
      c.drawAndMeld(c.me, 8);
    },
    // Choose unfiltered value 1..maxAge and opponent; transfer matching score card to opponent's board;
    // if opponent has achievement of same value & c.me eligible, achieve matching score card from opponent's score.
    (c) => {
      const opps = c.opponents(c.me);
      if (opps.length === 0) return;
      const [valStr] = c.chooseOptions({
        prompt: "choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (!valStr) return;
      const val = Number(valStr);
      const opp =
        opps.length === 1
          ? opps[0]!
          : c.chooseOptions({
              prompt: "choose_opponent",
              options: opps.map((id) => ({ id })),
              min: 1,
              max: 1,
            })[0];
      if (!opp) return;

      const toBoard = pickOpponentScoreCardBySet(c, opp, val, "transfer_score");
      if (toBoard) {
        c.transfer({ from: opp, to: opp, card: toBoard, source: "score", dest: "board_top" });
      }

      if (c.achievements(opp).standardAges.includes(val) && isEligibleToAchieve(c, c.me, val)) {
        const toAchieve = pickOpponentScoreCardBySet(c, opp, val, "achieve_score");
        if (toAchieve) {
          c.achieveCard(c.me, toAchieve, "score", opp);
        }
      }
    },
  ],
};
