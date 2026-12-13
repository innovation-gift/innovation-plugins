import {
  chooseCardValue,
  distinctValues,
  extremeCards,
  maybeSplay,
  returnAllInChosenOrder,
  valueOptions,
  Z,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { claimAvailableStandardAchievement, drawAndForeshadow } from "./helpers.js";

export const age9: Record<string, CardEffect[]> = {
  E086: [
    // Transfer top card !== E086 from any board to owner's score; optional reveal+return hand card sharing non-hex icon -> repeat.
    (c) => {
      for (let iter = 0; iter < 120; iter++) {
        const eligibleTops: Array<{ owner: Seat; card: CardId }> = [];
        for (const seat of c.activePlayers()) {
          for (const t of c.topCards(seat)) {
            if (t.card !== "E086") eligibleTops.push({ owner: seat, card: t.card });
          }
        }
        if (eligibleTops.length === 0) break;

        const chosenTop =
          eligibleTops.length === 1
            ? eligibleTops[0]!.card
            : c.chooseCards({
                prompt: "transfer_top_to_score",
                cards: eligibleTops.map((t) => t.card),
                min: 1,
                max: 1,
              })[0];
        const match = eligibleTops.find((t) => t.card === chosenTop);
        if (!match) break;
        if (!c.transfer({ from: match.owner, to: match.owner, card: match.card, source: "board_top", dest: "score" })) {
          break;
        }

        const transferredIcons = new Set(c.slotIcons(match.card));
        if (transferredIcons.size === 0) break;
        const eligibleHand = c
          .hand(c.me)
          .filter((id) => c.slotIcons(id).some((ic) => transferredIcons.has(ic)));
        if (eligibleHand.length === 0) break;

        const [returnId] = c.chooseCards({
          prompt: "return_shared_icon_hand",
          cards: eligibleHand,
          min: 0,
          max: 1,
        });
        if (!returnId) break;
        c.reveal(c.me, returnId, "hand");
        if (!c.returnCard(c.me, returnId, "hand")) break;
      }
    },
  ],

  E087: [
    // Echo: meld a card from hand, storing per-seat last melded card in scopeData.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked =
        hand.length === 1
          ? hand[0]
          : c.chooseCards({ prompt: "echo_meld_hand", cards: hand, min: 1, max: 1 })[0];
      if (picked && c.meld(c.me, picked, "hand")) {
        c.setScopeData(`e087:melded:${c.me}`, picked);
      }
    },
    // Demand: return top card of activator's last melded color; junk all available standard achievements matching melded & returned values.
    (c) => {
      const meldedId = c.scopeData<CardId>(`e087:melded:${c.activator}`);
      if (!meldedId) return;
      const junkAges = new Set<number>([c.value(meldedId)]);
      const top = c.topCard(c.me, c.colorOf(meldedId));
      if (top !== null && c.returnCard(c.me, top, "board_top")) {
        c.markDemandReturned();
        junkAges.add(c.value(top));
      }
      for (const age of [...junkAges].sort((a, b) => a - b)) {
        for (let guard = 0; guard < 20 && c.availableAchievementAges().includes(age); guard++) {
          if (!c.junkAchievement(age)) break;
        }
      }
    },
    // Draw and foreshadow a 10.
    (c) => {
      drawAndForeshadow(c, c.me, 10);
    },
  ],

  E088: [
    // Echo: draw & score chosen value (1..maxAge).
    (c) => {
      const [valStr] = c.chooseOptions({
        prompt: "echo_choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (valStr) c.drawAndScore(c.me, Number(valStr));
    },
    // Demand: transfer highest top non-yellow card without crown to activator board.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "yellow" && !c.hasIcon(t.card, "crown"))
        .map((t) => t.card);
      const highest = extremeCards(c, eligible, "highest");
      if (highest.length === 0) return;
      const picked =
        highest.length === 1
          ? highest[0]
          : c.chooseCards({ prompt: "transfer_highest_non_yellow", cards: highest, min: 1, max: 1 })[0];
      if (picked && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
    // Optional splay purple up.
    (c) => {
      maybeSplay(c, ["purple"], "up", { prompt: "splay_purple_up" });
    },
    // Junk all cards in the 10 deck.
    (c) => {
      c.junkDeck(10);
    },
  ],

  E089: [
    // Echo: tuck a top card from your board.
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const picked =
        tops.length === 1
          ? tops[0]
          : c.chooseCards({ prompt: "echo_tuck_top", cards: tops, min: 1, max: 1 })[0];
      if (picked) c.tuck(c.me, picked, "board_top");
    },
    // Foreseen: return all non-bottom board cards.
    (c) => {
      if (!c.isForeseen) return;
      const nonBottom: CardId[] = [];
      for (const col of c.colors()) {
        const cards = c.pile(c.me, col).cards;
        if (cards.length > 1) nonBottom.push(...cards.slice(1));
      }
      returnAllInChosenOrder(c, c.me, nonBottom, "board_any", { prompt: "return_non_bottom" });
    },
    // For each value ascending, if visible bonus of that value exists, draw and meld that value.
    (c) => {
      for (let val = 1; val <= 20; val++) {
        const bonuses = c.visibleBonuses(c.me);
        if (bonuses.length === 0) break;
        const maxBonus = Math.max(...bonuses);
        if (val > maxBonus) break;
        if (bonuses.includes(val)) c.drawAndMeld(c.me, val);
      }
    },
  ],

  E090: [
    // Echo: draw and foreshadow a 9.
    (c) => {
      drawAndForeshadow(c, c.me, 9);
    },
    // Optional transfer top non-green to hand -> draw & score equal value -> repeat if done & foreseen (bounded).
    (c) => {
      for (let iter = 0; iter < 50; iter++) {
        const eligible = c
          .topCards(c.me)
          .filter((t) => t.color !== "green")
          .map((t) => t.card);
        if (eligible.length === 0) break;
        const [picked] = c.chooseCards({
          prompt: "transfer_non_green_top",
          cards: eligible,
          min: 0,
          max: 1,
        });
        if (!picked) break;
        const val = c.value(picked);
        if (!c.transfer({ from: c.me, to: c.me, card: picked, source: "board_top", dest: "hand" })) break;
        const scored = c.drawAndScore(c.me, val);
        if (!(scored !== null && c.isForeseen)) break;
      }
    },
    // Optional splay green up.
    (c) => {
      maybeSplay(c, ["green"], "up", { prompt: "splay_green_up" });
    },
  ],

  E091: [
    // Echo: draw and foreshadow a 10.
    (c) => {
      drawAndForeshadow(c, c.me, 10);
    },
    // Draw and foreshadow a 9; if foreseen, draw and foreshadow an 11.
    (c) => {
      drawAndForeshadow(c, c.me, 9);
      if (c.isForeseen) drawAndForeshadow(c, c.me, 11);
    },
    // Self-execute your lowest non-green top card.
    (c) => {
      const nonGreen = c
        .topCards(c.me)
        .filter((t) => t.color !== "green")
        .map((t) => t.card);
      const lowest = extremeCards(c, nonGreen, "lowest");
      if (lowest.length === 0) return;
      const picked =
        lowest.length === 1
          ? lowest[0]
          : c.chooseCards({ prompt: "self_execute_lowest_non_green", cards: lowest, min: 1, max: 1 })[0];
      if (picked) c.selfExecute(c.me, picked);
    },
  ],

  E092: [
    // Score 2 bottom non-blue cards of different colors; if 2 scored and sum < 12, draw sum and repeat once only.
    (c) => {
      for (let pass = 0; pass < 2; pass++) {
        const bottoms = c
          .colors()
          .filter((col) => col !== "blue")
          .map((col) => c.pile(c.me, col).cards[0])
          .filter((id): id is CardId => id !== undefined);
        if (bottoms.length === 0) break;
        const count = Math.min(2, bottoms.length);
        const chosen =
          bottoms.length <= count
            ? [...bottoms]
            : c.chooseCards({ prompt: "score_two_bottoms", cards: bottoms, min: count, max: count });
        let scoredCount = 0;
        let totalValue = 0;
        for (const id of chosen) {
          const v = c.value(id);
          if (c.score(c.me, id, "board_bottom")) {
            scoredCount++;
            totalValue += v;
          }
        }
        if (scoredCount === 2 && totalValue < 12) {
          c.draw(c.me, totalValue);
        } else {
          break;
        }
      }
    },
    // Optional splay blue up.
    (c) => {
      maybeSplay(c, ["blue"], "up", { prompt: "splay_blue_up" });
    },
  ],

  E093: [
    // Return 4 score cards + return all available standard achievements directly (zero hidden card ID prompts).
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length > 0) {
        const count = Math.min(4, score.length);
        if (score.length <= count) {
          returnAllInChosenOrder(c, c.me, score, "score", { prompt: "return_score_all" });
        } else {
          const chosen = c.chooseCards({
            prompt: "return_four_score",
            cards: score,
            min: count,
            max: count,
            ordered: true,
          });
          for (const id of chosen) c.returnCard(c.me, id, "score");
        }
      }
      for (let age = 1; age <= c.maxAge(); age++) {
        const ref = Z.pool(age);
        for (const id of [...c.pileOf(ref).cards]) {
          c.returnCard(c.me, id, ref);
        }
      }
    },
    // Draw and foreshadow 11; draw and meld 10 (+11 if foreseen).
    (c) => {
      drawAndForeshadow(c, c.me, 11);
      c.drawAndMeld(c.me, 10);
      if (c.isForeseen) c.drawAndMeld(c.me, 11);
    },
  ],

  E094: [
    // Echo: draw & meld a value currently in hand; record per-seat in scopeData.
    (c) => {
      const val = chooseCardValue(c, distinctValues(c, c.hand(c.me)), { prompt: "echo_choose_hand_value" });
      if (val === null) return;
      const melded = c.drawAndMeld(c.me, val);
      if (melded !== null) {
        c.setScopeData(`e094:melded:${c.me}`, melded);
      }
    },
    // Move each color's bottom board card to hand.
    (c) => {
      for (const col of c.colors()) {
        const bottom = c.pile(c.me, col).cards[0];
        if (bottom !== undefined) {
          c.transfer({ from: c.me, to: c.me, card: bottom, source: "board_bottom", dest: "hand" });
        }
      }
    },
    // Claim available standard achievement of melded card's value regardless of eligibility; if claimed, self-execute it.
    (c) => {
      const meldedId = c.scopeData<CardId>(`e094:melded:${c.me}`);
      if (!meldedId) return;
      const val = c.value(meldedId);
      if (c.availableAchievementAges().includes(val) && claimAvailableStandardAchievement(c, c.me, val)) {
        c.selfExecute(c.me, meldedId);
      }
    },
  ],

  E095: [
    // Demand: transfer top green to activator hand; if new top green is E021, activator wins.
    (c) => {
      const moved = c.transferTopCard(c.me, c.activator, "green", "hand");
      if (moved === null) return;
      c.markDemandTransferred();
      if (c.topCard(c.me, "green") === "E021") {
        c.win(c.activator);
      }
    },
    // Optional score top card on board; if top green is B031, c.me wins.
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length > 0) {
        const [picked] = c.chooseCards({ prompt: "score_top_optional", cards: tops, min: 0, max: 1 });
        if (picked) c.score(c.me, picked, "board_top");
      }
      if (c.topCard(c.me, "green") === "B031") {
        c.win(c.me);
      }
    },
  ],
};
