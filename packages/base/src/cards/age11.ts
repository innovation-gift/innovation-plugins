import type { CardEffect } from "../cardctx.ts";
import { drawMany, extremeCards, valueOptions } from "./helpers.ts";

/**
 * Age 11 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age10-11.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age11: Record<string, CardEffect[]> = {
  B106: [
    // Astrogeology: draw and reveal an 11 (it stays in hand) and splay the pile
    // of its colour aslant; if that splayed, every card of that pile but the
    // top four goes to the hand, bottom first.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 11);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      if (!c.splay(c.me, color, "aslant")) return;
      const cards = c.pile(c.me, color).cards;
      for (const card of cards.slice(0, Math.max(0, cards.length - 4))) {
        c.transfer({ from: c.me, to: c.me, card, source: "board_any", dest: "hand" });
      }
    },
    // Astrogeology: a seat holding at least eight cards wins.
    (c) => {
      if (c.hand(c.me).length >= 8) c.win(c.me);
    },
  ],

  // Fusion: score a top card of value 11 (a decision only when there are
  // several). After each score, choose a value one or two lower (zero and up,
  // always a decision) and go again with that value; stops when nothing scores.
  B107: [
    (c) => {
      let target = 11;
      for (;;) {
        const matching = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => c.value(id) === target);
        if (matching.length === 0) return;
        const [card] =
          matching.length === 1 ? matching : c.chooseCards({ prompt: "score_top", cards: matching, min: 1, max: 1 });
        if (card === undefined || !c.score(c.me, card, "board_top", c.me, true)) return;
        const next = [target - 1, target - 2].filter((v) => v >= 0);
        if (next.length === 0) return;
        const [picked] = c.chooseOptions({
          prompt: "next_value",
          options: next.map((v) => ({ id: String(v) })),
          min: 1,
          max: 1,
        });
        if (picked === undefined) return;
        target = Number(picked);
      }
    },
  ],

  B108: [
    // Near-Field Comm, demand: with a non-empty score pile, the activator names
    // a value from 0 to the highest age; the demanded seat gives every score
    // card of that value to the activator's score pile.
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
        if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "score" })) {
          c.markDemandTransferred();
        }
      }
    },
    // Near-Field Comm: reveal a highest score card (a decision only on a tie)
    // and self-execute it.
    (c) => {
      const highest = extremeCards(c, c.scorePile(c.me), "highest");
      if (highest.length === 0) return;
      const [card] =
        highest.length === 1 ? highest : c.chooseCards({ prompt: "highest_score", cards: highest, min: 1, max: 1 });
      if (card === undefined) return;
      c.reveal(c.me, card);
      c.selfExecute(c.me, card);
    },
  ],

  // Reclamation: return the bottom three cards of the red pile (fewer if it
  // has fewer), then draw and meld half their summed value, rounded up. When
  // three were returned, go again with the pile of the melded card's colour (at
  // most 32 rounds).
  B109: [
    (c) => {
      let color = "red";
      for (let round = 0; round < 32; round++) {
        let returned = 0;
        let sum = 0;
        for (const card of c.pile(c.me, color).cards.slice(0, 3)) {
          const value = c.value(card);
          if (c.returnCard(c.me, card, "board_bottom")) {
            returned++;
            sum += value;
          }
        }
        const melded = c.drawAndMeld(c.me, Math.ceil(sum / 2));
        if (returned !== 3 || melded === null) return;
        color = c.colorOf(melded);
      }
    },
  ],

  // Hypersonics, demand: the demanded seat returns two top cards of equal
  // value (a decision for each when there is a choice). If both returned, it
  // also returns every hand card, then every score card, of that value or less.
  B110: [
    (c) => {
      const finish = (first: string, second: string): void => {
        const value = c.value(first);
        const r1 = c.returnCard(c.me, first, "board_top");
        const r2 = c.returnCard(c.me, second, "board_top");
        if (!r1 || !r2) return;
        c.markDemandReturned();
        for (const card of c.hand(c.me)) if (c.value(card) <= value) c.returnCard(c.me, card);
        for (const card of c.scorePile(c.me)) if (c.value(card) <= value) c.returnCard(c.me, card, "score");
      };
      // Top cards grouped by value, groups in order of first appearance.
      const byValue = new Map<number, string[]>();
      for (const { card } of c.topCards(c.me)) {
        const value = c.value(card);
        byValue.set(value, [...(byValue.get(value) ?? []), card]);
      }
      const eligible = [...byValue.values()].filter((group) => group.length >= 2).flat();
      if (eligible.length < 2) return;
      if (eligible.length === 2) {
        finish(eligible[0]!, eligible[1]!);
        return;
      }
      const [first] = c.chooseCards({ prompt: "pick_first", cards: eligible, min: 1, max: 1 });
      if (first === undefined) return;
      const value = c.value(first);
      const partners = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => id !== first && c.value(id) === value);
      if (partners.length === 0) return;
      const [second] =
        partners.length === 1 ? partners : c.chooseCards({ prompt: "pick_second", cards: partners, min: 1, max: 1 });
      if (second !== undefined) finish(first, second);
    },
  ],

  // Space Traffic: draw and tuck an 11. Tucked directly under another 11, this
  // seat is eliminated. Otherwise score every card of that colour but the top
  // five (bottom first), splay it aslant, and go again while an opponent has a
  // strictly higher score (at most 32 rounds).
  B111: [
    (c) => {
      for (let round = 0; round < 32 && !c.isEliminated(c.me); round++) {
        const tucked = c.drawAndTuck(c.me, 11);
        if (tucked === null) return;
        const color = c.colorOf(tucked);
        const cards = c.pile(c.me, color).cards;
        if (cards[0] === tucked && cards.length >= 2 && c.value(cards[1]!) === 11) {
          c.eliminate(c.me);
          return;
        }
        for (const card of cards.slice(0, Math.max(0, cards.length - 5))) {
          c.score(c.me, card, "board_any", c.me, true);
        }
        c.splay(c.me, color, "aslant");
        const mine = c.scoreTotal(c.me);
        if (!c.opponents(c.me).some((seat) => c.scoreTotal(seat) > mine)) return;
      }
    },
  ],

  B112: [
    // Climatology, demand: the activator names a core icon other than leaf; the
    // demanded seat returns two top cards showing it (chooses when more than
    // two, returns what it has when fewer).
    (c) => {
      const icons = c.coreIcons().filter((icon) => icon !== "leaf");
      const [icon] = c.chooseOptions({
        seat: c.activator,
        prompt: "icon",
        options: icons.map((id) => ({ id })),
        min: 1,
        max: 1,
      });
      if (icon === undefined) return;
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, icon));
      const chosen =
        eligible.length <= 2 ? eligible : c.chooseCards({ prompt: "return_two", cards: eligible, min: 2, max: 2 });
      for (const card of chosen) if (c.returnCard(c.me, card, "board_top")) c.markDemandReturned();
    },
    // Climatology: return a top card (a decision only when there are several),
    // then every score card of equal or higher value.
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const [card] = tops.length === 1 ? tops : c.chooseCards({ prompt: "return_top", cards: tops, min: 1, max: 1 });
      if (card === undefined) return;
      const threshold = c.value(card);
      if (!c.returnCard(c.me, card, "board_top")) return;
      for (const id of c.scorePile(c.me).filter((x) => c.value(x) >= threshold)) c.returnCard(c.me, id, "score");
    },
  ],

  // Solar Sailing: draw and meld an 11. Unless the pile of its colour is
  // already splayed aslant, return every card of that pile but the top four
  // (bottom first) and splay it aslant. A pile of six or more cards wins.
  B113: [
    (c) => {
      const drawn = c.drawAndMeld(c.me, 11);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const { cards, splay } = c.pile(c.me, color);
      if (splay !== "aslant") {
        for (const card of cards.slice(0, Math.max(0, cards.length - 4))) c.returnCard(c.me, card, "board_any");
        c.splay(c.me, color, "aslant");
      }
      if (c.pile(c.me, color).cards.length >= 6) c.win(c.me);
    },
  ],

  // Escapism: reveal and junk a hand card (a decision only when there are
  // several), return every hand card of its value, draw three of that value,
  // then self-execute the junked card.
  B114: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [card] = hand.length === 1 ? hand : c.chooseCards({ prompt: "junk", cards: hand, min: 1, max: 1 });
      if (card === undefined) return;
      const value = c.value(card);
      c.reveal(c.me, card);
      if (!c.junk(c.me, card, "hand")) return;
      for (const id of c.hand(c.me).filter((x) => c.value(x) === value)) c.returnCard(c.me, id);
      drawMany(c, c.me, value, 3);
      c.selfExecute(c.me, card);
    },
  ],

  // Whataboutism, demand: the demanded seat gives each of its top cards that
  // has a demand effect to the activator's board; if any moved, the two seats
  // swap their whole score piles.
  B115: [
    (c) => {
      let moved = 0;
      for (const { color, card } of c.topCards(c.me)) {
        if (!c.hasDemand(card)) continue;
        if (c.transferTopCard(c.me, c.activator, color, "board_top") !== null) {
          c.markDemandTransferred();
          moved++;
        }
      }
      if (moved === 0) return;
      c.exchange(
        { seat: c.me, zone: "score", cards: c.scorePile(c.me) },
        { seat: c.activator, zone: "score", cards: c.scorePile(c.activator) },
      );
    },
  ],
};
