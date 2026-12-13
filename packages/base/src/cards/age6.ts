import type { CardEffect } from "../cardctx.ts";
import { confirm, drawAndTuckMany, extremeCards, junkAchievementInAges, maybeSplay, uniqueLeader, valueOptions } from "./helpers.ts";

/**
 * Age 6 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age4-6.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age6: Record<string, CardEffect[]> = {
  B056: [
    // Industrialization: draw and tuck three 6s; then, if the executing seat
    // alone has the most visible clocks among seats still in the game, it
    // returns its top red card.
    (c) => {
      drawAndTuckMany(c, c.me, 6, 3);
      const leader = uniqueLeader(
        c.activePlayers().map((id) => ({ id, value: c.iconCount(id, "clock") })),
        "max",
      );
      if (leader !== c.me) return;
      const red = c.topCard(c.me, "red");
      if (red !== null) c.returnCard(c.me, red, "board_top");
    },
    // Industrialization: optionally splay red or purple right.
    (c) => {
      maybeSplay(c, ["red", "purple"], "right");
    },
  ],

  // Machine Tools: draw and score a card of the highest value in the score
  // pile; nothing with an empty score pile.
  B057: [
    (c) => {
      const [high] = extremeCards(c, c.scorePile(c.me), "highest");
      if (high === undefined) return;
      c.drawAndScore(c.me, c.value(high));
    },
  ],

  B058: [
    // Canning: yes/no; on yes, draw and tuck a 6, then score (revealed) each
    // top card without a factory, the top cards read once after the tuck.
    (c) => {
      if (!confirm(c, "confirm")) return;
      c.drawAndTuck(c.me, 6);
      for (const { card } of c.topCards(c.me)) {
        if (!c.hasIcon(card, "factory")) c.score(c.me, card, "board_top", c.me, true);
      }
    },
    // Canning: optionally splay yellow right.
    (c) => {
      maybeSplay(c, ["yellow"], "right");
    },
  ],

  B059: [
    // Vaccination, demand: the demanded seat picks a score card (no decision
    // with one) and returns every score card of that value; if any returned,
    // it draws and melds a 6.
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [picked] = score.length === 1 ? score : c.chooseCards({ prompt: "pick_score", cards: score, min: 1, max: 1 });
      if (picked === undefined) return;
      const value = c.value(picked);
      let returned = 0;
      for (const card of c.scorePile(c.me).filter((id) => c.value(id) === value)) {
        if (c.returnCard(c.me, card, "score")) returned++;
      }
      if (returned > 0) {
        c.markDemandReturned();
        c.drawAndMeld(c.me, 6);
      }
    },
    // Vaccination: if the demand returned any card, draw and meld a 7.
    (c) => {
      if (c.demandReturned()) c.drawAndMeld(c.me, 7);
    },
  ],

  // Classification: reveal a hand card (no decision with one); take every
  // hand card of its colour from each opponent in turn order; then meld every
  // hand card of that colour, in a chosen order when there are several.
  B060: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = hand.length === 1 ? hand : c.chooseCards({ prompt: "reveal", cards: hand, min: 1, max: 1 });
      if (picked === undefined) return;
      const color = c.colorOf(picked);
      c.reveal(c.me, picked);
      for (const opponent of c.opponents(c.me)) {
        for (const card of c.hand(opponent).filter((id) => c.colorOf(id) === color)) {
          c.transfer({ from: opponent, to: c.me, card, source: "hand", dest: "hand" });
        }
      }
      const toMeld = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      const order =
        toMeld.length <= 1
          ? toMeld
          : c.chooseCards({ prompt: "meld_order", cards: toMeld, min: toMeld.length, max: toMeld.length, ordered: true });
      for (const card of order) c.meld(c.me, card);
    },
  ],

  B061: [
    // Metric System: only with green splayed right, optionally splay any
    // colour right.
    (c) => {
      if (c.pile(c.me, "green").splay !== "right") return;
      maybeSplay(c, "any", "right");
    },
    // Metric System: optionally splay green right.
    (c) => {
      maybeSplay(c, ["green"], "right");
    },
  ],

  B062: [
    // Atomic Theory: optionally splay blue right.
    (c) => {
      maybeSplay(c, ["blue"], "right");
    },
    // Atomic Theory: draw and meld a 7.
    (c) => {
      c.drawAndMeld(c.me, 7);
    },
  ],

  B063: [
    // Encyclopedia: name a value from 0 to the highest age; if the score pile
    // holds cards of that value, yes/no, then meld them all from the score
    // pile, in a chosen order when there are several.
    (c) => {
      const [picked] = c.chooseOptions({ prompt: "value", options: valueOptions(0, c.maxAge()), min: 1, max: 1 });
      if (picked === undefined) return;
      const value = Number(picked);
      const matching = c.scorePile(c.me).filter((id) => c.value(id) === value);
      if (matching.length === 0) return;
      if (!confirm(c, "confirm_meld")) return;
      const order =
        matching.length <= 1
          ? matching
          : c.chooseCards({
              prompt: "meld_order",
              cards: matching,
              min: matching.length,
              max: matching.length,
              ordered: true,
            });
      for (const card of order) c.meld(c.me, card, "score", c.me);
    },
    // Encyclopedia: optionally junk an available 5, 6 or 7 achievement.
    (c) => {
      junkAchievementInAges(c, [5, 6, 7], true);
    },
  ],

  // Democracy: optionally return any number of hand cards. A seat that returned
  // more than every opponent has so far in this dogma draws and scores an 8.
  // The per-seat counts live in the dogma scope.
  B064: [
    (c) => {
      const hand = c.hand(c.me);
      let returned = 0;
      if (hand.length > 0) {
        const picked = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: hand.length });
        for (const card of picked) if (c.returnCard(c.me, card)) returned++;
      }
      const counts = c.scopeData<Record<string, number>>("returned") ?? {};
      const best = Math.max(0, ...c.opponents(c.me).map((seat) => counts[seat] ?? 0));
      c.setScopeData("returned", { ...counts, [c.me]: returned });
      if (returned > best) c.drawAndScore(c.me, 8);
    },
  ],

  B065: [
    // Emancipation, demand: the demanded seat gives a hand card (no decision
    // with one) to the activator's score pile; if it does, it draws a 6.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [card] = hand.length === 1 ? hand : c.chooseCards({ prompt: "transfer", cards: hand, min: 1, max: 1 });
      if (card === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "score" })) {
        c.markDemandTransferred();
        c.draw(c.me, 6);
      }
    },
    // Emancipation: optionally splay red or purple right.
    (c) => {
      maybeSplay(c, ["red", "purple"], "right");
    },
  ],
};
