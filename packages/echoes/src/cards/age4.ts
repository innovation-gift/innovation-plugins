import {
  chooseCardValue,
  chooseColor,
  confirm,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { EZ } from "../model.js";
import {
  drawAndForeshadow,
  forecastCards,
  forecastRemaining,
  foreshadow,
  splayedColors,
} from "./helpers.js";

export const age4: Record<string, CardEffect[]> = {
  E036: [
    // Echo: splay left one color on any active player's board.
    (c) => {
      const entries: Array<{ id: string; seat: Seat; color: string }> = [];
      for (const seat of c.activePlayers()) {
        for (const color of c.colors()) {
          if (c.canSplay(seat, color, "left")) {
            entries.push({ id: `${seat}:${color}`, seat, color });
          }
        }
      }
      if (entries.length === 0) return;
      let picked = entries[0];
      if (entries.length > 1) {
        const [chosenId] = c.chooseOptions({
          prompt: "echo_splay_any_left",
          options: entries.map((x) => ({ id: x.id })),
          min: 1,
          max: 1,
        });
        picked = entries.find((e) => e.id === chosenId);
      }
      if (picked) c.splay(picked.seat, picked.color, "left");
    },
    // Demand: return every castle top card; drawAndTuck(4).
    (c) => {
      const castleTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "castle"));
      const returned = returnAllInChosenOrder(c, c.me, castleTops, "board_top", {
        prompt: "return_castle_tops",
      });
      if (returned.length > 0) c.markDemandReturned();
      c.drawAndTuck(c.me, 4);
    },
    // Draw and tuck a 4.
    (c) => {
      c.drawAndTuck(c.me, 4);
    },
    // Foreseen: draw and meld a 5.
    (c) => {
      if (c.isForeseen) c.drawAndMeld(c.me, 5);
    },
  ],

  E037: [
    // Demand: transfer mandatory clamped 2 non-red top cards with castle or person to activator's board;
    // if 2 transferred and foreseen, achieve both into activator's achievements.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "red" && (c.hasIcon(t.card, "castle") || c.hasIcon(t.card, "person")))
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const count = Math.min(2, eligible.length);
      const chosen =
        eligible.length <= count
          ? [...eligible]
          : c.chooseCards({
              prompt: "transfer_nonred_tops",
              cards: eligible,
              min: count,
              max: count,
            });
      const transferred: CardId[] = [];
      for (const id of chosen) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_top", dest: "board_top" })) {
          c.markDemandTransferred();
          transferred.push(id);
        }
      }
      if (transferred.length === 2 && c.isForeseen) {
        for (const id of transferred) {
          c.achieveCard(c.activator, id, "board_top");
        }
      }
    },
    // Optional splay purple right.
    (c) => {
      maybeSplay(c, ["purple"], "right", { prompt: "splay_purple_right" });
    },
  ],

  E038: [
    // Echo: transfer a 5 from forecast to hand.
    (c) => {
      const fives = forecastCards(c, c.me).filter((id) => c.value(id) === 5);
      if (fives.length === 0) return;
      const picked =
        fives.length === 1
          ? fives[0]
          : c.chooseCards({ prompt: "echo_transfer_5", cards: fives, min: 1, max: 1 })[0];
      if (picked) {
        c.transfer({ from: c.me, to: c.me, card: picked, source: EZ.forecast(c.me), dest: "hand" });
      }
    },
    // Draw-and-foreshadow value equal to any visible board bonus + 2.
    (c) => {
      const boardBonuses: number[] = [];
      for (const seat of c.activePlayers()) {
        boardBonuses.push(...c.visibleBonuses(seat));
      }
      const bonus = chooseCardValue(c, boardBonuses, { prompt: "choose_board_bonus" });
      if (bonus !== null) {
        drawAndForeshadow(c, c.me, bonus + 2);
      }
    },
    // Optional return of all forecast cards; claim Destiny if any blue returned.
    (c) => {
      const forecast = forecastCards(c, c.me);
      if (forecast.length === 0) return;
      if (!confirm(c, "return_all_forecast")) return;
      const returned = returnAllInChosenOrder(c, c.me, forecast, EZ.forecast(c.me), {
        prompt: "return_forecast_order",
      });
      if (returned.some((id) => c.colorOf(id) === "blue")) {
        c.claimSpecial(c.me, "echoes-destiny");
      }
    },
  ],

  E039: [
    // Echo: draw a 5.
    (c) => {
      c.draw(c.me, 5);
    },
    // Optionally return up to 3 hand cards; draw that many of highestReturned + 1; keep 1 to foreshadow, return the rest.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "return_up_to_3",
        cards: hand,
        min: 0,
        max: Math.min(3, hand.length),
        ordered: hand.length > 1,
      });
      const returned: CardId[] = [];
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "hand")) returned.push(id);
      }
      if (returned.length === 0) return;

      const highestReturned = Math.max(...returned.map((id) => c.value(id)));
      const drawn = drawMany(c, c.me, highestReturned + 1, returned.length);
      const inHand = drawn.filter((id) => c.hand(c.me).includes(id));
      if (inHand.length === 0) return;
      const keep =
        inHand.length === 1
          ? inHand[0]!
          : c.chooseCards({ prompt: "keep_to_foreshadow", cards: inHand, min: 1, max: 1 })[0];
      if (!keep) return;

      const toReturn = inHand.filter((id) => id !== keep);
      returnAllInChosenOrder(c, c.me, toReturn, "hand", { prompt: "return_other_drawn" });
      if (c.hand(c.me).includes(keep)) {
        foreshadow(c, c.me, keep, "hand");
      }
    },
  ],

  E040: [
    // Draw a 4.
    (c) => {
      c.draw(c.me, 4);
    },
    // Single-card hand -> draw(4) and drawAndScore(4).
    (c) => {
      if (c.hand(c.me).length === 1) {
        c.draw(c.me, 4);
        c.drawAndScore(c.me, 4);
      }
    },
    // Foreseen: transfer all cards from hand to available standard achievements.
    (c) => {
      if (!c.isForeseen) return;
      for (const id of [...c.hand(c.me)]) {
        c.transfer({ from: c.me, to: c.me, card: id, source: "hand", dest: Z.pool(c.age(id)) });
      }
    },
  ],

  E041: [
    // Optionally return all hand cards without revealing full hand; only when B, G, and Y are all present,
    // reveal 1 proving card of each before returning, then draw & foreshadow 6, 7, 8 and mandatory splay any color right.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      if (!confirm(c, "return_all_hand")) return;

      const firstBlue = hand.find((id) => c.colorOf(id) === "blue");
      const firstGreen = hand.find((id) => c.colorOf(id) === "green");
      const firstYellow = hand.find((id) => c.colorOf(id) === "yellow");
      if (firstBlue !== undefined && firstGreen !== undefined && firstYellow !== undefined) {
        c.reveal(c.me, firstBlue, "hand");
        c.reveal(c.me, firstGreen, "hand");
        c.reveal(c.me, firstYellow, "hand");
      }

      const returned = returnAllInChosenOrder(c, c.me, hand, "hand", { prompt: "return_hand_order" });
      if (
        returned.some((id) => c.colorOf(id) === "blue") &&
        returned.some((id) => c.colorOf(id) === "green") &&
        returned.some((id) => c.colorOf(id) === "yellow")
      ) {
        drawAndForeshadow(c, c.me, 6);
        drawAndForeshadow(c, c.me, 7);
        drawAndForeshadow(c, c.me, 8);
        const splayable = c.colors().filter((color) => c.canSplay(c.me, color, "right"));
        const chosenColor = chooseColor(c, splayable, { prompt: "splay_right" });
        if (chosenColor) c.splay(c.me, chosenColor, "right");
      }
    },
    // Foreseen: foreshadow a top card from any active player's board.
    (c) => {
      if (!c.isForeseen || forecastRemaining(c, c.me) === 0) return;
      const entries: Array<{ owner: Seat; card: CardId }> = [];
      for (const seat of c.activePlayers()) {
        for (const t of c.topCards(seat)) {
          entries.push({ owner: seat, card: t.card });
        }
      }
      if (entries.length === 0) return;
      const picked =
        entries.length === 1
          ? entries[0]!.card
          : c.chooseCards({
              prompt: "foreshadow_any_top",
              cards: entries.map((e) => e.card),
              min: 1,
              max: 1,
            })[0];
      const entry = entries.find((e) => e.card === picked);
      if (entry) foreshadow(c, c.me, entry.card, "board_top", entry.owner);
    },
  ],

  E042: [
    // Optional splay yellow right.
    (c) => {
      maybeSplay(c, ["yellow"], "right", { prompt: "splay_yellow_right" });
    },
    // Draw value equal to lowest top card (0 if none) + count of splayed colors (0 clamps to 1).
    (c) => {
      const tops = c.topCards(c.me).map((t) => c.value(t.card));
      const lowestTop = tops.length > 0 ? Math.min(...tops) : 0;
      c.draw(c.me, lowestTop + splayedColors(c, c.me).length);
    },
  ],

  E043: [
    // Echo: draw-and-foreshadow an echoes 5.
    (c) => {
      drawAndForeshadow(c, c.me, 5, "echoes");
    },
    // Optional top-of-deck from forecast; then exchange remaining forecast with standard achievements and junk 5 deck.
    (c) => {
      const forecast = forecastCards(c, c.me);
      if (forecast.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "place_on_deck", cards: forecast, min: 0, max: 1 });
      if (!picked) return;
      if (!c.placeOnTopOfDeck(c.me, picked, EZ.forecast(c.me))) return;

      const remaining = forecastCards(c, c.me);
      const poolEntries: Array<{ age: number; card: CardId; optionId: string }> = [];
      for (let age = 1; age <= c.maxAge(); age++) {
        const cards = c.pileOf(Z.pool(age)).cards;
        cards.forEach((card, idx) => {
          poolEntries.push({ age, card, optionId: `${age}_${idx}` });
        });
      }

      const exchangeCount = Math.min(remaining.length, poolEntries.length);
      if (exchangeCount > 0) {
        const fcToSwap =
          remaining.length <= exchangeCount
            ? [...remaining]
            : c.chooseCards({
                prompt: "choose_forecast_exchange",
                cards: remaining,
                min: exchangeCount,
                max: exchangeCount,
              });
        const chosenPool =
          poolEntries.length <= exchangeCount
            ? [...poolEntries]
            : c
                .chooseOptions({
                  prompt: "choose_achievements_exchange",
                  options: poolEntries.map((entry) => ({ id: entry.optionId })),
                  min: exchangeCount,
                  max: exchangeCount,
                })
                .map((optId) => poolEntries.find((e) => e.optionId === optId))
                .filter((e): e is (typeof poolEntries)[number] => e !== undefined);

        for (const fcId of fcToSwap) {
          c.transfer({
            from: c.me,
            to: c.me,
            card: fcId,
            source: EZ.forecast(c.me),
            dest: Z.pool(c.age(fcId)),
          });
        }
        for (const entry of chosenPool) {
          c.transfer({
            from: c.me,
            to: c.me,
            card: entry.card,
            source: Z.pool(entry.age),
            dest: EZ.forecast(c.me),
          });
        }
      }

      c.junkDeck(5);
    },
  ],

  E044: [
    // Echo: optional splay color(s) with most cards right (strictly >= 2 cards).
    (c) => {
      const counts = c.colors().map((color) => ({ color, count: c.pile(c.me, color).cards.length }));
      const maxCount = Math.max(...counts.map((x) => x.count));
      if (maxCount < 2) return;
      const maxColors = counts.filter((x) => x.count === maxCount).map((x) => x.color);
      maybeSplay(c, maxColors, "right", { prompt: "echo_splay_most_right" });
    },
    // Demand: activator chooses a color on activator's board; transfer all cards of value === visibleCardCount
    // from hand and score pile to activator's score pile; junk available achievement of that value.
    (c) => {
      const chosenColor = chooseColor(c, c.colors(), { seat: c.activator, prompt: "choose_color" });
      if (!chosenColor) return;
      const targetVal = c.visibleCardCount(c.activator, chosenColor);
      for (const id of [...c.hand(c.me)]) {
        if (c.value(id) === targetVal) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
      for (const id of [...c.scorePile(c.me)]) {
        if (c.value(id) === targetVal) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "score", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
      if (targetVal >= 1 && targetVal <= c.maxAge()) {
        c.junkAchievement(targetVal);
      }
    },
  ],

  E045: [
    // Echo: draw and tuck a 4.
    (c) => {
      c.drawAndTuck(c.me, 4);
    },
    // Demand: for each distinct visible bonus value on activator's board (ascending), return 1 matching card from score pile.
    (c) => {
      const distinctBonuses = [...new Set(c.visibleBonuses(c.activator))].sort((a, b) => a - b);
      for (const val of distinctBonuses) {
        const matching = c.scorePile(c.me).filter((id) => c.value(id) === val);
        if (matching.length === 0) continue;
        const picked =
          matching.length === 1
            ? matching[0]
            : c.chooseCards({ prompt: "return_score_bonus", cards: matching, min: 1, max: 1 })[0];
        if (picked && c.returnCard(c.me, picked, "score")) {
          c.markDemandReturned();
        }
      }
    },
    // Optional return a hand card and draw same value.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "return_and_draw", cards: hand, min: 0, max: 1 });
      if (!picked) return;
      const val = c.value(picked);
      if (c.returnCard(c.me, picked, "hand")) {
        c.draw(c.me, val);
      }
    },
  ],
};
