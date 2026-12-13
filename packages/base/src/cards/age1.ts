import type { CardEffect } from "../cardctx.js";
import { confirm, drawAndScoreMany, drawMany, extremeCards, junkAchievementInAges } from "./helpers.js";

/**
 * Age 1 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age1-3.ts`. Comments describe behaviour, not printed text.
 */
export const age1: Record<string, CardEffect[]> = {
  B001: [
    // Archery, demand: the demanded seat draws a 1, then gives a highest hand
    // card (chooses on a tie) to the activator's hand.
    (c) => {
      c.draw(c.me, 1);
      const highest = extremeCards(c, c.hand(c.me), "highest");
      if (highest.length === 0) return;
      const [card] =
        highest.length === 1 ? highest : c.chooseCards({ prompt: "transfer_highest", cards: highest, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "hand" })) c.markDemandTransferred();
    },
    // Archery: junk an available 1 or 2 achievement (a decision only when both are available).
    (c) => {
      junkAchievementInAges(c, [1, 2], false);
    },
  ],

  // Metalworking: draw and reveal a 1; while the drawn card has a castle, score
  // it (shown to everyone) and draw again.
  B002: [
    (c) => {
      for (let guard = 0; guard < 128; guard++) {
        const drawn = c.drawAndReveal(c.me, 1);
        if (drawn === null || !c.hasIcon(drawn, "castle")) return;
        c.score(c.me, drawn, "hand", c.me, true);
      }
    },
  ],

  B003: [
    // Oars, demand: the demanded seat gives a hand card with a crown (chooses
    // when several) to the activator's score pile, draws a 1, and repeats until
    // it has no crown card or a transfer fails.
    (c) => {
      for (;;) {
        const crowns = c.hand(c.me).filter((id) => c.hasIcon(id, "crown"));
        if (crowns.length === 0) return;
        const [card] =
          crowns.length === 1 ? crowns : c.chooseCards({ prompt: "transfer_crown", cards: crowns, min: 1, max: 1 });
        if (card === undefined) return;
        if (!c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "score" })) return;
        c.markDemandTransferred();
        c.draw(c.me, 1);
      }
    },
    // Oars: if the demand transferred nothing, draw a 1.
    (c) => {
      if (!c.demandTransferred()) c.draw(c.me, 1);
    },
  ],

  // Agriculture: optionally return a hand card, then draw and score one higher.
  B004: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (pick === undefined) return;
      const value = c.value(pick);
      if (c.returnCard(c.me, pick)) c.drawAndScore(c.me, value + 1);
    },
  ],

  // Domestication: meld a lowest hand card (choose on a tie), then draw a 1.
  B005: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length > 0) {
        const low = Math.min(...hand.map((id) => c.value(id)));
        const lowest = hand.filter((id) => c.value(id) === low);
        const [pick] =
          lowest.length === 1 ? lowest : c.chooseCards({ prompt: "meld_lowest", cards: lowest, min: 1, max: 1 });
        if (pick !== undefined) c.meld(c.me, pick);
      }
      c.draw(c.me, 1);
    },
  ],

  B006: [
    // Masonry: optionally meld any number of hand cards with a castle, in the order chosen.
    (c) => {
      const eligible = c.hand(c.me).filter((id) => c.hasIcon(id, "castle"));
      if (eligible.length === 0) return;
      const picked = c.chooseCards({
        prompt: "meld_castles",
        cards: eligible,
        min: 0,
        max: eligible.length,
        ordered: true,
      });
      for (const card of picked) c.meld(c.me, card);
    },
    // Masonry: a red pile of exactly three cards claims the monument special achievement.
    (c) => {
      if (c.pile(c.me, "red").cards.length === 3) c.claimSpecial(c.me, "monument");
    },
  ],

  B007: [
    // Clothing: meld a hand card of a colour absent from the board (chooses when several).
    (c) => {
      const boardColors = new Set(c.topCards(c.me).map((t) => t.color));
      const eligible = c.hand(c.me).filter((id) => !boardColors.has(c.colorOf(id)));
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "meld_new_color", cards: eligible, min: 1, max: 1 });
      if (card !== undefined) c.meld(c.me, card);
    },
    // Clothing: draw and score a 1 per board colour no opponent has on its board.
    (c) => {
      const opponentColors = new Set<string>();
      for (const seat of c.opponents(c.me)) for (const t of c.topCards(seat)) opponentColors.add(t.color);
      const unique = c.topCards(c.me).filter((t) => !opponentColors.has(t.color)).length;
      drawAndScoreMany(c, c.me, 1, unique);
    },
  ],

  // Sailing: draw and meld a 1.
  B008: [
    (c) => {
      c.drawAndMeld(c.me, 1);
    },
  ],

  // The Wheel: draw two 1s.
  B009: [
    (c) => {
      c.draw(c.me, 1);
      c.draw(c.me, 1);
    },
  ],

  B010: [
    // Pottery: optionally return up to three hand cards; if any were returned,
    // draw and score a card of that count.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: Math.min(3, hand.length) });
      let returned = 0;
      for (const card of picked) if (c.returnCard(c.me, card)) returned++;
      if (returned > 0) c.drawAndScore(c.me, returned);
    },
    // Pottery: draw a 1.
    (c) => {
      c.draw(c.me, 1);
    },
  ],

  B011: [
    // Tools: with three or more hand cards, optionally (yes/no) return three
    // (chosen when more than three); if all three went back, draw and meld a 3.
    (c) => {
      if (c.hand(c.me).length < 3) return;
      if (!confirm(c, "confirm_return_three")) return;
      const hand = c.hand(c.me);
      const picked =
        hand.length === 3 ? hand : c.chooseCards({ prompt: "pick_three", cards: hand, min: 3, max: 3 });
      let returned = 0;
      for (const card of picked) if (c.returnCard(c.me, card)) returned++;
      if (returned === 3) c.drawAndMeld(c.me, 3);
    },
    // Tools: optionally return a value-3 hand card; if returned, draw three 1s.
    (c) => {
      const threes = c.hand(c.me).filter((id) => c.value(id) === 3);
      if (threes.length === 0) return;
      const [pick] = c.chooseCards({ prompt: "return_three", cards: threes, min: 0, max: 1 });
      if (pick !== undefined && c.returnCard(c.me, pick)) drawMany(c, c.me, 1, 3);
    },
  ],

  // Writing: draw a 2.
  B012: [
    (c) => {
      c.draw(c.me, 2);
    },
  ],

  // City States, demand: with four or more visible castles, the demanded seat
  // moves a top card with a castle (chooses when several) to the top of the
  // activator's board; if it does, it draws a 1.
  B013: [
    (c) => {
      if (c.iconCount(c.me, "castle") < 4) return;
      const eligible = c
        .topCards(c.me)
        .filter((t) => c.hasIcon(t.card, "castle"))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const [card] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_castle_top", cards: eligible, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.draw(c.me, 1);
      }
    },
  ],

  // Code of Laws: optionally tuck a hand card matching a board colour,
  // then optionally splay that colour left. Two decisions in one chain.
  B014: [
    (c) => {
      const boardColors = new Set(c.topCards(c.me).map((t) => t.color));
      const eligible = c.hand(c.me).filter((id) => boardColors.has(c.colorOf(id)));
      if (eligible.length === 0) return;
      const [tucked] = c.chooseCards({ prompt: "tuck", cards: eligible, min: 0, max: 1 });
      if (tucked === undefined) return;
      const color = c.colorOf(tucked);
      if (!c.tuck(c.me, tucked)) return;
      if (!c.canSplay(c.me, color, "left")) return;
      const [splay] = c.chooseOptions({ prompt: "splay_left", options: [{ id: color }], min: 0, max: 1 });
      if (splay !== undefined) c.splay(c.me, splay, "left");
    },
  ],

  // Mysticism: draw and reveal a 1; if its colour already has a pile on the
  // board, meld it and draw a 1.
  B015: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 1);
      if (drawn === null || c.pile(c.me, c.colorOf(drawn)).cards.length === 0) return;
      c.meld(c.me, drawn);
      c.draw(c.me, 1);
    },
  ],
};
