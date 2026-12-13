import type { CardId } from "@innovation/engine";
import type { CardCtx, CardEffect } from "../cardctx.ts";
import {
  distinctValues,
  drawMany,
  junkAchievementInAges,
  maybeSplay,
  selectTopNByValue,
  valueOptions,
} from "./helpers.ts";

/**
 * Age 8 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age7-9.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */

/**
 * Skyscrapers' demand once a card is picked: move it to the activator's board;
 * if it moved, score the demanded seat's new top card of that colour (shown to
 * everyone), return the rest of that pile top first, and give the demanded
 * seat's yellow top card to the activator's hand if it is this card.
 */
function skyscrapersTransfer(c: CardCtx, picked: CardId): void {
  const color = c.colorOf(picked);
  if (!c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) return;
  c.markDemandTransferred();
  const nextTop = c.topCard(c.me, color);
  if (nextTop !== null) c.score(c.me, nextTop, "board_top", c.me, true);
  for (let top = c.topCard(c.me, color); top !== null; top = c.topCard(c.me, color)) {
    if (!c.returnCard(c.me, top, "board_top")) break;
  }
  for (const holder of c.activePlayers()) {
    if (c.topCard(holder, "yellow") === c.card) {
      c.transfer({ from: holder, to: c.activator, card: c.card, source: "board_top", dest: "hand" });
      break;
    }
  }
}

/**
 * Corporations' demand once a card is picked: move it to the activator's score
 * pile; if it moved, draw and meld an 8.
 */
function corporationsTransfer(c: CardCtx, picked: CardId): void {
  if (!c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "score" })) return;
  c.markDemandTransferred();
  c.drawAndMeld(c.me, 8);
}

