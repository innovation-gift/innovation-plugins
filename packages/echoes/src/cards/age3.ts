import {
  chooseCardValue,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  type CardEffect,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { EZ } from "../model.ts";
import {
  drawAndForeshadow,
  forecastCards,
  forecastRemaining,
  foreshadow,
  isEligibleToAchieve,
  splayedColors,
} from "./helpers.ts";

export const age3: Record<string, CardEffect[]> = {
  E026: [
    // Demand: draw card of value equal to highest visible bonus on your board (0 clamps to 1),
    // transfer it to activator's forecast (via foreshadow); if red, transfer entire hand to activator's score pile.
    (c) => {
      const bonuses = c.visibleBonuses(c.me);
      const highestBonus = bonuses.length > 0 ? Math.max(...bonuses) : 0;
      const drawn = c.draw(c.me, highestBonus);
      if (drawn === null) return;
      if (c.hand(c.me).includes(drawn)) {
        if (foreshadow(c, c.activator, drawn, "hand", c.me)) {
          c.markDemandTransferred();
        }
      }
      if (c.colorOf(drawn) === "red") {
        for (const id of [...c.hand(c.me)]) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
    },
  ],

  E027: [
    // Demand: transfer up to 2 top cards with castle to activator's score pile (re-checking top cards each step);
    // if exactly 1 transferred and foreseen, junk all available standard achievements.
    (c) => {
      let transferred = 0;
      for (let i = 0; i < 2; i++) {
        const eligible = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => c.hasIcon(id, "castle"));
        if (eligible.length === 0) break;
        const picked =
          eligible.length === 1
            ? eligible[0]
            : c.chooseCards({ prompt: "transfer_castle_top", cards: eligible, min: 1, max: 1 })[0];
        if (!picked) break;
        if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "score" })) {
          c.markDemandTransferred();
          transferred++;
        }
      }
      if (transferred === 1 && c.isForeseen) {
        for (let age = 1; age <= c.maxAge(); age++) {
          while (c.junkAchievement(age)) {
            // Clear all standard achievements stacked in this age pool (e.g. via E040).
          }
        }
      }
    },
  ],

  E028: [
    // Echo: draw and meld a 3.
    (c) => {
      c.drawAndMeld(c.me, 3);
    },
    // If any top card has castle, draw and meld a 3; else draw a 4.
    (c) => {
      if (c.topCards(c.me).some((t) => c.hasIcon(t.card, "castle"))) {
        c.drawAndMeld(c.me, 3);
      } else {
        c.draw(c.me, 4);
      }
    },
    // Top card with factory triggers junkDeck(4).
    (c) => {
      if (c.topCards(c.me).some((t) => c.hasIcon(t.card, "factory"))) {
        c.junkDeck(4);
      }
    },
  ],

  E029: [
    // Optionally return any number of hand cards; draw a 3 for each returned.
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
      if (returned > 0) drawMany(c, c.me, 3, returned);
    },
    // Meld a card from hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked =
        hand.length === 1
          ? hand[0]
          : c.chooseCards({ prompt: "meld_hand", cards: hand, min: 1, max: 1 })[0];
      if (picked) c.meld(c.me, picked, "hand");
    },
    // Foreseen: foreshadow all cards in hand up to remaining forecast capacity.
    (c) => {
      if (!c.isForeseen) return;
      const remaining = forecastRemaining(c, c.me);
      const hand = c.hand(c.me);
      if (remaining === 0 || hand.length === 0) return;
      const toForeshadow =
        hand.length <= remaining
          ? [...hand]
          : c.chooseCards({
              prompt: "foreshadow_subset",
              cards: hand,
              min: remaining,
              max: remaining,
            });
      for (const id of toForeshadow) {
        foreshadow(c, c.me, id, "hand");
      }
    },
  ],

  E030: [
    // Echo: draw a 3 or 4 and record per actor in scopeData.
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "echo_draw_age",
        options: [{ id: "3" }, { id: "4" }],
        min: 1,
        max: 1,
      });
      const age = picked === "4" ? 4 : 3;
      const drawn = c.draw(c.me, age);
      if (drawn !== null) c.setScopeData(`e030:${c.me}`, drawn);
    },
    // Optional meld of echo-drawn card; value 3 achieves eligible top green, value 4 returns top green.
    (c) => {
      const drawn = c.scopeData<CardId>(`e030:${c.me}`);
      if (!drawn || !c.hand(c.me).includes(drawn)) return;
      const [picked] = c.chooseCards({ prompt: "meld_echo_card", cards: [drawn], min: 0, max: 1 });
      if (!picked) return;
      if (!c.meld(c.me, picked, "hand")) return;

      const meldedValue = c.value(picked);
      const topGreen = c.topCard(c.me, "green");
      if (topGreen === null) return;
      if (meldedValue === 3) {
        if (isEligibleToAchieve(c, c.me, c.age(topGreen))) {
          c.achieveCard(c.me, topGreen, "board_top");
        }
      } else if (meldedValue === 4) {
        c.returnCard(c.me, topGreen, "board_top");
      }
    },
  ],

  E031: [
    // Demand: return mandatory clamped 2 cards from score pile matching values in activator's hand (no hand IDs in options).
    (c) => {
      const actValues = new Set(c.hand(c.activator).map((id) => c.value(id)));
      const eligible = c.scorePile(c.me).filter((id) => actValues.has(c.value(id)));
      if (eligible.length === 0) return;
      const count = Math.min(2, eligible.length);
      const chosen =
        eligible.length === 1
          ? [...eligible]
          : c.chooseCards({
              prompt: "return_matching_score",
              cards: eligible,
              min: count,
              max: count,
              ordered: count > 1,
            });
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "score")) c.markDemandReturned();
      }
    },
    // Optional splay red or green left; if foreseen, splay all splayable colors left.
    (c) => {
      maybeSplay(c, ["red", "green"], "left", { prompt: "splay_red_green_left" });
      if (!c.isForeseen) return;
      for (const color of c.colors()) {
        if (c.canSplay(c.me, color, "left")) c.splay(c.me, color, "left");
      }
    },
  ],

  E032: [
    // Echo: draw-and-foreshadow an echoes 4.
    (c) => {
      drawAndForeshadow(c, c.me, 4, "echoes");
    },
    // Optional return of bonus forecast card, then draw-and-score bonus + 1.
    (c) => {
      const withBonus = forecastCards(c, c.me).filter((id) => c.cardBonusValues(id).length > 0);
      if (withBonus.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "return_bonus_forecast", cards: withBonus, min: 0, max: 1 });
      if (!picked) return;
      const bonuses = c.cardBonusValues(picked);
      if (!c.returnCard(c.me, picked, EZ.forecast(c.me))) return;
      const bonus = chooseCardValue(c, bonuses, { prompt: "choose_bonus" });
      if (bonus !== null) c.drawAndScore(c.me, bonus + 1);
    },
    // Foreseen branch: foreshadow cards from an opponent's forecast within capacity without leaking IDs.
    (c) => {
      if (!c.isForeseen) return;
      const remaining = forecastRemaining(c, c.me);
      if (remaining === 0) return;

      const opps = c.opponents(c.me).filter((opp) => forecastCards(c, opp).length > 0);
      if (opps.length === 0) return;
      const target =
        opps.length === 1
          ? opps[0]!
          : c.chooseOptions({
              prompt: "choose_opponent",
              options: opps.map((id) => ({ id })),
              min: 1,
              max: 1,
            })[0];
      if (!target) return;

      const oppCards = forecastCards(c, target);
      let toTake: CardId[];
      if (oppCards.length <= remaining) {
        toTake = [...oppCards];
      } else {
        const options = oppCards.map((id, idx) => ({ id: `${idx}_${c.setOf(id)}_${c.age(id)}` }));
        const chosen = c.chooseOptions({
          prompt: "foreshadow_opponent_cards",
          options,
          min: remaining,
          max: remaining,
        });
        toTake = chosen
          .map((opt) => oppCards[Number(opt.split("_")[0])])
          .filter((id): id is CardId => id !== undefined);
      }

      for (const card of toTake) {
        foreshadow(c, c.me, card, EZ.forecast(target), target);
      }
    },
  ],

  E033: [
    // Echo: draw(4), then mandatory hand return.
    (c) => {
      c.draw(c.me, 4);
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked =
        hand.length === 1
          ? hand[0]
          : c.chooseCards({ prompt: "echo_return_hand", cards: hand, min: 1, max: 1 })[0];
      if (picked) c.returnCard(c.me, picked, "hand");
    },
    // Optionally return 3 cards of equal value from hand; if 3 returned, draw val + 2.
    (c) => {
      const counts = new Map<number, number>();
      for (const id of c.hand(c.me)) {
        const v = c.value(id);
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      const qualifying = [...counts.entries()]
        .filter(([, cnt]) => cnt >= 3)
        .map(([v]) => v);
      if (qualifying.length === 0) return;
      const val = chooseCardValue(c, qualifying, { prompt: "return_triple_value", optional: true });
      if (val === null) return;

      const ofVal = c.hand(c.me).filter((id) => c.value(id) === val);
      const chosen = c.chooseCards({
        prompt: "return_triple_cards",
        cards: ofVal,
        min: 3,
        max: 3,
        ordered: true,
      });
      let returned = 0;
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "hand")) returned++;
      }
      if (returned === 3) c.draw(c.me, val + 2);
    },
    // Optional splay yellow or blue left.
    (c) => {
      maybeSplay(c, ["yellow", "blue"], "left", { prompt: "splay_yellow_blue_left" });
    },
  ],

  E034: [
    // Echo: return all cards from forecast.
    (c) => {
      returnAllInChosenOrder(c, c.me, forecastCards(c, c.me), EZ.forecast(c.me), {
        prompt: "echo_return_forecast",
      });
    },
    // Draw a 3.
    (c) => {
      c.draw(c.me, 3);
    },
    // Optional splay purple left.
    (c) => {
      maybeSplay(c, ["purple"], "left", { prompt: "splay_purple_left" });
    },
    // If all non-purple top cards share a common core icon other than crown, claim echoes-supremacy.
    (c) => {
      const nonPurple = c.topCards(c.me).filter((t) => t.color !== "purple");
      if (nonPurple.length === 0) return;
      const nonCrownCore = c.coreIcons().filter((ic) => ic !== "crown");
      if (nonCrownCore.some((ic) => nonPurple.every((t) => c.hasIcon(t.card, ic)))) {
        c.claimSpecial(c.me, "echoes-supremacy");
      }
    },
  ],

  E035: [
    // Echo: score a card from hand of a color you have splayed (guard zero splayed colors to prevent hand leak).
    (c) => {
      const splayed = splayedColors(c, c.me);
      const hand = c.hand(c.me);
      if (splayed.length === 0 || hand.length === 0) return;
      const eligible = hand.filter((id) => splayed.includes(c.colorOf(id)));
      if (eligible.length === 0) {
        c.revealZone(c.me, "hand");
        return;
      }
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_score_splayed_color", cards: eligible, min: 1, max: 1 })[0];
      if (picked) {
        c.reveal(c.me, picked, "hand");
        c.score(c.me, picked, "hand");
      }
    },
    // Optional splay purple in another color's direction, or splay another color in purple's direction.
    (c) => {
      const entries: Array<{ id: string; color: string; dir: Splay }> = [];
      const seen = new Set<string>();
      const add = (color: string, dir: Splay) => {
        const id = `${color}:${dir}`;
        if (!seen.has(id) && c.canSplay(c.me, color, dir)) {
          seen.add(id);
          entries.push({ id, color, dir });
        }
      };

      for (const color of c.colors()) {
        if (color === "purple") continue;
        const dir = c.pile(c.me, color).splay;
        if (dir !== "none") add("purple", dir);
      }
      const purpleDir = c.pile(c.me, "purple").splay;
      if (purpleDir !== "none") {
        for (const color of c.colors()) {
          if (color !== "purple") add(color, purpleDir);
        }
      }
      if (entries.length === 0) return;
      const [picked] = c.chooseOptions({
        prompt: "splay_match",
        options: entries.map((e) => ({ id: e.id })),
        min: 0,
        max: 1,
      });
      const entry = entries.find((e) => e.id === picked);
      if (entry) c.splay(c.me, entry.color, entry.dir);
    },
  ],
};
