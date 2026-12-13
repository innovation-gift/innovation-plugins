import {
  chooseCardValue,
  drawMany,
  extremeCards,
  returnAllInChosenOrder,
  valueOptions,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import {
  boardValue,
  junkAvailableAchievement,
  pickCard,
  scorePileValue,
} from "./helpers.js";

export const age7: Record<string, CardEffect[]> = {
  // A066
  A066: [
    (c) => {
      const melded = c.drawAndMeld(c.me, 7);
      if (melded === null) return;
      const color = c.colorOf(melded);
      const pile = c.pile(c.me, color).cards;
      if (pile.length === 0) return;
      const bottom = pile[0]!;
      c.reveal(c.me, bottom, "board_bottom");
      if (boardValue(c, bottom) % 2 === 0) {
        const returned = returnAllInChosenOrder(c, c.me, [...pile], "board_any", { prompt: "return_color_pile" });
        if (returned.length > 0) c.markDemandReturned();
      }
    },
  ],

  // A067
  A067: [
    (c) => {
      c.drawAndScore(c.me, 8);
    },
    (c) => {
      const melded = c.drawAndMeld(c.me, 8);
      if (melded !== null && boardValue(c, melded) === 8) {
        const [picked] = c.chooseOptions({
          prompt: "choose_junk_val",
          options: valueOptions(1, c.maxAge()),
          min: 1,
          max: 1,
        });
        if (picked !== undefined) c.junkDeck(Number(picked));
      }
    },
  ],

  // A068
  A068: [
    (c) => {
      c.revealZone(c.me, "hand");
      const drawn = c.draw(c.me, 7);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const others = c.hand(c.me).filter((id) => id !== drawn);
      if (others.some((id) => c.colorOf(id) === color)) {
        const r1 = returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
        const r2 = returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_score" });
        if (r1.length > 0 || r2.length > 0) c.markDemandReturned();
      }
    },
  ],

  // A069
  A069: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "tuck_hand" });
      if (picked === null || !c.tuck(c.me, picked, "hand")) return;
      const color = c.colorOf(picked);
      c.splay(c.me, color, "up");
      const scoreMatches = c.scorePile(c.me).filter((id) => c.colorOf(id) === color);
      let tuckedAny = false;
      for (const id of scoreMatches) {
        if (c.tuck(c.me, id, "score")) tuckedAny = true;
      }
      if (tuckedAny) {
        junkAvailableAchievement(c, undefined, false, "junk_std");
      }
    },
  ],

  // A070
  A070: [
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (picked === undefined) return;
      const val = Number(picked);
      const drawn: CardId[] = [];
      for (let i = 0; i < 3; i++) {
        const card = c.drawAndReveal(c.me, val);
        if (card !== null) drawn.push(card);
      }
      const colors = [...new Set(drawn.map((id) => c.colorOf(id)))];
      for (const col of colors) c.splay(c.me, col, "up");
      if (drawn.length === 3 && colors.every((col) => c.pile(c.me, col).cards.length === val)) {
        c.win(c.me);
      } else {
        const stillInHand = drawn.filter((id) => c.hand(c.me).includes(id));
        returnAllInChosenOrder(c, c.me, stillInHand, "hand", { prompt: "return_drawn" });
      }
    },
  ],

  // A071
  A071: [
    (c) => {
      drawMany(c, c.me, 7, 4);
      const blues = c.hand(c.me).filter((id) => c.colorOf(id) === "blue");
      const picked = pickCard(c, blues, { prompt: "meld_blue" });
      if (picked !== null) c.meld(c.me, picked, "hand");
      let moved = false;
      for (const id of [...c.hand(c.me)]) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
          moved = true;
        }
      }
      if (moved) c.markDemandTransferred();
    },
    (c) => {
      for (;;) {
        const drawn = c.drawAndReveal(c.me, 7);
        if (drawn === null) break;
        if (!c.hasIcon(drawn, "clock")) {
          if (c.tuck(c.me, drawn, "hand")) continue;
        }
        break;
      }
    },
  ],

  // A072
  A072: [
    (c) => {
      for (;;) {
        const byVal = new Map<number, CardId[]>();
        for (const { card } of c.topCards(c.me)) {
          const v = boardValue(c, card);
          const arr = byVal.get(v) ?? [];
          arr.push(card);
          byVal.set(v, arr);
        }
        const pairVals = [...byVal.entries()]
          .filter(([, cards]) => cards.length >= 2)
          .map(([v]) => v)
          .sort((a, b) => a - b);
        if (pairVals.length === 0) break;
        const val = chooseCardValue(c, pairVals, { prompt: "choose_pair_val" });
        if (val === null) break;
        const candidates = byVal.get(val)!;
        const chosen =
          candidates.length === 2
            ? candidates
            : c.chooseCards({ prompt: "choose_pair_tops", cards: candidates, min: 2, max: 2 });
        const chosenColors = new Set(chosen.map((id) => c.colorOf(id)));
        const melded = c.drawAndMeld(c.me, val + 1);
        if (melded === null || !chosenColors.has(c.colorOf(melded))) break;
      }
    },
  ],

  // A073
  A073: [
    (c) => {
      const tucked = c.drawAndTuck(c.me, 8);
      if (tucked === null) return;
      const color = c.colorOf(tucked);
      c.splay(c.me, color, "up");
      const count = c.pile(c.me, color).cards.length;
      c.drawAndScore(c.me, Math.max(1, count));
      if (count > 0) c.junkDeck(count);
    },
  ],

  // A074
  A074: [
    (c) => {
      const highest = extremeCards(c, c.scorePile(c.me), "highest", false);
      const picked = pickCard(c, highest, { prompt: "meld_high_score" });
      if (picked === null || !c.meld(c.me, picked, "score")) return;
      const val = boardValue(c, picked);
      c.drawAndScore(c.me, val);
      c.drawAndScore(c.me, val);
      c.selfExecute(c.me, picked);
    },
  ],

  // A075
  A075: [
    (c) => {
      const players = c.activePlayers();
      const drawn: CardId[] = [];
      for (let i = 0; i < players.length; i++) {
        const card = c.drawAndReveal(c.me, 7);
        if (card !== null) drawn.push(card);
      }
      const remaining = [...drawn];
      const opps = c.opponents(c.me);
      for (let i = 0; i < opps.length; i++) {
        const opp = opps[i]!;
        const pool = remaining.filter((id) => c.hand(c.me).includes(id));
        if (pool.length === 0) break;
        const picked = pickCard(c, pool, { prompt: `give_${i}` });
        if (picked !== null) {
          c.transfer({ from: c.me, to: opp, card: picked, source: "hand", dest: "board_top" });
          const idx = remaining.indexOf(picked);
          if (idx !== -1) remaining.splice(idx, 1);
        }
      }
      const last = remaining.find((id) => c.hand(c.me).includes(id));
      if (last !== undefined && c.meld(c.me, last, "hand")) {
        c.selfExecute(c.me, last);
      }
    },
  ],
};