export const age8: Record<string, CardEffect[]> = {
  B076: [
    // Flight: with red splayed up, optionally splay any colour up.
    (c) => {
      if (c.pile(c.me, "red").splay !== "up") return;
      maybeSplay(c, "any", "up");
    },
    // Flight: optionally splay red up.
    (c) => {
      maybeSplay(c, ["red"], "up");
    },
  ],

  // Mobility, demand: among its top cards that are not red and show no factory,
  // the demanded seat transfers the two of highest value to the activator's
  // score pile (choosing among a tie at the boundary); if any moved, it draws
  // an 8.
  B077: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter(({ color, card }) => color !== "red" && !c.hasIcon(card, "factory"))
        .map(({ card }) => card);
      if (eligible.length === 0) return;
      const split = selectTopNByValue(c, eligible, 2, "highest");
      const extra =
        split.needFromTied === 0
          ? []
          : c.chooseCards({ prompt: "pick_tied", cards: split.tied, min: split.needFromTied, max: split.needFromTied });
      let transferred = 0;
      for (const card of [...split.guaranteed, ...extra]) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "board_top", dest: "score" })) {
          c.markDemandTransferred();
          transferred++;
        }
      }
      if (transferred > 0) c.draw(c.me, 8);
    },
  ],

  // Antibiotics: optionally return up to three hand cards; draw two 8s per
  // distinct value returned.
  B078: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: Math.min(3, hand.length) });
      const returned: CardId[] = [];
      for (const card of picked) if (c.returnCard(c.me, card)) returned.push(card);
      drawMany(c, c.me, 8, distinctValues(c, returned).length * 2);
    },
  ],

  // Skyscrapers, demand: the demanded seat picks a non-yellow top card with a
  // clock (no decision with one candidate) for `skyscrapersTransfer`.
  B079: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter(({ color, card }) => color !== "yellow" && c.hasIcon(card, "clock"))
        .map(({ card }) => card);
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_clock", cards: eligible, min: 1, max: 1 });
      if (picked !== undefined) skyscrapersTransfer(c, picked);
    },
  ],

  B080: [
    // Corporations, demand: the demanded seat picks a non-green top card with
    // a factory (no decision with one candidate) for `corporationsTransfer`.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter(({ color, card }) => color !== "green" && c.hasIcon(card, "factory"))
        .map(({ card }) => card);
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "transfer_factory", cards: eligible, min: 1, max: 1 });
      if (picked !== undefined) corporationsTransfer(c, picked);
    },
    // Corporations: draw and meld an 8.
    (c) => {
      c.drawAndMeld(c.me, 8);
    },
  ],

  B081: [
    // Mass Media: optionally return a hand card; if one returned, name a value
    // and every seat still in the game returns its score cards of that value.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (picked === undefined || !c.returnCard(c.me, picked)) return;
      const [value] = c.chooseOptions({ prompt: "value", options: valueOptions(0, c.maxAge()), min: 1, max: 1 });
      if (value === undefined) return;
      for (const seat of c.activePlayers()) {
        for (const card of c.scorePile(seat).filter((id) => c.value(id) === Number(value))) {
          c.returnCard(seat, card, "score");
        }
      }
    },
    // Mass Media: optionally splay purple up.
    (c) => {
      maybeSplay(c, ["purple"], "up");
    },
  ],

  // Quantum Theory: optionally return up to two hand cards; if two returned,
  // draw a 10, then draw and score a 10.
  B082: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: Math.min(2, hand.length) });
      let returned = 0;
      for (const card of picked) if (c.returnCard(c.me, card)) returned++;
      if (returned === 2) {
        c.draw(c.me, 10);
        c.drawAndScore(c.me, 10);
      }
    },
  ],

  // Rocketry: once per colour showing a clock, pick a card in an opponent's
  // score pile by seat and position (options `seat:index`) and return it.
  // Stops early when no opponent has a score card.
  B083: [
    (c) => {
      for (let remaining = c.countColorsWithIcon(c.me, "clock"); remaining > 0; remaining--) {
        const options: Array<{ id: string }> = [];
        for (const seat of c.opponents(c.me)) {
          c.scorePile(seat).forEach((_, index) => options.push({ id: `${seat}:${index}` }));
        }
        if (options.length === 0) return;
        const [picked] = c.chooseOptions({ prompt: "return_opp_score", options, min: 1, max: 1 });
        if (picked === undefined) continue;
        const sep = picked.lastIndexOf(":");
        const seat = picked.slice(0, sep);
        const card = c.scorePile(seat)[Number(picked.slice(sep + 1))];
        if (card !== undefined) c.returnCard(seat, card, "score");
      }
    },
  ],

  B084: [
    // Empiricism: name two colours, then draw and reveal a 9. If its colour is
    // one of them, meld it and splay that colour up; otherwise unsplay that
    // colour.
    (c) => {
      const chosen = c.chooseOptions({
        prompt: "two_colors",
        options: c.colors().map((id) => ({ id })),
        min: 2,
        max: 2,
      });
      const drawn = c.drawAndReveal(c.me, 9);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      if (chosen.includes(color)) {
        c.meld(c.me, drawn);
        c.splay(c.me, color, "up");
      } else {
        c.splay(c.me, color, "none");
      }
    },
    // Empiricism: a seat showing at least twenty bulbs wins.
    (c) => {
      if (c.iconCount(c.me, "bulb") >= 20) c.win(c.me);
    },
  ],

  B085: [
    // Socialism: optionally tuck a top card; if it was tucked, tuck the whole
    // hand (in a chosen order when there are two or more cards).
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "tuck_top", cards: tops, min: 0, max: 1 });
      if (picked === undefined || !c.tuck(c.me, picked, "board_top", c.me)) return;
      const hand = c.hand(c.me);
      if (hand.length <= 1) {
        if (hand[0] !== undefined) c.tuck(c.me, hand[0]);
        return;
      }
      const order = c.chooseCards({
        prompt: "tuck_hand_order",
        cards: hand,
        min: hand.length,
        max: hand.length,
        ordered: true,
      });
      for (const card of order) c.tuck(c.me, card);
    },
    // Socialism: optionally junk an available 8, 9 or 10 achievement.
    (c) => {
      junkAchievementInAges(c, [8, 9, 10], true);
    },
  ],
};
