import type { CardId } from "@innovation/engine";
import type { CardEffect } from "../cardctx.ts";
import { confirm, distinctValues, drawAndScoreMany, drawMany, extremeCards, maybeSplay, selectTopNByValue } from "./helpers.ts";

/**
 * Age 7 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age7-9.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age7: Record<string, CardEffect[]> = {
  B066: [
    // Combustion, demand: the demanded seat gives score cards to the
    // activator's score pile, one per activator colour showing a crown; it
    // chooses which only when it holds more than that many.
    (c) => {
      const count = c.countColorsWithIcon(c.activator, "crown");
      const score = c.scorePile(c.me);
      if (count === 0 || score.length === 0) return;
      const given = score.length <= count ? score : c.chooseCards({ prompt: "transfer_score", cards: score, min: count, max: count });
      for (const card of given) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "score" })) c.markDemandTransferred();
      }
    },
    // Combustion: return the bottom red card.
    (c) => {
      const bottom = c.pile(c.me, "red").cards[0];
      if (bottom !== undefined) c.returnCard(c.me, bottom, "board_bottom");
    },
  ],

  // Explosives, demand: the demanded seat gives its three highest hand cards
  // to the activator's hand, choosing among cards tied at the cut-off; if it
  // gave any and its hand is then empty, it draws a 7.
  B067: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const split = selectTopNByValue(c, hand, 3, "highest");
      const given =
        split.needFromTied === 0
          ? split.guaranteed
          : [
              ...split.guaranteed,
              ...c.chooseCards({
                prompt: "pick_tied",
                cards: split.tied,
                min: split.needFromTied,
                max: split.needFromTied,
              }),
            ];
      let transferred = 0;
      for (const card of given) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
          transferred++;
        }
      }
      if (transferred > 0 && c.hand(c.me).length === 0) c.draw(c.me, 7);
    },
  ],

  B068: [
    // Refrigeration, demand: with two or more hand cards, the demanded seat
    // keeps one it chooses and returns the rest.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length <= 1) return;
      const [keep] = c.chooseCards({ prompt: "keep_one", cards: hand, min: 1, max: 1 });
      for (const card of c.hand(c.me)) {
        if (card !== keep && c.returnCard(c.me, card)) c.markDemandReturned();
      }
    },
    // Refrigeration: optionally score a hand card.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [card] = c.chooseCards({ prompt: "score_hand", cards: hand, min: 0, max: 1 });
      if (card !== undefined) c.score(c.me, card, "hand", c.me, false);
    },
  ],

  B069: [
    // Sanitation, demand: the demanded seat's two highest hand cards (it
    // chooses among ties at the cut-off) are exchanged with the activator's
    // lowest hand card (the activator chooses among ties). Neither hand is
    // checked for being empty: a one-sided exchange still moves cards.
    (c) => {
      const split = selectTopNByValue(c, c.hand(c.me), 2, "highest");
      const mine: CardId[] =
        split.needFromTied === 0
          ? split.guaranteed
          : [
              ...split.guaranteed,
              ...c.chooseCards({
                prompt: "victim_high",
                cards: split.tied,
                min: split.needFromTied,
                max: split.needFromTied,
              }),
            ];
      const lowest = extremeCards(c, c.hand(c.activator), "lowest");
      const theirs =
        lowest.length <= 1
          ? lowest
          : c.chooseCards({ seat: c.activator, prompt: "activator_low", cards: lowest, min: 1, max: 1 });
      if (c.exchange({ seat: c.me, zone: "hand", cards: mine }, { seat: c.activator, zone: "hand", cards: theirs })) {
        c.markDemandTransferred();
      }
    },
    // Sanitation: choose the 7 or the 8 deck and junk all of it.
    (c) => {
      const [picked] = c.chooseOptions({ prompt: "junk_deck", options: [{ id: "7" }, { id: "8" }], min: 1, max: 1 });
      if (picked !== undefined) c.junkDeck(Number(picked));
    },
  ],

  // Bicycle: unless hand and score pile are both empty, yes/no; on yes, swap
  // the whole hand with the whole score pile.
  B070: [
    (c) => {
      if (c.hand(c.me).length === 0 && c.scorePile(c.me).length === 0) return;
      if (!confirm(c, "confirm")) return;
      c.exchange({ seat: c.me, zone: "hand", cards: c.hand(c.me) }, { seat: c.me, zone: "score", cards: c.scorePile(c.me) });
    },
  ],

  // Electricity: return each top card without a factory (top cards read once),
  // then draw an 8 per card returned.
  B071: [
    (c) => {
      let returned = 0;
      for (const { card } of c.topCards(c.me)) {
        if (!c.hasIcon(card, "factory") && c.returnCard(c.me, card, "board_top")) returned++;
      }
      drawMany(c, c.me, 8, returned);
    },
  ],

  // Evolution: optionally pick a mode. Either draw and score an 8, then return
  // a score card (a decision only with several), or draw one above the highest
  // score card (a 1 with an empty score pile).
  B072: [
    (c) => {
      const [mode] = c.chooseOptions({
        prompt: "mode",
        options: [{ id: "score8_return" }, { id: "draw_higher" }],
        min: 0,
        max: 1,
      });
      if (mode === undefined) return;
      if (mode === "draw_higher") {
        const [high] = extremeCards(c, c.scorePile(c.me), "highest");
        c.draw(c.me, (high === undefined ? 0 : c.value(high)) + 1);
        return;
      }
      c.drawAndScore(c.me, 8);
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [card] = score.length === 1 ? score : c.chooseCards({ prompt: "return_score", cards: score, min: 1, max: 1 });
      if (card !== undefined) c.returnCard(c.me, card, "score");
    },
  ],

  B073: [
    // Publications: optionally splay yellow or blue up.
    (c) => {
      maybeSplay(c, ["yellow", "blue"], "up");
    },
    // Publications: the seat may send one available special achievement to the
    // junk, or bring one junked special achievement back into play.
    (c) => {
      const options = [
        ...c.availableSpecials().map((id) => ({ id: `junk:${id}` })),
        ...c.junkedSpecials().map((id) => ({ id: `restore:${id}` })),
      ];
      if (options.length === 0) return;
      const [picked] = c.chooseOptions({ prompt: "special", options, min: 0, max: 1 });
      if (picked?.startsWith("junk:")) c.junkSpecial(picked.slice("junk:".length));
      else if (picked?.startsWith("restore:")) c.restoreSpecial(picked.slice("restore:".length));
    },
  ],

  // Lighting: optionally tuck up to three hand cards in a chosen order, then
  // draw and score a 7 per distinct value among the cards tucked.
  B074: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "tuck", cards: hand, min: 0, max: Math.min(3, hand.length), ordered: true });
      const tucked: CardId[] = [];
      for (const card of picked) if (c.tuck(c.me, card)) tucked.push(card);
      drawAndScoreMany(c, c.me, 7, distinctValues(c, tucked).length);
    },
  ],

  B075: [
    // Railroad: return every hand card (the hand read once).
    (c) => {
      for (const card of c.hand(c.me)) c.returnCard(c.me, card);
    },
    // Railroad: draw three 6s.
    (c) => {
      drawMany(c, c.me, 6, 3);
    },
    // Railroad: optionally splay up one colour currently splayed right.
    (c) => {
      maybeSplay(c, "any", "up", { requiredCurrentSplay: "right" });
    },
  ],
};
