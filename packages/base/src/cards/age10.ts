import type { CardEffect } from "../cardctx.ts";
import { confirm, distinctValues, drawAndMeldMany, drawMany, maybeSplay, uniqueLeader } from "./helpers.ts";

/**
 * Age 10 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age10-11.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age10: Record<string, CardEffect[]> = {
  // Miniaturization: return a hand card (a decision only when there are
  // several). A returned 10 draws a 10 per distinct value in the score pile; a
  // returned 11 junks the whole 11 deck.
  B096: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [card] = hand.length === 1 ? hand : c.chooseCards({ prompt: "return", cards: hand, min: 1, max: 1 });
      if (card === undefined) return;
      const value = c.value(card);
      if (!c.returnCard(c.me, card)) return;
      if (value === 10) drawMany(c, c.me, 10, distinctValues(c, c.scorePile(c.me)).length);
      else if (value === 11) c.junkDeck(11);
    },
  ],

  B097: [
    // Robotics: score the top green card.
    (c) => {
      const green = c.topCard(c.me, "green");
      if (green !== null) c.score(c.me, green, "board_top", c.me, true);
    },
    // Robotics: draw and meld a 10; self-execute it if it shows a factory or a clock.
    (c) => {
      const drawn = c.drawAndMeld(c.me, 10);
      if (drawn !== null && (c.hasIcon(drawn, "factory") || c.hasIcon(drawn, "clock"))) c.selfExecute(c.me, drawn);
    },
  ],

  B098: [
    // Globalization, demand: the demanded seat returns a top card showing a
    // leaf (chooses when several).
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "leaf"));
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "return_leaf", cards: eligible, min: 1, max: 1 });
      if (card !== undefined && c.returnCard(c.me, card, "board_top")) c.markDemandReturned();
    },
    // Globalization: draw and meld an 11. If no seat still in the game shows
    // more leaves than factories, the only seat with the highest score wins.
    (c) => {
      c.drawAndMeld(c.me, 11);
      const active = c.activePlayers();
      if (active.some((seat) => c.iconCount(seat, "leaf") > c.iconCount(seat, "factory"))) return;
      const winner = uniqueLeader(
        active.map((seat) => ({ id: seat, value: c.scoreTotal(seat) })),
        "max",
      );
      if (winner !== null) c.win(winner);
    },
  ],

  B099: [
    // Stem Cells: with a non-empty hand, a yes/no decision; yes scores every
    // hand card, unrevealed.
    (c) => {
      if (c.hand(c.me).length === 0) return;
      if (!confirm(c, "score_all")) return;
      for (const card of c.hand(c.me)) c.score(c.me, card, "hand", c.me, false);
    },
    // Stem Cells: draw an 11.
    (c) => {
      c.draw(c.me, 11);
    },
  ],

  // Databases, demand: the demanded seat returns as many score cards as the
  // age of its highest standard achievement (all of them when it has no more;
  // nothing without a standard achievement).
  B100: [
    (c) => {
      const ages = c.achievements(c.me).standardAges;
      const highest = ages.length > 0 ? Math.max(...ages) : 0;
      const score = c.scorePile(c.me);
      if (highest <= 0 || score.length === 0) return;
      const count = Math.min(highest, score.length);
      const chosen =
        score.length <= count ? score : c.chooseCards({ prompt: "return_score", cards: score, min: count, max: count });
      for (const card of chosen) if (c.returnCard(c.me, card, "score")) c.markDemandReturned();
    },
  ],

  B101: [
    // Self Service: the executing seat wins with at least one achievement when
    // no opponent holds more than half its achievement count.
    (c) => {
      const opponents = c.opponents(c.me);
      const mine = c.achievementCount(c.me);
      if (mine > 0 && opponents.length > 0 && opponents.every((seat) => mine >= 2 * c.achievementCount(seat))) {
        c.win(c.me);
      }
    },
    // Self Service: self-execute another top card of this seat's board (no
    // decision with one candidate).
    (c) => {
      const candidates = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => id !== c.card);
      if (candidates.length === 0) return;
      const [target] =
        candidates.length === 1
          ? candidates
          : c.chooseCards({ prompt: "self_execute", cards: candidates, min: 1, max: 1 });
      if (target !== undefined) c.selfExecute(c.me, target);
    },
  ],

  B102: [
    // Bioengineering: score an opponent's top card showing a leaf, options
    // `${seat}:${card}` in turn order then colour order (no decision with one).
    (c) => {
      const candidates: Array<{ id: string; seat: string; card: string }> = [];
      for (const seat of c.opponents(c.me)) {
        for (const { card } of c.topCards(seat)) {
          if (c.hasIcon(card, "leaf")) candidates.push({ id: `${seat}:${card}`, seat, card });
        }
      }
      if (candidates.length === 0) return;
      const [id] =
        candidates.length === 1
          ? [candidates[0]!.id]
          : c.chooseOptions({ prompt: "score_leaf", options: candidates, min: 1, max: 1 });
      const pick = candidates.find((x) => x.id === id);
      if (pick) c.score(c.me, pick.card, "board_top", pick.seat, true);
    },
    // Bioengineering: if any seat still in the game shows fewer than two
    // leaves, the only seat showing the most leaves wins.
    (c) => {
      const active = c.activePlayers();
      if (!active.some((seat) => c.iconCount(seat, "leaf") < 2)) return;
      const winner = uniqueLeader(
        active.map((seat) => ({ id: seat, value: c.iconCount(seat, "leaf") })),
        "max",
      );
      if (winner !== null) c.win(winner);
    },
  ],

  B103: [
    // Software: draw and score a 10.
    (c) => {
      c.drawAndScore(c.me, 10);
    },
    // Software: draw and meld two 9s, then self-execute the second.
    (c) => {
      const melded = drawAndMeldMany(c, c.me, 9, 2);
      const second = melded[1];
      if (second !== undefined) c.selfExecute(c.me, second);
    },
  ],

  B104: [
    // A.I.: draw and score a 10.
    (c) => {
      c.drawAndScore(c.me, 10);
    },
    // A.I.: if Robotics and Software are both top cards among the seats still
    // in the game (on any boards), the only seat with the lowest score wins.
    (c) => {
      const active = c.activePlayers();
      const tops = new Set(active.flatMap((seat) => c.topCards(seat).map((t) => t.card)));
      if (!tops.has("B097") || !tops.has("B103")) return;
      const winner = uniqueLeader(
        active.map((seat) => ({ id: seat, value: c.scoreTotal(seat) })),
        "min",
      );
      if (winner !== null) c.win(winner);
    },
  ],

  B105: [
    // The Internet: optionally splay green up.
    (c) => {
      maybeSplay(c, ["green"], "up");
    },
    // The Internet: draw and score a 10.
    (c) => {
      c.drawAndScore(c.me, 10);
    },
    // The Internet: draw and meld two 10s.
    (c) => {
      drawAndMeldMany(c, c.me, 10, 2);
    },
  ],
};
