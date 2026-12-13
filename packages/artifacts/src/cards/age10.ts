import {
  confirm,
  extremeCards,
  returnAllInChosenOrder,
  uniqueLeader,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { decksForAge, findTopCardOnAnyBoard, pickCard, scorePileValue } from "./helpers.js";

export const age10: Record<string, CardEffect[]> = {
  // A096
  A096: [
    (c) => {
      c.eliminate(c.me);
    },
  ],

  // A097
  A097: [
    (c) => {
      let returnedAny = false;
      const hand = c.hand(c.me);
      if (hand.length > 2) {
        const keep = c.chooseCards({ prompt: "keep_two_hand", cards: hand, min: 2, max: 2 });
        const toReturn = hand.filter((id) => !keep.includes(id));
        if (returnAllInChosenOrder(c, c.me, toReturn, "hand", { prompt: "return_hand" }).length > 0) {
          returnedAny = true;
        }
      }
      const score = c.scorePile(c.me);
      if (score.length > 2) {
        const keep = c.chooseCards({ prompt: "keep_two_score", cards: score, min: 2, max: 2 });
        const toReturn = score.filter((id) => !keep.includes(id));
        if (returnAllInChosenOrder(c, c.me, toReturn, "score", { prompt: "return_score" }).length > 0) {
          returnedAny = true;
        }
      }
      if (returnedAny) c.markDemandReturned();
    },
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length > 4) {
        const keep = c.chooseCards({ prompt: "keep_four_score", cards: score, min: 4, max: 4 });
        const toReturn = score.filter((id) => !keep.includes(id));
        returnAllInChosenOrder(c, c.me, toReturn, "score", { prompt: "return_score" });
      }
    },
  ],

  // A098
  A098: [
    (c) => {
      const yellow = c.pile(c.me, "yellow").cards;
      if (yellow.length > 0 && confirm(c, "score_bottom_yellow")) {
        c.score(c.me, yellow[0]!, "board_bottom");
      }
      if (confirm(c, "draw_tuck_one")) {
        c.drawAndTuck(c.me, 1);
      }
      const bottomYellow = c.pile(c.me, "yellow").cards[0];
      if (bottomYellow === "B005") {
        c.win(c.me);
        return;
      }
      const highest = extremeCards(c, c.hand(c.me), "highest", false);
      const picked = pickCard(c, highest, { prompt: "meld_highest_hand" });
      if (picked !== null) c.meld(c.me, picked, "hand");
      c.draw(c.me, 11);
    },
    (c) => {
      for (const age of c.availableAchievementAges()) c.junkAchievement(age);
      c.junkAllSpecials();
    },
  ],

  // A099
  A099: [
    (c) => {
      c.win(c.me);
    },
  ],

  // A100
  A100: [
    (c) => {
      const leader = uniqueLeader(
        c.activePlayers().map((id) => ({ id, value: c.scorePile(id).length })),
        "max",
      );
      if (leader === c.me) {
        c.win(c.me);
        return;
      }
      const drawn = c.drawAndReveal(c.me, 11);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const pile = [...c.pile(c.me, color).cards];
      let scoredAny = false;
      for (const id of pile) {
        if (c.score(c.me, id, "board_any")) scoredAny = true;
      }
      if (scoredAny) {
        c.returnCard(c.me, drawn, "hand");
      } else {
        c.meld(c.me, drawn, "hand");
      }
    },
  ],

  // A101
  A101: [
    (c) => {
      const seatMax = (seat: string): number =>
        Math.max(0, ...c.colors().map((col) => c.visibleCardCount(seat, col)));
      const mine = seatMax(c.me);
      if (mine > 0 && c.opponents(c.me).every((opp) => seatMax(opp) < mine)) {
        c.win(c.me);
      }
    },
  ],

  // A102
  A102: [
    (c) => {
      const melded = c.drawAndMeld(c.me, 10, { set: "artifacts" });
      if (melded !== null) c.selfExecute(c.me, melded);
    },
  ],

  // A103
  A103: [
    (c) => {
      for (const color of c.colors()) {
        for (const id of [...c.pile(c.me, color).cards]) {
          c.score(c.me, id, "board_any");
        }
      }
    },
  ],

  // A104
  A104: [
    (c) => {
      if (findTopCardOnAnyBoard(c, "A104") === null) return;
      for (const seat of c.activePlayers()) {
        for (const color of c.colors()) {
          const top = c.topCard(seat, color);
          if (top !== null) c.junk(seat, top, "board_top");
        }
      }
      for (const seat of c.activePlayers()) {
        for (const id of [...c.hand(seat)]) {
          c.junk(seat, id, "hand");
        }
      }
    },
  ],

  // A105
  A105: [
    (c) => {
      const score = c.scorePile(c.me);
      const counts = new Map<number, CardId[]>();
      for (const id of score) {
        const v = scorePileValue(c, id);
        const arr = counts.get(v) ?? [];
        arr.push(id);
        counts.set(v, arr);
      }
      const uniqueEntries = [...counts.entries()]
        .filter(([, arr]) => arr.length === 1)
        .sort((a, b) => a[0] - b[0]);
      let meldedCount = 0;
      if (uniqueEntries.length > 0) {
        const first = uniqueEntries[0]![1]![0]!;
        if (c.meld(c.me, first, "score")) {
          meldedCount++;
          const sameColor = c.hand(c.me).filter((id) => c.colorOf(id) === c.colorOf(first));
          const second = pickCard(c, sameColor, { prompt: "meld_same_color" });
          if (second !== null && c.meld(c.me, second, "hand")) {
            meldedCount++;
          }
        }
      }
      if (meldedCount === 1) {
        c.eliminate(c.me);
        return;
      }
      for (let age = 1; age <= c.maxAge(); age++) {
        for (const deck of decksForAge(c, age)) {
          const cards = c.pileOf(deck).cards;
          const top = cards[cards.length - 1];
          if (top !== undefined) c.junk(c.me, top, deck);
        }
      }
    },
  ],
};
