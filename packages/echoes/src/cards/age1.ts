import {
  chooseCardValue,
  chooseColor,
  confirm,
  distinctValues,
  junkAchievementInAges,
  maybeSplay,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { EZ } from "../model.js";
import {
  achieveHighestJunkIfEligible,
  drawAndForeshadow,
  forecastRemaining,
  foreshadow,
  hasCardsInAgeDecks,
  isEligibleToAchieve,
} from "./helpers.js";

export const age1: Record<string, CardEffect[]> = {
  E001: [
    // Echo: tuck value-1 hand card.
    (c) => {
      const ones = c.hand(c.me).filter((id) => c.value(id) === 1);
      if (ones.length === 0) return;
      const picked =
        ones.length === 1
          ? ones[0]
          : c.chooseCards({ prompt: "echo_tuck_1", cards: ones, min: 1, max: 1 })[0];
      if (picked) c.tuck(c.me, picked, "hand");
    },
    // Branch: draw-and-foreshadow 2, or tuck a value-2 card from forecast.
    (c) => {
      const twos = c.pileOf(EZ.forecast(c.me)).cards.filter((id) => c.value(id) === 2);
      let mode = "draw_foreshadow";
      if (twos.length > 0) {
        const [pickedMode] = c.chooseOptions({
          prompt: "choose_mode",
          options: [{ id: "draw_foreshadow" }, { id: "tuck_forecast" }],
          min: 1,
          max: 1,
        });
        if (pickedMode) mode = pickedMode;
      }
      if (mode === "tuck_forecast") {
        const picked =
          twos.length === 1
            ? twos[0]
            : c.chooseCards({ prompt: "tuck_forecast_2", cards: twos, min: 1, max: 1 })[0];
        if (picked) c.tuck(c.me, picked, EZ.forecast(c.me));
      } else {
        drawAndForeshadow(c, c.me, 2);
      }
    },
    // Empty-forecast follow-up: draw-and-foreshadow 3.
    (c) => {
      if (c.pileOf(EZ.forecast(c.me)).cards.length === 0) {
        drawAndForeshadow(c, c.me, 3);
      }
    },
  ],

  E002: [
    // Echo: if no active player has strictly fewer points than you, draw a 3.
    (c) => {
      const myScore = c.scoreTotal(c.me);
      if (!c.activePlayers().some((seat) => c.scoreTotal(seat) < myScore)) {
        c.draw(c.me, 3);
      }
    },
    // Demand: transfer a revealed hand card with castle or bulb to activator's hand; if moved, draw a 1.
    (c) => {
      const eligible = c.hand(c.me).filter((id) => c.hasIcon(id, "castle") || c.hasIcon(id, "bulb"));
      if (eligible.length === 0) {
        c.revealZone(c.me, "hand");
        return;
      }
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "transfer_castle_or_bulb", cards: eligible, min: 1, max: 1 })[0];
      if (!picked) return;
      c.reveal(c.me, picked, "hand");
      if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "hand" })) {
        c.markDemandTransferred();
        c.draw(c.me, 1);
      }
    },
  ],

  E003: [
    // Echo: score bottom blue card from board.
    (c) => {
      const blue = c.pile(c.me, "blue").cards;
      if (blue.length > 0) c.score(c.me, blue[0]!, "board_bottom");
    },
    // Junk all cards in the 1 deck.
    (c) => {
      c.junkDeck(1);
    },
  ],

  E004: [
    // Echo: optional draw-and-foreshadow 1.
    (c) => {
      if (forecastRemaining(c, c.me) === 0) return;
      if (confirm(c, "echo_foreshadow_1")) {
        drawAndForeshadow(c, c.me, 1);
      }
    },
    // Optional junk deck 1; if junked, achieve highest card in junk if eligible.
    (c) => {
      if (!hasCardsInAgeDecks(c, 1)) return;
      if (!confirm(c, "junk_deck_1")) return;
      if (c.junkDeck(1) > 0) {
        achieveHighestJunkIfEligible(c, c.me, "achieve_junk");
      }
    },
  ],

  E005: [
    // Strict majority of value-1 hand cards -> drawAndScore(2).
    (c) => {
      const countOnes = (seat: Seat) => c.hand(seat).filter((id) => c.value(id) === 1).length;
      const mine = countOnes(c.me);
      if (c.opponents(c.me).every((opp) => mine > countOnes(opp))) {
        c.drawAndScore(c.me, 2);
      }
    },
    // Draw and reveal a 1; if yellow, score all 1s from hand.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 1);
      if (drawn === null || c.colorOf(drawn) !== "yellow") return;
      for (const id of c.hand(c.me).filter((card) => c.value(card) === 1)) {
        c.score(c.me, id, "hand");
      }
    },
  ],

  E006: [
    // Choose color; optionally tuck any number of hand cards of that color; if tucked and top beats every opponent, optional achieve eligible hand card.
    (c) => {
      const color = chooseColor(c, c.colors(), { prompt: "choose_color" });
      if (!color) return;
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      if (matching.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "tuck_color",
        cards: matching,
        min: 0,
        max: matching.length,
        ordered: matching.length > 1,
      });
      let tucked = 0;
      for (const id of chosen) {
        if (c.tuck(c.me, id, "hand")) tucked++;
      }
      if (tucked === 0) return;

      const myTop = c.topCard(c.me, color);
      const myVal = myTop !== null ? c.value(myTop) : 0;
      const beatsAll = c.opponents(c.me).every((opp) => {
        const oppTop = c.topCard(opp, color);
        return myVal > (oppTop !== null ? c.value(oppTop) : 0);
      });
      if (!beatsAll) return;

      const eligible = c.hand(c.me).filter((id) => isEligibleToAchieve(c, c.me, c.age(id)));
      if (eligible.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "achieve_hand", cards: eligible, min: 0, max: 1 });
      if (picked) c.achieveCard(c.me, picked, "hand");
    },
  ],

  E007: [
    // Choose color; draw and reveal five 1s; return non-matching drawn cards; if foreseen, return all cards of chosen color from all boards.
    (c) => {
      const color = chooseColor(c, c.colors(), { prompt: "choose_color" });
      if (!color) return;
      const drawn: CardId[] = [];
      for (let i = 0; i < 5; i++) {
        const id = c.drawAndReveal(c.me, 1);
        if (id !== null) drawn.push(id);
      }
      const toReturn = drawn.filter((id) => c.colorOf(id) !== color && c.hand(c.me).includes(id));
      returnAllInChosenOrder(c, c.me, toReturn, "hand", { prompt: "return_non_matching" });

      if (!c.isForeseen) return;
      for (const seat of c.activePlayers()) {
        const boardCards = c.pile(seat, color).cards;
        returnAllInChosenOrder(c, seat, boardCards, "board_any", { seat: c.me, prompt: "return_board_color" });
      }
    },
  ],

  E008: [
    // Foreseen: junk deck 1 and deck 2.
    (c) => {
      if (!c.isForeseen) return;
      c.junkDeck(1);
      c.junkDeck(2);
    },
    // Return up to 2 hand cards; for each returned, choose draw-and-meld 2 or draw-and-foreshadow 3.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "return_up_to_2",
        cards: hand,
        min: 0,
        max: Math.min(2, hand.length),
        ordered: hand.length > 1,
      });
      let returned = 0;
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "hand")) returned++;
      }
      for (let i = 0; i < returned; i++) {
        const [mode] = c.chooseOptions({
          prompt: "choose_draw_mode",
          options: [{ id: "draw_meld_2" }, { id: "draw_foreshadow_3" }],
          min: 1,
          max: 1,
        });
        if (mode === "draw_meld_2") {
          c.drawAndMeld(c.me, 2);
        } else if (mode === "draw_foreshadow_3") {
          drawAndForeshadow(c, c.me, 3);
        }
      }
    },
  ],

  E009: [
    // Echo: optional meld from hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "echo_meld", cards: hand, min: 0, max: 1 });
      if (picked) c.meld(c.me, picked, "hand");
    },
    // Return any number of hand cards; score mandatory clamped 2 * returned cards from hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "return_any",
        cards: hand,
        min: 0,
        max: hand.length,
        ordered: hand.length > 1,
      });
      let returned = 0;
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "hand")) returned++;
      }
      if (returned === 0) return;

      const remaining = c.hand(c.me);
      const count = Math.min(2 * returned, remaining.length);
      if (count === 0) return;
      const toScore =
        remaining.length <= count
          ? [...remaining]
          : c.chooseCards({ prompt: "score_from_hand", cards: remaining, min: count, max: count });
      for (const id of toScore) {
        c.score(c.me, id, "hand");
      }
    },
  ],

  E010: [
    // Draw-and-reveal echoes 1; on bonus, draw-and-meld equal value.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 1, { set: "echoes" });
      if (drawn === null) return;
      const bonus = chooseCardValue(c, c.cardBonusValues(drawn), { prompt: "choose_bonus" });
      if (bonus !== null) c.drawAndMeld(c.me, bonus);
    },
    // Foreseen branch: draw 4 and transfer to an opponent with higher bonus points.
    (c) => {
      if (!c.isForeseen) return;
      const drawn = c.draw(c.me, 4);
      if (drawn === null) return;
      const myPoints = c.visibleBonusPoints(c.me);
      const targets = c.opponents(c.me).filter((opp) => c.visibleBonusPoints(opp) > myPoints);
      if (targets.length === 0) return;
      const target =
        targets.length === 1
          ? targets[0]!
          : c.chooseOptions({
              prompt: "transfer_target",
              options: targets.map((id) => ({ id })),
              min: 1,
              max: 1,
            })[0];
      if (target) {
        c.transfer({ from: c.me, to: target, card: drawn, source: "hand", dest: "hand" });
      }
    },
  ],

  E011: [
    // Echo: draw and tuck a 1; repeat while tucked card has castle (bounded).
    (c) => {
      for (let guard = 0; guard < 120; guard++) {
        const tucked = c.drawAndTuck(c.me, 1);
        if (tucked === null || !c.hasIcon(tucked, "castle")) break;
      }
    },
    // Demand: transfer top card whose value differs from every top card value on activator's board; if moved, draw and meld equal value.
    (c) => {
      const actValues = new Set(c.topCards(c.activator).map((t) => c.value(t.card)));
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !actValues.has(c.value(id)));
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "transfer_top", cards: eligible, min: 1, max: 1 })[0];
      if (!picked) return;
      const val = c.value(picked);
      if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.drawAndMeld(c.me, val);
      }
    },
  ],

  E012: [
    // Echo: draw a 2.
    (c) => {
      c.draw(c.me, 2);
    },
    // Draw two Echoes 1s; foreshadow one and return the other (still return the other even if forecast is full).
    (c) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const id = c.draw(c.me, 1, { set: "echoes" });
        if (id !== null) drawn.push(id);
      }
      const inHand = drawn.filter((id) => c.hand(c.me).includes(id));
      if (inHand.length === 0) return;
      if (inHand.length === 1) {
        foreshadow(c, c.me, inHand[0]!, "hand");
        return;
      }
      const [toForeshadow] = c.chooseCards({ prompt: "foreshadow_one", cards: inHand, min: 1, max: 1 });
      if (!toForeshadow) return;
      foreshadow(c, c.me, toForeshadow, "hand");
      for (const other of inHand) {
        if (other !== toForeshadow && c.hand(c.me).includes(other)) {
          c.returnCard(c.me, other, "hand");
        }
      }
    },
  ],

  E013: [
    // Echo: optional score from hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "echo_score", cards: hand, min: 0, max: 1 });
      if (picked) c.score(c.me, picked, "hand");
    },
    // Draw-and-foreshadow ages 1 and 2.
    (c) => {
      drawAndForeshadow(c, c.me, 1);
      drawAndForeshadow(c, c.me, 2);
    },
    // Foreseen: return all cards from all hands (each owner orders own return).
    (c) => {
      if (!c.isForeseen) return;
      for (const seat of c.activePlayers()) {
        const cards = c.hand(seat);
        returnAllInChosenOrder(c, seat, cards, "hand", { seat, prompt: "return_hand" });
      }
    },
  ],

  E014: [
    // Echo: optional splay one color left.
    (c) => {
      maybeSplay(c, "any", "left", { prompt: "echo_splay_left" });
    },
    // Demand: return an expansion card from hand.
    (c) => {
      const exp = c.hand(c.me).filter((id) => c.setOf(id) !== "base");
      if (exp.length === 0) return;
      const picked =
        exp.length === 1
          ? exp[0]
          : c.chooseCards({ prompt: "return_expansion", cards: exp, min: 1, max: 1 })[0];
      if (picked && c.returnCard(c.me, picked, "hand")) {
        c.markDemandReturned();
      }
    },
    // Reveal echoes age 1 -> extra draw(1) on bonus.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 1, { set: "echoes" });
      if (drawn !== null && c.cardBonusValues(drawn).length > 0) {
        c.draw(c.me, 1);
      }
    },
  ],

  E015: [
    // Junk pool achievement matching a score-pile value.
    (c) => {
      junkAchievementInAges(c, distinctValues(c, c.scorePile(c.me)), false);
    },
  ],
};
