import {
  chooseColor,
  distinctValues,
  drawMany,
  extremeCards,
  returnAllInChosenOrder,
  Z,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import {
  boardValue,
  findCardOnBoardsOrDisplay,
  findTopCardOnAnyBoard,
  junkAvailableAchievement,
  pickCard,
  pickSet,
  scorePileValue,
} from "./helpers.js";

export const age1: Record<string, CardEffect[]> = {
  // A001
  A001: [
    (c) => {
      const tops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "castle"));
      const highest = extremeCards(c, tops, "highest", true);
      const picked = pickCard(c, highest, { prompt: "transfer_castle" });
      if (picked !== null && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "hand" })) {
        c.markDemandTransferred();
        return;
      }
      const allTops = c.topCards(c.me).map((t) => t.card);
      const lowest = extremeCards(c, allTops, "lowest", true);
      if (lowest.length > 0) {
        c.junkDeck(boardValue(c, lowest[0]!));
      }
    },
    (c) => {
      c.draw(c.me, 2);
    },
  ],

  // A002
  A002: [
    (c) => {
      const purples = c.hand(c.me).filter((id) => c.colorOf(id) === "purple");
      const picked = pickCard(c, purples, { prompt: "return_purple" });
      if (picked === null) return;
      const val = scorePileValue(c, picked);
      if (!c.returnCard(c.me, picked, "hand")) return;
      const chosenSet = pickSet(c, "choose_set");
      const drawn = c.drawAndReveal(c.me, val + 2, { set: chosenSet });
      if (drawn !== null && c.colorOf(drawn) === "purple") {
        if (c.meld(c.me, drawn, "hand")) c.selfExecute(c.me, drawn);
      }
    },
  ],

  // A003
  A003: [
    (c) => {
      const green = c.topCard(c.me, "green");
      const val = green !== null ? boardValue(c, green) : 0;
      const drawn = drawMany(c, c.me, val, 3);
      if (drawn.length === 0) return;
      const toReturn = pickCard(c, drawn, { prompt: "return_drawn" });
      const remaining = [...drawn];
      if (toReturn !== null && c.returnCard(c.me, toReturn, "hand")) {
        const idx = remaining.indexOf(toReturn);
        if (idx !== -1) remaining.splice(idx, 1);
      }
      const toScore = pickCard(c, remaining, { prompt: "score_drawn" });
      if (toScore !== null) c.score(c.me, toScore, "hand");
    },
  ],

  // A004
  A004: [
    (c) => {
      const loc = findCardOnBoardsOrDisplay(c, "A004");
      if (loc === null) return;
      const moved =
        loc.owner === c.me && loc.from === "board_any"
          ? true
          : c.transfer({
              from: loc.owner,
              to: c.me,
              card: "A004",
              source: loc.from,
              dest: "board_top",
            });
      if (moved) {
        c.markDemandTransferred();
        const visited = c.scopeData<Seat[]>("visited") ?? [];
        if (!visited.includes(c.me)) c.setScopeData("visited", [...visited, c.me]);
      }
    },
    (c) => {
      if (!c.isMyTurn()) return;
      const visited = c.scopeData<Seat[]>("visited") ?? [];
      const opps = c.opponents(c.me);
      if (opps.length > 0 && opps.every((opp) => visited.includes(opp))) {
        c.win(c.me);
      }
    },
  ],

  // A005
  A005: [
    (c) => {
      for (;;) {
        const picked = pickCard(c, c.hand(c.me), { prompt: "meld_card" });
        if (picked === null || !c.meld(c.me, picked, "hand")) break;
        const color = c.colorOf(picked);
        const others = c.pile(c.me, color).cards.filter((id) => id !== picked);
        let scoredAny = false;
        for (const id of others) {
          if (c.score(c.me, id, "board_any")) scoredAny = true;
        }
        if (!scoredAny) break;
      }
    },
  ],

  // A006
  A006: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const count = Math.min(3, hand.length);
      const revealed =
        hand.length <= count
          ? [...hand]
          : c.chooseCards({ prompt: "reveal_three", cards: hand, min: count, max: count });
      for (const id of revealed) c.reveal(c.me, id, "hand");

      const scoreCount = Math.min(2, revealed.length);
      const toScore =
        revealed.length <= scoreCount
          ? [...revealed]
          : c.chooseCards({ prompt: "score_two", cards: revealed, min: scoreCount, max: scoreCount });
      const scored: CardId[] = [];
      for (const id of toScore) {
        if (c.score(c.me, id, "hand")) scored.push(id);
      }
      const rest = revealed.filter((id) => !toScore.includes(id));
      for (const id of rest) c.tuck(c.me, id, "hand");

      if (scored.length === 2 && c.colorOf(scored[0]!) === c.colorOf(scored[1]!)) {
        drawMany(c, c.me, 1, 3);
      }
    },
  ],

  // A007
  A007: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "score_hand" });
      if (picked === null || !c.score(c.me, picked, "hand")) return;
      const top = c.topCard(c.me, c.colorOf(picked));
      if (top === null || !c.hasEffects(top)) return;
      if (c.isMyTurn()) c.superExecute(c.me, top);
      else c.selfExecute(c.me, top);
    },
  ],

  // A008
  A008: [
    (c) => {
      for (;;) {
        const drawn = c.drawAndReveal(c.me, 3);
        if (drawn === null) break;
        if (c.topCard(c.me, c.colorOf(drawn)) === null) {
          if (c.meld(c.me, drawn, "hand")) continue;
        }
        break;
      }
    },
  ],

  // A009
  A009: [
    (c) => {
      const picked = pickCard(c, c.scorePile(c.me), { prompt: "return_score" });
      if (picked === null) return;
      const val = scorePileValue(c, picked);
      if (!c.returnCard(c.me, picked, "score")) return;
      c.markDemandReturned();
      const victimAch = c.pileOf(Z.achievements(c.me, val)).cards;
      if (victimAch.length > 0) {
        const cardId = victimAch[victimAch.length - 1]!;
        if (
          c.transfer({
            from: c.me,
            to: c.activator,
            card: cardId,
            source: Z.achievements(c.me, val),
            dest: Z.achievements(c.activator, val),
          })
        ) {
          c.markDemandTransferred();
        }
      }
      c.junkDeck(val);
    },
  ],

  // A010
  A010: [
    (c) => {
      const demandTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasDemand(id));
      const returned = returnAllInChosenOrder(c, c.me, demandTops, "board_top", { prompt: "return_demand_tops" });
      if (returned.length > 0) c.markDemandReturned();
    },
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "blue" && c.hasDemand(t.card))
        .map((t) => t.card);
      const picked = pickCard(c, eligible, { prompt: "score_demand_top" });
      if (picked !== null) c.score(c.me, picked, "board_top");
    },
  ],

  // A011
  A011: [
    (c) => {
      for (;;) {
        const drawn = c.drawAndReveal(c.me, 1);
        if (drawn === null) break;
        const top = c.topCard(c.me, c.colorOf(drawn));
        if (top !== null && boardValue(c, top) === boardValue(c, drawn)) {
          if (c.score(c.me, drawn, "hand")) continue;
        }
        break;
      }
    },
  ],

  // A012
  A012: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 4);
      if (drawn === null) return;
      const top = c.topCard(c.me, c.colorOf(drawn));
      if (top !== null && c.alphaRank(top) < c.alphaRank(drawn)) {
        c.returnCard(c.me, drawn, "hand");
        returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_score" });
      }
    },
  ],

  // A013
  A013: [
    (c) => {
      const color = chooseColor(c, c.colors(), { prompt: "choose_color" });
      if (color === null) return;
      const seatsWithColor: Seat[] = [];
      for (const seat of c.activePlayers()) {
        const cards = c.revealZone(seat, "hand");
        if (cards.some((id) => c.colorOf(id) === color)) seatsWithColor.push(seat);
      }
      if (seatsWithColor.length === 1 && seatsWithColor[0] === c.me) {
        const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
        // Revealed hand cards are face-up (e.g. A077 = 11).
        const vals = distinctValues(c, matching, true);
        returnAllInChosenOrder(c, c.me, matching, "hand", { prompt: "return_matching" });
        for (const v of vals) {
          if (c.availableAchievementAges().includes(v)) {
            c.op("achieve", { seat: c.me, age: v });
          }
        }
      }
    },
  ],

  // A014
  A014: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      if (picked === null || !c.returnCard(c.me, picked, "hand")) return;
      const color = c.colorOf(picked);
      for (const seat of c.activePlayers()) {
        const hasTopArtifact = c.topCards(seat).some((t) => c.setOf(t.card) === "artifacts");
        if (hasTopArtifact) continue;
        const pileCards = [...c.pile(seat, color).cards];
        for (const id of pileCards) {
          c.score(c.me, id, "board_any", seat);
        }
      }
    },
    (c) => {
      const owner = findTopCardOnAnyBoard(c, "A014");
      if (owner !== null) {
        c.transfer({ from: owner, to: c.me, card: "A014", source: "board_top", dest: "hand" });
      }
    },
  ],

  // A015
  A015: [
    (c) => {
      const color = chooseColor(c, c.colors(), { prompt: "choose_color" });
      if (color === null) return;
      c.draw(c.me, 1);
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      const picked = pickCard(c, matching, { prompt: "meld_color" });
      if (picked === null || !c.meld(c.me, picked, "hand")) return;
      c.splay(c.me, color, "left");
      junkAvailableAchievement(c, [boardValue(c, picked)], false, "junk_ach");
    },
  ],
};
