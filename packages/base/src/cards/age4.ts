import type { CardCtx, CardEffect } from "../cardctx.js";
import { maybeSplay } from "./helpers.js";

/**
 * Age 4 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age4-6.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */

/** How many of the seat's colours are splayed in any direction. */
function splayedColors(c: CardCtx): number {
  return c.colors().filter((color) => c.pile(c.me, color).splay !== "none").length;
}

export const age4: Record<string, CardEffect[]> = {
  // Colonialism: draw and tuck a 3; a green card junks the whole 5 deck. Keep
  // going while the tucked card shows a crown (at most 128 rounds, as legacy).
  B036: [
    (c) => {
      for (let round = 0; round < 128; round++) {
        const drawn = c.drawAndTuck(c.me, 3);
        if (drawn === null) break;
        if (c.colorOf(drawn) === "green") c.junkDeck(5);
        if (!c.hasIcon(drawn, "crown")) break;
      }
    },
  ],

  B037: [
    // Gunpowder, demand: the demanded seat gives a top card showing a castle
    // (chooses which when several) to the activator's score pile.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => c.hasIcon(t.card, "castle"))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_castle", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
    // Gunpowder: if the demand transferred any card, draw and score a 2.
    (c) => {
      if (c.demandTransferred()) c.drawAndScore(c.me, 2);
    },
  ],

  // Anatomy, demand: the demanded seat returns a score card (no decision with
  // one); if it did, it returns a top card of the same value (no decision with
  // one), and if that worked the whole 4 deck is junked.
  B038: [
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [picked] =
        score.length === 1 ? score : c.chooseCards({ prompt: "return_score", cards: score, min: 1, max: 1 });
      if (picked === undefined) return;
      const value = c.value(picked);
      if (!c.returnCard(c.me, picked, "score")) return;
      c.markDemandReturned();
      const matching = c
        .topCards(c.me)
        .filter((t) => c.value(t.card) === value)
        .map((t) => t.card);
      if (matching.length === 0) return;
      const [top] =
        matching.length === 1 ? matching : c.chooseCards({ prompt: "return_top", cards: matching, min: 1, max: 1 });
      if (top !== undefined && c.returnCard(c.me, top, "board_top")) c.junkDeck(4);
    },
  ],

  // Perspective: optionally return a hand card; if it went back, score one
  // hand card per colour showing a bulb (all of them, with no decision, when
  // the hand has no more than that).
  B039: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (pick === undefined || !c.returnCard(c.me, pick)) return;
      const bulbColors = c.countColorsWithIcon(c.me, "bulb");
      const rest = c.hand(c.me);
      if (bulbColors === 0 || rest.length === 0) return;
      const count = Math.min(bulbColors, rest.length);
      const scored =
        rest.length <= count ? rest : c.chooseCards({ prompt: "score", cards: rest, min: count, max: count });
      for (const card of scored) c.score(c.me, card);
    },
  ],

  B040: [
    // Invention: optionally splay a left-splayed colour right; if one was
    // splayed, draw and score a 4.
    (c) => {
      if (maybeSplay(c, "any", "right", { requiredCurrentSplay: "left" }) !== null) c.drawAndScore(c.me, 4);
    },
    // Invention: with all five colours splayed, claim the wonder special achievement.
    (c) => {
      if (splayedColors(c) >= 5) c.claimSpecial(c.me, "wonder");
    },
  ],

  // Navigation, demand: the demanded seat gives a value-2 or value-3 score card
  // (chooses which when several) to the activator's score pile.
  B041: [
    (c) => {
      const eligible = c.scorePile(c.me).filter((id) => c.value(id) === 2 || c.value(id) === 3);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_2_or_3", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
  ],

  // Experimentation: draw and meld a 5.
  B042: [
    (c) => {
      c.drawAndMeld(c.me, 5);
    },
  ],

  B043: [
    // Printing Press: optionally return a score card; if it went back, draw a
    // card two above the top purple card's value (a 2 with no purple pile).
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return_score", cards: score, min: 0, max: 1 });
      if (pick === undefined || !c.returnCard(c.me, pick, "score")) return;
      const purple = c.topCard(c.me, "purple");
      c.draw(c.me, (purple === null ? 0 : c.value(purple)) + 2);
    },
    // Printing Press: optionally splay blue right.
    (c) => {
      maybeSplay(c, ["blue"], "right");
    },
  ],

  B044: [
    // Enterprise, demand: the demanded seat gives a non-purple top card showing
    // a crown (chooses which when several) to the activator's board; if it
    // moved, the demanded seat draws and melds a 4.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "purple" && c.hasIcon(t.card, "crown"))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_crown", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.drawAndMeld(c.me, 4);
      }
    },
    // Enterprise: optionally splay green right.
    (c) => {
      maybeSplay(c, ["green"], "right");
    },
  ],

  B045: [
    // Reformation: optionally splay yellow or purple right.
    (c) => {
      maybeSplay(c, ["yellow", "purple"], "right");
    },
    // Reformation: optionally tuck up to one hand card per splayed colour, in
    // the order chosen.
    (c) => {
      const splayed = splayedColors(c);
      const hand = c.hand(c.me);
      if (splayed === 0 || hand.length === 0) return;
      const picked = c.chooseCards({
        prompt: "tuck",
        cards: hand,
        min: 0,
        max: Math.min(splayed, hand.length),
        ordered: true,
      });
      for (const card of picked) c.tuck(c.me, card);
    },
  ],
};
