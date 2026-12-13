import type { CardEffect } from "../cardctx.ts";
import { drawAndTuckMany, extremeCards, maybeSplay, valueOptions } from "./helpers.ts";

/**
 * Age 5 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age4-6.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age5: Record<string, CardEffect[]> = {
  B046: [
    // Coal: draw and tuck a 5.
    (c) => {
      c.drawAndTuck(c.me, 5);
    },
    // Coal: optionally splay red right.
    (c) => {
      maybeSplay(c, ["red"], "right");
    },
    // Coal: optionally pick a non-empty colour and score its top two cards,
    // one after the other.
    (c) => {
      const nonEmpty = c.colors().filter((color) => c.pile(c.me, color).cards.length > 0);
      if (nonEmpty.length === 0) return;
      const [color] = c.chooseOptions({
        prompt: "score_top_two",
        options: nonEmpty.map((id) => ({ id })),
        min: 0,
        max: 1,
      });
      if (color === undefined) return;
      for (let i = 0; i < 2; i++) {
        const top = c.topCard(c.me, color);
        if (top === null) break;
        c.score(c.me, top, "board_top", c.me, true);
      }
    },
  ],

  B047: [
    // The Pirate Code, demand: the demanded seat gives two score cards of value
    // 4 or less to the activator's score pile (all of them, with no decision,
    // when it has no more than two).
    (c) => {
      const eligible = c.scorePile(c.me).filter((id) => c.value(id) <= 4);
      if (eligible.length === 0) return;
      const given =
        eligible.length <= 2 ? eligible : c.chooseCards({ prompt: "transfer_two", cards: eligible, min: 2, max: 2 });
      for (const card of given) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "score" })) {
          c.markDemandTransferred();
        }
      }
    },
    // The Pirate Code: if the demand transferred any card, score the lowest top
    // card showing a crown (chooses among ties).
    (c) => {
      if (!c.demandTransferred()) return;
      const crowns = c
        .topCards(c.me)
        .filter((t) => c.hasIcon(t.card, "crown"))
        .map((t) => t.card);
      const lowest = extremeCards(c, crowns, "lowest");
      if (lowest.length === 0) return;
      const [card] =
        lowest.length === 1
          ? lowest
          : c.chooseCards({ prompt: "score_lowest_crown", cards: lowest, min: 1, max: 1 });
      if (card !== undefined) c.score(c.me, card, "board_top", c.me, true);
    },
  ],

  B048: [
    // Statistics, demand: the activator names a value from 0 to the highest
    // age; the demanded seat moves every score card of that value to its hand.
    (c) => {
      if (c.scorePile(c.me).length === 0) return;
      const [picked] = c.chooseOptions({
        seat: c.activator,
        prompt: "value",
        options: valueOptions(0, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (picked === undefined) return;
      const value = Number(picked);
      for (const card of c.scorePile(c.me).filter((id) => c.value(id) === value)) {
        if (c.transfer({ from: c.me, to: c.me, card, source: "score", dest: "hand" })) c.markDemandTransferred();
      }
    },
    // Statistics: optionally splay yellow right.
    (c) => {
      maybeSplay(c, ["yellow"], "right");
    },
  ],

  // Steam Engine: draw and tuck two 4s, then score the bottom yellow card; if
  // that card is this one, junk the whole 6 deck.
  B049: [
    (c) => {
      drawAndTuckMany(c, c.me, 4, 2);
      const bottom = c.pile(c.me, "yellow").cards[0];
      if (bottom === undefined) return;
      c.score(c.me, bottom, "board_bottom", c.me, true);
      if (bottom === c.card) c.junkDeck(6);
    },
  ],

  B050: [
    // Banking, demand: the demanded seat gives a non-green top card showing a
    // factory (chooses which when several) to the activator's board; if it
    // moved, the demanded seat draws and scores a 5.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "green" && c.hasIcon(t.card, "factory"))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_factory", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.drawAndScore(c.me, 5);
      }
    },
    // Banking: optionally splay green right.
    (c) => {
      maybeSplay(c, ["green"], "right");
    },
  ],

  // Measurement: optionally reveal and return a hand card; if it went back,
  // splay that card's colour right (when possible) and draw a card of the
  // value equal to that colour's pile size.
  B051: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (pick === undefined) return;
      const color = c.colorOf(pick);
      c.reveal(c.me, pick);
      if (!c.returnCard(c.me, pick)) return;
      c.splay(c.me, color, "right");
      c.draw(c.me, c.pile(c.me, color).cards.length);
    },
  ],

  B052: [
    // Chemistry: optionally splay blue right.
    (c) => {
      maybeSplay(c, ["blue"], "right");
    },
    // Chemistry: draw and score one above the highest top card, then return a
    // score card (a decision only when there are several).
    (c) => {
      c.drawAndScore(c.me, c.highestTop(c.me) + 1);
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [card] = score.length === 1 ? score : c.chooseCards({ prompt: "return_score", cards: score, min: 1, max: 1 });
      if (card !== undefined) c.returnCard(c.me, card, "score");
    },
  ],

  // Physics: draw and reveal three 6s; if two of them share a colour, return
  // every hand card.
  B053: [
    (c) => {
      const seen = new Set<string>();
      let duplicate = false;
      for (let i = 0; i < 3; i++) {
        const drawn = c.drawAndReveal(c.me, 6);
        if (drawn === null) continue;
        const color = c.colorOf(drawn);
        if (seen.has(color)) duplicate = true;
        seen.add(color);
      }
      if (!duplicate) return;
      for (const card of c.hand(c.me)) c.returnCard(c.me, card);
    },
  ],

  B054: [
    // Astronomy: draw and reveal a 6; meld it and go again while it is green or
    // blue (at most 128 rounds, as legacy).
    (c) => {
      for (let round = 0; round < 128; round++) {
        const drawn = c.drawAndReveal(c.me, 6);
        if (drawn === null) break;
        const color = c.colorOf(drawn);
        if (color !== "green" && color !== "blue") break;
        c.meld(c.me, drawn);
      }
    },
    // Astronomy: when every non-purple top card is worth 6 or more (also when
    // there is none), claim the universe special achievement.
    (c) => {
      const tops = c.topCards(c.me).filter((t) => t.color !== "purple");
      if (tops.every((t) => c.value(t.card) >= 6)) c.claimSpecial(c.me, "universe");
    },
  ],

  // Societies, demand: the demanded seat gives a top card showing a bulb whose
  // value beats the activator's top card of that colour (any value beats an
  // empty pile; chooses which when several) to the activator's board; if it
  // moved, the demanded seat draws a 5.
  B055: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter(({ color, card }) => {
          if (!c.hasIcon(card, "bulb")) return false;
          const theirs = c.topCard(c.activator, color);
          return c.value(card) > (theirs === null ? -1 : c.value(theirs));
        })
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_bulb", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.draw(c.me, 5);
      }
    },
  ],
};
