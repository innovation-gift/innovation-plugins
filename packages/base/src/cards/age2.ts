import type { CardEffect } from "../cardctx.js";
import { distinctValues, drawAndScoreMany, drawMany, extremeCards } from "./helpers.js";

/**
 * Age 2 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age1-3.ts`. Comments describe behaviour, not printed text.
 */
export const age2: Record<string, CardEffect[]> = {
  B016: [
    // Construction, demand: the demanded seat gives two hand cards (chooses
    // which when it holds more than two) to the activator's hand, then draws a 2.
    (c) => {
      const hand = c.hand(c.me);
      const given =
        hand.length <= 2 ? hand : c.chooseCards({ prompt: "transfer_two", cards: hand, min: 2, max: 2 });
      for (const card of given) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
        }
      }
      c.draw(c.me, 2);
    },
    // Construction: the only seat with five top cards claims the empire special achievement.
    (c) => {
      if (c.topCards(c.me).length !== 5) return;
      if (c.opponents(c.me).some((seat) => c.topCards(seat).length === 5)) return;
      c.claimSpecial(c.me, "empire");
    },
  ],

  // Road Building: meld one or two hand cards in the order chosen. After
  // melding two, optionally give the top red card to an opponent's board, then
  // meld that opponent's top green card.
  B017: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "meld", cards: hand, min: 1, max: 2, ordered: true });
      let melded = 0;
      for (const card of picked) if (c.meld(c.me, card)) melded++;
      if (melded !== 2) return;
      const opponents = c.opponents(c.me);
      if (c.topCard(c.me, "red") === null || opponents.length === 0) return;
      const [target] = c.chooseOptions({
        prompt: "transfer_red",
        options: opponents.map((id) => ({ id })),
        min: 0,
        max: 1,
      });
      if (target === undefined) return;
      if (c.transferTopCard(c.me, target, "red", "board_top") === null) return;
      const green = c.topCard(target, "green");
      if (green !== null) c.meld(c.me, green, "board_top", target);
    },
  ],

  // Canal Building: optionally either swap the highest hand cards with the
  // highest score cards, or junk the whole 3 deck.
  B018: [
    (c) => {
      const [mode] = c.chooseOptions({
        prompt: "mode",
        options: [{ id: "exchange" }, { id: "junk3" }],
        min: 0,
        max: 1,
      });
      if (mode === "exchange") {
        c.exchange(
          { seat: c.me, zone: "hand", cards: extremeCards(c, c.hand(c.me), "highest") },
          { seat: c.me, zone: "score", cards: extremeCards(c, c.scorePile(c.me), "highest") },
        );
      } else if (mode === "junk3") {
        c.junkDeck(3);
      }
    },
  ],

  B019: [
    // Fermenting: draw a 2 for each colour whose pile shows a leaf.
    (c) => {
      drawMany(c, c.me, 2, c.countColorsWithIcon(c.me, "leaf"));
    },
    // Fermenting: optionally tuck a green hand card. Otherwise junk the 2 deck,
    // and junk this card from every board where it is the top card.
    (c) => {
      const greens = c.hand(c.me).filter((id) => c.colorOf(id) === "green");
      if (greens.length > 0) {
        const [pick] = c.chooseCards({ prompt: "tuck_green", cards: greens, min: 0, max: 1 });
        if (pick !== undefined && c.tuck(c.me, pick)) return;
      }
      c.junkDeck(2);
      for (const seat of c.activePlayers()) {
        if (c.topCard(seat, c.colorOf(c.card)) === c.card) c.junk(seat, c.card, "board_top");
      }
    },
  ],

  // Currency: optionally return any number of hand cards, then draw and score
  // a 2 per distinct value among the cards returned.
  B020: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: hand.length });
      const returned: string[] = [];
      for (const card of picked) if (c.returnCard(c.me, card)) returned.push(card);
      drawAndScoreMany(c, c.me, 2, distinctValues(c, returned).length);
    },
  ],

  B021: [
    // Mapmaking, demand: the demanded seat gives a value-1 card from its score
    // pile to the activator's score pile (chooses which when several).
    (c) => {
      const ones = c.scorePile(c.me).filter((id) => c.value(id) === 1);
      if (ones.length === 0) return;
      const [card] = ones.length === 1 ? ones : c.chooseCards({ prompt: "transfer_one", cards: ones, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
    // Mapmaking: if the demand transferred any card, draw and score a 1.
    (c) => {
      if (c.demandTransferred()) c.drawAndScore(c.me, 1);
    },
  ],

  // Calendar: with more score cards than hand cards, draw two 3s.
  B022: [
    (c) => {
      if (c.scorePile(c.me).length > c.hand(c.me).length) drawMany(c, c.me, 3, 2);
    },
  ],

  // Mathematics: optionally return a hand card, then draw and meld one higher.
  B023: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (pick === undefined) return;
      const value = c.value(pick);
      if (c.returnCard(c.me, pick)) c.drawAndMeld(c.me, value + 1);
    },
  ],

  B024: [
    // Monotheism, demand: the demanded seat gives a top card of a colour absent
    // from the activator's board to the activator's score pile, then draws and tucks a 1.
    (c) => {
      const theirColors = new Set(c.topCards(c.activator).map((t) => t.color));
      const eligible = c
        .topCards(c.me)
        .filter((t) => !theirColors.has(t.color))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "transfer_top", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "score" })) {
        c.markDemandTransferred();
        c.drawAndTuck(c.me, 1);
      }
    },
    // Monotheism: draw and tuck a 1.
    (c) => {
      c.drawAndTuck(c.me, 1);
    },
  ],

  B025: [
    // Philosophy: optionally splay any one colour left (every colour is listed, unsplayable ones disabled).
    (c) => {
      const options = c.colors().map((color) => ({ id: color, enabled: c.canSplay(c.me, color, "left") }));
      if (!options.some((o) => o.enabled)) return;
      const [color] = c.chooseOptions({ prompt: "splay_left", options, min: 0, max: 1 });
      if (color !== undefined) c.splay(c.me, color, "left");
    },
    // Philosophy: optionally score a card from hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "score", cards: hand, min: 0, max: 1 });
      if (pick !== undefined) c.score(c.me, pick);
    },
  ],
};
