import {
  chooseCardValue,
  confirm,
  distinctValues,
  drawAndTuckMany,
  drawMany,
  extremeCards,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardEffect,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { EZ } from "../model.js";
import {
  achieveHighestJunkIfEligible,
  drawAndForeshadow,
  forecastCards,
  forecastRemaining,
  foreshadow,
  hasCardsInAgeDecks,
  junkAnyAvailableAchievement,
  splayedColors,
} from "./helpers.js";

const INSTRUMENT_IDS = ["E013", "E014", "E054", "E075"] as const;

export const age7: Record<string, CardEffect[]> = {
  E066: [
    // Echo: 5 top cards -> draw & score 7.
    (c) => {
      if (c.topCards(c.me).length === 5) c.drawAndScore(c.me, 7);
    },
    // Demand: transfer top card with bonus of each color to activator's score; if any transferred, junk 4 achievements & draw 7.
    (c) => {
      let transferred = 0;
      for (const t of c.topCards(c.me)) {
        if (c.cardBonusValues(t.card).length === 0) continue;
        if (c.transfer({ from: c.me, to: c.activator, card: t.card, source: "board_top", dest: "score" })) {
          c.markDemandTransferred();
          transferred++;
        }
      }
      if (transferred === 0) return;
      for (let i = 0; i < 4; i++) {
        if (!junkAnyAvailableAchievement(c, c.me, "junk_achievement")) break;
      }
      c.draw(c.me, 7);
    },
    // Return non-red top cards in chosen order.
    (c) => {
      const nonRed = c
        .topCards(c.me)
        .filter((t) => t.color !== "red")
        .map((t) => t.card);
      returnAllInChosenOrder(c, c.me, nonRed, "board_top", { prompt: "return_non_red_tops" });
    },
  ],

  E067: [
    // Echo: draw and tuck two 8.
    (c) => {
      drawAndTuckMany(c, c.me, 8, 2);
    },
    // Score non-bonus top card.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.cardBonusValues(id).length === 0);
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "score_top_no_bonus", cards: eligible, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "board_top");
    },
    // Optional splay red up.
    (c) => {
      maybeSplay(c, ["red"], "up", { prompt: "splay_red_up" });
    },
    // Foreseen: foreshadow one top board card.
    (c) => {
      if (!c.isForeseen || forecastRemaining(c, c.me) === 0) return;
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const picked =
        tops.length === 1
          ? tops[0]
          : c.chooseCards({ prompt: "foreshadow_top", cards: tops, min: 1, max: 1 })[0];
      if (picked) foreshadow(c, c.me, picked, "board_top");
    },
  ],

  E068: [
    // Echo: score your top or bottom green card.
    (c) => {
      const green = c.pile(c.me, "green").cards;
      if (green.length === 0) return;
      if (green.length === 1) {
        c.score(c.me, green[0]!, "board_top");
        return;
      }
      const top = green[green.length - 1]!;
      const bottom = green[0]!;
      const [picked] = c.chooseCards({ prompt: "echo_score_green_end", cards: [top, bottom], min: 1, max: 1 });
      if (picked) {
        c.score(c.me, picked, picked === top ? "board_top" : "board_bottom");
      }
    },
    // Choose a value in own score pile, choose hand or score, score all matching cards from all opponents, draw & foreshadow that value.
    (c) => {
      const chosenValue = chooseCardValue(c, distinctValues(c, c.scorePile(c.me)), { prompt: "choose_score_value" });
      if (chosenValue === null) return;
      const [zoneChoice] = c.chooseOptions({
        prompt: "choose_opponent_zone",
        options: [{ id: "hand" }, { id: "score" }],
        min: 1,
        max: 1,
      });
      if (zoneChoice === "hand" || zoneChoice === "score") {
        for (const opp of c.opponents(c.me)) {
          const cards = (zoneChoice === "hand" ? c.hand(opp) : c.scorePile(opp)).filter(
            (id) => c.value(id) === chosenValue,
          );
          for (const id of cards) {
            c.score(c.me, id, zoneChoice, opp);
          }
        }
      }
      drawAndForeshadow(c, c.me, chosenValue);
    },
  ],

  E069: [
    // Optional hand return -> sweep matching-value score cards from all seats to hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "return_hand_optional", cards: hand, min: 0, max: 1 });
      if (!picked) return;
      const val = c.value(picked);
      if (!c.returnCard(c.me, picked, "hand")) return;
      for (const seat of c.activePlayers()) {
        for (const id of c.scorePile(seat).filter((cid) => c.value(cid) === val)) {
          c.transfer({ from: seat, to: c.me, card: id, source: "score", dest: "hand" });
        }
      }
    },
    // Draw & foreshadow by current hand count.
    (c) => {
      drawAndForeshadow(c, c.me, Math.max(1, c.hand(c.me).length));
    },
  ],

  E070: [
    // Echo: draw two 8s -> return 1, foreshadow 1.
    (c) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const d = c.draw(c.me, 8);
        if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
      }
      if (drawn.length === 0) return;
      const toReturn =
        drawn.length === 1
          ? drawn[0]
          : c.chooseCards({ prompt: "echo_return_drawn", cards: drawn, min: 1, max: 1 })[0];
      if (!toReturn) return;
      c.returnCard(c.me, toReturn, "hand");
      const toForeshadow = drawn.find((id) => id !== toReturn);
      if (toForeshadow && c.hand(c.me).includes(toForeshadow)) {
        foreshadow(c, c.me, toForeshadow, "hand");
      }
    },
    // Draw and reveal two of top-blue value; meld one, return the other.
    (c) => {
      const topBlue = c.topCard(c.me, "blue");
      if (topBlue === null) return;
      const val = c.value(topBlue);
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const d = c.drawAndReveal(c.me, val);
        if (d !== null && c.hand(c.me).includes(d)) drawn.push(d);
      }
      if (drawn.length === 0) return;
      const toMeld =
        drawn.length === 1
          ? drawn[0]
          : c.chooseCards({ prompt: "meld_drawn", cards: drawn, min: 1, max: 1 })[0];
      if (!toMeld) return;
      c.meld(c.me, toMeld, "hand");
      const toReturn = drawn.find((id) => id !== toMeld);
      if (toReturn && c.hand(c.me).includes(toReturn)) {
        c.returnCard(c.me, toReturn, "hand");
      }
    },
    // Pick age 7 or 8 -> junk that deck.
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_junk_deck_7_8",
        options: [{ id: "7" }, { id: "8" }],
        min: 1,
        max: 1,
      });
      if (picked) c.junkDeck(Number(picked));
    },
    // Foreseen: transfer a valued card from junk to hand via leak-safe age / age_set options.
    (c) => {
      if (!c.isForeseen) return;
      const buckets: Array<{ id: string; age: number; set: string; card: CardId }> = [];
      for (let age = 1; age <= c.maxAge(); age++) {
        const junkCards = c.pileOf(Z.junk(age)).cards;
        if (junkCards.length === 0) continue;
        const bySet = new Map<string, CardId>();
        for (const id of junkCards) {
          const set = c.setOf(id);
          if (!bySet.has(set)) bySet.set(set, id);
        }
        const sets = [...bySet.keys()].sort();
        for (const set of sets) {
          buckets.push({
            id: sets.length === 1 ? String(age) : `${age}_${set}`,
            age,
            set,
            card: bySet.get(set)!,
          });
        }
      }
      if (buckets.length === 0) return;
      const chosenId =
        buckets.length === 1
          ? buckets[0]!.id
          : c.chooseOptions({
              prompt: "transfer_junk_to_hand",
              options: buckets.map((b) => ({ id: b.id })),
              min: 1,
              max: 1,
            })[0];
      const match = buckets.find((b) => b.id === chosenId);
      if (!match) return;
      c.transfer({ from: c.me, to: c.me, card: match.card, source: Z.junk(match.age), dest: "hand" });
    },
  ],

  E071: [
    // Optional: match one opponent's color splay.
    (c) => {
      const choices: Array<{ id: string; color: string; splay: Splay }> = [];
      for (const opp of c.opponents(c.me)) {
        for (const color of c.colors()) {
          const oppSplay = c.pile(opp, color).splay;
          if (!c.canSplay(c.me, color, oppSplay)) continue;
          choices.push({ id: `${opp}:${color}`, color, splay: oppSplay });
        }
      }
      if (choices.length === 0) return;
      const [picked] = c.chooseOptions({
        prompt: "match_opponent_splay",
        options: choices.map((ch) => ({ id: ch.id })),
        min: 0,
        max: 1,
      });
      const target = choices.find((ch) => ch.id === picked);
      if (target) c.splay(c.me, target.color, target.splay);
    },
    // Optional splay blue up.
    (c) => {
      maybeSplay(c, ["blue"], "up", { prompt: "splay_blue_up" });
    },
    // Foreseen: splay all your splayed colors up.
    (c) => {
      if (!c.isForeseen) return;
      for (const color of splayedColors(c, c.me)) {
        if (c.canSplay(c.me, color, "up")) c.splay(c.me, color, "up");
      }
    },
  ],

  E072: [
    // Echo: meld a card from your forecast.
    (c) => {
      const fc = forecastCards(c, c.me);
      if (fc.length === 0) return;
      const picked =
        fc.length === 1
          ? fc[0]
          : c.chooseCards({ prompt: "echo_meld_forecast", cards: fc, min: 1, max: 1 })[0];
      if (picked) c.meld(c.me, picked, EZ.forecast(c.me));
    },
    // Demand: move highest top board card to own hand.
    (c) => {
      const highest = extremeCards(
        c,
        c.topCards(c.me).map((t) => t.card),
        "highest",
      );
      if (highest.length === 0) return;
      const picked =
        highest.length === 1
          ? highest[0]
          : c.chooseCards({ prompt: "transfer_highest_top_to_hand", cards: highest, min: 1, max: 1 })[0];
      if (picked && c.transfer({ from: c.me, to: c.me, card: picked, source: "board_top", dest: "hand" })) {
        c.markDemandTransferred();
      }
    },
    // If >= 3 visible echo effects in one color, claim History; if claimed & foreseen, win.
    (c) => {
      const hasThreeEchoes = c.colors().some((col) => c.countVisibleSlotIcon(c.me, col, "echo") >= 3);
      if (!hasThreeEchoes) return;
      if (c.claimSpecial(c.me, "echoes-history") && c.isForeseen) {
        c.win(c.me);
      }
    },
  ],

  E073: [
    // Return all cards from hand, draw a 6, then for each returned color draw (highestHandValue + 1).
    (c) => {
      const returned = returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_all_hand" });
      const returnedColors = new Set(returned.map((id) => c.colorOf(id)));
      c.draw(c.me, 6);
      for (let i = 0; i < returnedColors.size; i++) {
        const hand = c.hand(c.me);
        const highest = hand.length > 0 ? Math.max(...hand.map((id) => c.value(id))) : 0;
        c.draw(c.me, highest + 1);
      }
    },
  ],

  E074: [
    // Echo: score a non-purple top card without a bonus.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "purple" && c.cardBonusValues(t.card).length === 0)
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_score_non_purple_no_bonus", cards: eligible, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "board_top");
    },
    // Demand: draw and meld a 1.
    (c) => {
      c.drawAndMeld(c.me, 1);
    },
    // Choose 6/7/8/9 deck; optionally junk it; if junked, achieve highest card in junk if eligible.
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_deck_6_7_8_9",
        options: [{ id: "6" }, { id: "7" }, { id: "8" }, { id: "9" }],
        min: 1,
        max: 1,
      });
      if (!picked) return;
      const age = Number(picked);
      if (!hasCardsInAgeDecks(c, age)) return;
      if (!confirm(c, "junk_chosen_deck")) return;
      if (c.junkDeck(age) > 0) {
        achieveHighestJunkIfEligible(c, c.me, "achieve_junk");
      }
    },
  ],

  E075: [
    // Optional splay purple up.
    (c) => {
      maybeSplay(c, ["purple"], "up", { prompt: "splay_purple_up" });
    },
    // If hex icons for E013, E014, E054, E075 are visible anywhere, win; else draw a 7 for each visible.
    (c) => {
      const active = c.activePlayers();
      let visibleCount = 0;
      for (const id of INSTRUMENT_IDS) {
        if (active.some((seat) => c.isCardSlotIconVisible(seat, id, "hex"))) {
          visibleCount++;
        }
      }
      if (visibleCount === INSTRUMENT_IDS.length) {
        c.win(c.me);
      } else if (visibleCount > 0) {
        drawMany(c, c.me, 7, visibleCount);
      }
    },
  ],
};
