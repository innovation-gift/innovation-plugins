import {
  chooseCardValue,
  chooseColor,
  confirm,
  extremeCards,
  Z,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { boardValue, decksForAge, nonEmptyJunkAges, pickCard, scorePileValue } from "./helpers.ts";

export const age11: Record<string, CardEffect[]> = {
  // A106
  A106: [
    (c) => {
      const topVals = new Set(c.topCards(c.me).map((t) => boardValue(c, t.card)));
      const eligible: number[] = [];
      for (let v = 1; v <= c.maxAge(); v++) {
        if (!topVals.has(v)) eligible.push(v);
      }
      const chosen = chooseCardValue(c, eligible, { prompt: "choose_non_top_val" });
      if (chosen === null) return;
      for (const deck of decksForAge(c, chosen)) {
        for (const id of [...c.pileOf(deck).cards]) {
          c.score(c.me, id, deck);
        }
      }
      const junkRef = Z.junk(chosen);
      for (const id of [...c.pileOf(junkRef).cards]) {
        c.score(c.me, id, junkRef);
      }
    },
  ],

  // A107
  A107: [
    (c) => {
      for (const color of c.colors()) {
        for (const id of [...c.pile(c.me, color).cards]) {
          c.junk(c.me, id, "board_any");
        }
      }
      for (let age = 1; age <= c.maxAge(); age++) {
        c.drawAndMeld(c.me, age);
      }
    },
  ],

  // A108
  A108: [
    (c) => {
      const d1 = c.draw(c.me, 11);
      const d2 = c.draw(c.me, 11);
      const drawn = [d1, d2].filter((id): id is string => id !== null);
      if (drawn.length === 0) return;
      const first = pickCard(c, drawn, { prompt: "meld_first_eleven" });
      if (first !== null) c.meld(c.me, first, "hand");
      const second = drawn.find((id) => id !== first);
      if (second !== undefined && c.hand(c.me).includes(second) && c.meld(c.me, second, "hand")) {
        if (c.isMyTurn()) c.superExecute(c.me, second);
        else c.selfExecute(c.me, second);
      }
    },
  ],

  // A109
  A109: [
    (c) => {
      for (;;) {
        const score = c.scorePile(c.me);
        const eligibleScore = score.filter((id) => {
          const color = c.colorOf(id);
          return c.activePlayers().some((s) => c.topCard(s, color) !== null);
        });
        const sPick = pickCard(c, eligibleScore, { prompt: "choose_score_card" });
        if (sPick === null) break;
        const color = c.colorOf(sPick);
        const boardEntries: Array<{ seat: Seat; card: CardId }> = [];
        for (const seat of c.activePlayers()) {
          const top = c.topCard(seat, color);
          if (top !== null) boardEntries.push({ seat, card: top });
        }
        const bPick = pickCard(
          c,
          boardEntries.map((e) => e.card),
          { prompt: "choose_board_top" },
        );
        if (bPick === null) break;
        const target = boardEntries.find((e) => e.card === bPick)!;
        c.exchange(
          { seat: c.me, zone: "score", cards: [sPick] },
          { seat: target.seat, zone: Z.board(target.seat, color), cards: [bPick] },
        );
        const hand = c.hand(c.me);
        if (hand.length < 2) break;
        if (!confirm(c, "return_two_repeat")) break;
        const ordered = c.chooseCards({
          prompt: "return_two_cards",
          cards: hand,
          min: 2,
          max: 2,
          ordered: true,
        });
        let returnedCount = 0;
        for (const id of ordered) {
          if (c.returnCard(c.me, id, "hand")) returnedCount++;
        }
        if (returnedCount !== 2) break;
      }
    },
  ],

  // A110
  A110: [
    (c) => {
      let returnedAny = false;
      for (;;) {
        const eligible = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => c.hasIcon(id, "clock"));
        const picked = pickCard(c, eligible, { prompt: "return_clock_top" });
        if (picked === null || !c.returnCard(c.me, picked, "board_top")) break;
        returnedAny = true;
      }
      if (returnedAny) c.markDemandReturned();
    },
    (c) => {
      for (;;) {
        const eligible = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => c.hasIcon(id, "crown"));
        const picked = pickCard(c, eligible, { prompt: "return_crown_top" });
        if (picked === null || !c.returnCard(c.me, picked, "board_top")) break;
      }
    },
  ],

  // A111
  A111: [
    (c) => {
      let junkedAny = false;
      for (const seat of c.activePlayers()) {
        for (const id of [...c.scorePile(seat)]) {
          if (c.junk(seat, id, "score")) junkedAny = true;
        }
      }
      if (junkedAny) return;
      const players = c.activePlayers();
      for (let i = 0; i < players.length; i++) {
        const seat = players[i]!;
        const tops = c.topCards(seat);
        if (tops.length === 0) continue;
        const highest = extremeCards(
          c,
          tops.map((t) => t.card),
          "highest",
          true,
        );
        const kept = pickCard(c, highest, { prompt: `keep_highest_${i}` });
        if (kept === null) continue;
        const keptColor = c.colorOf(kept);
        for (const { color, card } of c.topCards(seat)) {
          if (color === keptColor) continue;
          c.transfer({ from: seat, to: seat, card, source: "board_top", dest: "score" });
        }
      }
    },
  ],

  // A112
  A112: [
    (c) => {
      for (const color of c.colors()) {
        const pile = c.pile(c.me, color).cards;
        if (pile.length > 5) {
          const toJunk = pile.slice(0, pile.length - 5);
          for (const id of toJunk) c.junk(c.me, id, "board_any");
        }
      }
    },
    (c) => {
      for (const color of c.colors()) {
        if (c.canSplay(c.me, color, "aslant")) c.splay(c.me, color, "aslant");
      }
    },
  ],

  // A113
  A113: [
    (c) => {
      c.op("startMartianSubGame", { sourceCard: c.card, activator: c.activator });
    },
  ],

  // A114
  A114: [
    (c) => {
      const boardColors = c.topCards(c.me).map((t) => t.color);
      const color = chooseColor(c, boardColors, { prompt: "junk_board_color" });
      if (color === null) return;
      for (const seat of c.activePlayers()) {
        for (const id of [...c.pile(seat, color).cards]) {
          c.junk(seat, id, "board_any");
        }
      }
    },
    (c) => {
      for (;;) {
        const ages = nonEmptyJunkAges(c);
        const chosenAge = chooseCardValue(c, ages, { prompt: "score_junk_age" });
        if (chosenAge === null) break;
        const junkRef = Z.junk(chosenAge);
        const cards = [...c.pileOf(junkRef).cards];
        let scoredCount = 0;
        let points = 0;
        for (const id of cards) {
          if (c.score(c.me, id, junkRef)) {
            scoredCount++;
            points += scorePileValue(c, id);
          }
        }
        if (scoredCount === 0 || points >= 11) break;
      }
    },
  ],

  // A115
  A115: [
    (c) => {
      let moved = false;
      for (const color of c.colors()) {
        for (const id of [...c.pile(c.me, color).cards]) {
          if (c.transfer({ from: c.me, to: c.me, card: id, source: "board_any", dest: "hand" })) {
            moved = true;
          }
        }
      }
      if (moved) c.markDemandTransferred();
    },
  ],
};
