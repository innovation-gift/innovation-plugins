import type { CardId } from "@innovation/engine";
import type { CardEffect } from "../cardctx.ts";
import { confirm, drawMany, extremeCards, junkAchievementInAges, maybeSplay } from "./helpers.ts";

/**
 * Age 3 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age1-3.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age3: Record<string, CardEffect[]> = {
  B026: [
    // Engineering, demand: the demanded seat gives every top card with a castle
    // (board colour order) to the activator's score pile.
    (c) => {
      for (const { color, card } of c.topCards(c.me)) {
        if (!c.hasIcon(card, "castle")) continue;
        if (c.transferTopCard(c.me, c.activator, color, "score") !== null) c.markDemandTransferred();
      }
    },
    // Engineering: optionally splay red left.
    (c) => {
      maybeSplay(c, ["red"], "left");
    },
  ],

  // Optics: draw and meld a 3. With a crown on it, draw and score a 4.
  // Otherwise give a score card (chosen when several) to an opponent with a
  // lower score total (chosen when several).
  B027: [
    (c) => {
      const drawn = c.drawAndMeld(c.me, 3);
      if (drawn === null) return;
      if (c.hasIcon(drawn, "crown")) {
        c.drawAndScore(c.me, 4);
        return;
      }
      const mine = c.scoreTotal(c.me);
      const lower = c.opponents(c.me).filter((seat) => c.scoreTotal(seat) < mine);
      const scoreCards = c.scorePile(c.me);
      if (lower.length === 0 || scoreCards.length === 0) return;
      const [card] =
        scoreCards.length === 1
          ? scoreCards
          : c.chooseCards({ prompt: "pick_score", cards: scoreCards, min: 1, max: 1 });
      if (card === undefined) return;
      const [target] =
        lower.length === 1
          ? lower
          : c.chooseOptions({ prompt: "pick_opponent", options: lower.map((id) => ({ id })), min: 1, max: 1 });
      if (target === undefined) return;
      c.transfer({ from: c.me, to: target, card, source: "score", dest: "score" });
    },
  ],

  B028: [
    // Machinery, demand: the demanded seat swaps its whole hand with the
    // activator's highest hand cards.
    (c) => {
      const theirs = c.hand(c.me);
      const highest = extremeCards(c, c.hand(c.activator), "highest");
      const swapped = c.exchange(
        { seat: c.me, zone: "hand", cards: theirs },
        { seat: c.activator, zone: "hand", cards: highest },
      );
      if (swapped) c.markDemandTransferred();
    },
    // Machinery: score a hand card with a castle (chooses when several).
    (c) => {
      const eligible = c.hand(c.me).filter((id) => c.hasIcon(id, "castle"));
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "score_castle", cards: eligible, min: 1, max: 1 });
      if (card !== undefined) c.score(c.me, card);
    },
    // Machinery: optionally splay red left.
    (c) => {
      maybeSplay(c, ["red"], "left");
    },
  ],

  B029: [
    // Medicine, demand: swap a highest card of the demanded seat's score pile
    // (it chooses on a tie) with a lowest card of the activator's score pile
    // (the activator chooses on a tie). Either side may be empty.
    (c) => {
      const theirHigh = extremeCards(c, c.scorePile(c.me), "highest");
      const myLow = extremeCards(c, c.scorePile(c.activator), "lowest");
      if (theirHigh.length === 0 && myLow.length === 0) return;
      const [theirCard] =
        theirHigh.length <= 1
          ? theirHigh
          : c.chooseCards({ prompt: "pick_highest_score", cards: theirHigh, min: 1, max: 1 });
      const [myCard] =
        myLow.length <= 1
          ? myLow
          : c.chooseCards({ seat: c.activator, prompt: "pick_lowest_score", cards: myLow, min: 1, max: 1 });
      const swapped = c.exchange(
        { seat: c.me, zone: "score", cards: theirCard === undefined ? [] : [theirCard] },
        { seat: c.activator, zone: "score", cards: myCard === undefined ? [] : [myCard] },
      );
      if (swapped) c.markDemandTransferred();
    },
    // Medicine: junk an available 3 or 4 achievement (a decision only when both are available).
    (c) => {
      junkAchievementInAges(c, [3, 4], false);
    },
  ],

  // Compass, demand: the demanded seat moves a non-green top card with a leaf
  // (chooses when several) to the top of the activator's board, then melds a
  // top card without a leaf from the activator's board (chooses when several),
  // whether or not anything moved first.
  B030: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "green" && c.hasIcon(t.card, "leaf"))
        .map((t) => t.card);
      if (eligible.length > 0) {
        const [card] =
          eligible.length === 1
            ? eligible
            : c.chooseCards({ prompt: "transfer_leaf", cards: eligible, min: 1, max: 1 });
        if (
          card !== undefined &&
          c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "board_top" })
        ) {
          c.markDemandTransferred();
        }
      }
      const meldable = c
        .topCards(c.activator)
        .filter((t) => !c.hasIcon(t.card, "leaf"))
        .map((t) => t.card);
      if (meldable.length === 0) return;
      const [card] =
        meldable.length === 1 ? meldable : c.chooseCards({ prompt: "meld_no_leaf", cards: meldable, min: 1, max: 1 });
      if (card !== undefined) c.meld(c.me, card, "board_top", c.activator);
    },
  ],

  B031: [
    // Paper: optionally splay green or blue left.
    (c) => {
      maybeSplay(c, ["green", "blue"], "left");
    },
    // Paper: score a top card with a leaf (chooses when several); if scored,
    // draw a 4 per colour now splayed left.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => c.hasIcon(t.card, "leaf"))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "score_leaf", cards: eligible, min: 1, max: 1 });
      if (card === undefined || !c.score(c.me, card, "board_top", c.me, true)) return;
      const splayedLeft = c.colors().filter((color) => c.pile(c.me, color).splay === "left").length;
      drawMany(c, c.me, 4, splayedLeft);
    },
  ],

  B032: [
    // Alchemy: draw and reveal a 4 per colour whose pile shows a castle; if any
    // drawn card is red, return the whole hand.
    (c) => {
      const count = c.countColorsWithIcon(c.me, "castle");
      let sawRed = false;
      for (let i = 0; i < count; i++) {
        const drawn = c.drawAndReveal(c.me, 4);
        if (drawn !== null && c.colorOf(drawn) === "red") sawRed = true;
      }
      if (!sawRed) return;
      for (const card of c.hand(c.me)) c.returnCard(c.me, card);
    },
    // Alchemy: meld a hand card, then score a hand card (each chosen when
    // several; a single hand card is melded and nothing is scored).
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      if (hand.length === 1) {
        c.meld(c.me, hand[0]!);
        return;
      }
      const [melded] = c.chooseCards({ prompt: "meld", cards: hand, min: 1, max: 1 });
      if (melded !== undefined) c.meld(c.me, melded);
      const rest = c.hand(c.me);
      if (rest.length === 0) return;
      const [scored] =
        rest.length === 1 ? rest : c.chooseCards({ prompt: "score", cards: rest, min: 1, max: 1 });
      if (scored !== undefined) c.score(c.me, scored);
    },
  ],

  B033: [
    // Translation: optionally (yes/no) meld the whole score pile, in the order
    // chosen when it holds more than one card.
    (c) => {
      if (c.scorePile(c.me).length === 0) return;
      if (!confirm(c, "confirm")) return;
      const score = c.scorePile(c.me);
      const order: CardId[] =
        score.length <= 1
          ? score
          : c.chooseCards({ prompt: "order", cards: score, min: score.length, max: score.length, ordered: true });
      for (const card of order) c.meld(c.me, card, "score", c.me);
    },
    // Translation: a non-empty board whose every top card has a crown claims the world special achievement.
    (c) => {
      const tops = c.topCards(c.me);
      if (tops.length > 0 && tops.every((t) => c.hasIcon(t.card, "crown"))) c.claimSpecial(c.me, "world");
    },
  ],

  // Education: optionally return a highest score card; if returned, draw a
  // card two above the highest value left in the score pile (0 when empty).
  B034: [
    (c) => {
      const highest = extremeCards(c, c.scorePile(c.me), "highest");
      if (highest.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return_highest_score", cards: highest, min: 0, max: 1 });
      if (pick === undefined || !c.returnCard(c.me, pick, "score")) return;
      const remaining = extremeCards(c, c.scorePile(c.me), "highest");
      const base = remaining[0] === undefined ? 0 : c.value(remaining[0]);
      c.draw(c.me, base + 2);
    },
  ],

  B035: [
    // Feudalism, demand: the demanded seat gives a hand card with a castle
    // (chooses when several) to the activator's hand; if it does, every
    // available special achievement is junked.
    (c) => {
      const eligible = c.hand(c.me).filter((id) => c.hasIcon(id, "castle"));
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "transfer_castle", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "hand" })) {
        c.markDemandTransferred();
        c.junkAllSpecials();
      }
    },
    // Feudalism: optionally splay yellow or purple left; if splayed, draw a 3.
    (c) => {
      if (maybeSplay(c, ["yellow", "purple"], "left") !== null) c.draw(c.me, 3);
    },
  ],
};
