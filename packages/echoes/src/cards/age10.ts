import {
  chooseCardValue,
  chooseColor,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  valueOptions,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { EZ } from "../model.js";
import {
  chooseCoreIcon,
  claimAvailableStandardAchievement,
  drawAndForeshadow,
  forecastCards,
  forecastRemaining,
  foreshadow,
  isEligibleToAchieve,
  isEligibleToAchieveWithMultiplier,
  meldAllInChosenOrder,
} from "./helpers.js";

export const age10: Record<string, CardEffect[]> = {
  E096: [
    // Demand: transfer all hand cards to activator hand + draw a 9.
    (c) => {
      for (const id of [...c.hand(c.me)]) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
        }
      }
      c.draw(c.me, 9);
    },
    // Meld all 9s in hand; if not foreseen, return all other hand cards and draw three 9s.
    (c) => {
      const nines = c.hand(c.me).filter((id) => c.value(id) === 9);
      meldAllInChosenOrder(c, c.me, nines, "hand", { prompt: "meld_all_9s" });
      if (!c.isForeseen) {
        returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_other_hand" });
        drawMany(c, c.me, 9, 3);
      }
    },
  ],

  E097: [
    // Echo: score non-red top board card.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "red")
        .map((t) => t.card);
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_score_non_red_top", cards: eligible, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "board_top");
    },
    // Demand: pick core icon; move top cards lacking it to activator score.
    (c) => {
      const icon = chooseCoreIcon(c, { prompt: "choose_icon" });
      if (!icon) return;
      for (const t of c.topCards(c.me)) {
        if (!c.hasIcon(t.card, icon)) {
          if (c.transfer({ from: c.me, to: c.activator, card: t.card, source: "board_top", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
    },
    // If strictly fewer factory, crown, AND castle than every opponent, win.
    (c) => {
      const opps = c.opponents(c.me);
      if (opps.length === 0) return;
      const myFactory = c.iconCount(c.me, "factory");
      const myCrown = c.iconCount(c.me, "crown");
      const myCastle = c.iconCount(c.me, "castle");
      const fewerThanAll = opps.every(
        (opp) =>
          myFactory < c.iconCount(opp, "factory") &&
          myCrown < c.iconCount(opp, "crown") &&
          myCastle < c.iconCount(opp, "castle"),
      );
      if (fewerThanAll) c.win(c.me);
    },
  ],

  E098: [
    // Echo: draw and foreshadow an 11.
    (c) => {
      drawAndForeshadow(c, c.me, 11);
    },
    // Draw 10 once per clock-bearing board color.
    (c) => {
      drawMany(c, c.me, 10, c.countColorsWithIcon(c.me, "clock"));
    },
    // Optional splay green up.
    (c) => {
      maybeSplay(c, ["green"], "up", { prompt: "splay_green_up" });
    },
    // Optional tuck any number of hand cards with clock, then splay up each color tucked into after all tucks finish.
    (c) => {
      const eligible = c.hand(c.me).filter((id) => c.hasIcon(id, "clock"));
      if (eligible.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "tuck_clock_hand",
        cards: eligible,
        min: 0,
        max: eligible.length,
        ordered: true,
      });
      if (chosen.length === 0) return;
      const tuckedColors = new Set<string>();
      for (const id of chosen) {
        if (c.tuck(c.me, id, "hand")) tuckedColors.add(c.colorOf(id));
      }
      for (const col of c.colors()) {
        if (tuckedColors.has(col) && c.canSplay(c.me, col, "up")) {
          c.splay(c.me, col, "up");
        }
      }
    },
  ],

  E099: [
    // Echo: draw and score a 10.
    (c) => {
      c.drawAndScore(c.me, 10);
    },
    // Draw & score chosen visible bonus value (if any).
    (c) => {
      const val = chooseCardValue(c, c.visibleBonuses(c.me), { prompt: "choose_bonus_value" });
      if (val !== null) c.drawAndScore(c.me, val);
    },
    // Return any number of hand cards; for each returned, claim 2 eligible available standard achievements.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "return_any_hand",
        cards: hand,
        min: 0,
        max: hand.length,
        ordered: true,
      });
      let returned = 0;
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "hand")) returned++;
      }
      const totalClaims = returned * 2;
      for (let i = 0; i < totalClaims; i++) {
        const eligibleAges = c.availableAchievementAges().filter((age) => isEligibleToAchieve(c, c.me, age));
        if (eligibleAges.length === 0) break;
        const age = chooseCardValue(c, eligibleAges, { prompt: "claim_eligible_achievement" });
        if (age === null) break;
        if (!claimAvailableStandardAchievement(c, c.me, age)) break;
      }
    },
  ],

  E100: [
    // Demand: return all cards from your forecast.
    (c) => {
      const moved = returnAllInChosenOrder(c, c.me, forecastCards(c, c.me), EZ.forecast(c.me), {
        prompt: "return_all_forecast",
      });
      if (moved.length > 0) c.markDemandReturned();
    },
    // Optional splay yellow up.
    (c) => {
      maybeSplay(c, ["yellow"], "up", { prompt: "splay_yellow_up" });
    },
    // Draw three 11; if foreseen, foreshadow them.
    (c) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 3; i++) {
        const d = c.draw(c.me, 11);
        if (d !== null) drawn.push(d);
      }
      if (!c.isForeseen) return;
      const inHand = drawn.filter((id) => c.hand(c.me).includes(id));
      const cap = forecastRemaining(c, c.me);
      if (inHand.length === 0 || cap === 0) return;
      const toForeshadow =
        inHand.length <= cap
          ? inHand
          : c.chooseCards({ prompt: "foreshadow_drawn_11s", cards: inHand, min: cap, max: cap });
      for (const id of toForeshadow) foreshadow(c, c.me, id, "hand");
    },
  ],

  E101: [
    // Demand: return score card matching each visible bonus value (with multiplicity); reveal score on shortfall.
    (c) => {
      const bonuses = c.visibleBonuses(c.me);
      if (bonuses.length === 0) return;
      const needByVal = new Map<number, number>();
      for (const b of bonuses) needByVal.set(b, (needByVal.get(b) ?? 0) + 1);
      let needsReveal = false;
      for (const [val, need] of [...needByVal.entries()].sort((a, b) => a[0] - b[0])) {
        const matching = c.scorePile(c.me).filter((id) => c.value(id) === val);
        if (matching.length < need) needsReveal = true;
        if (matching.length === 0) continue;
        const count = Math.min(need, matching.length);
        if (matching.length <= count) {
          const moved = returnAllInChosenOrder(c, c.me, matching, "score", { prompt: "return_bonus_score_all" });
          if (moved.length > 0) c.markDemandReturned();
        } else {
          const chosen = c.chooseCards({
            prompt: "return_bonus_score",
            cards: matching,
            min: count,
            max: count,
            ordered: true,
          });
          let returned = 0;
          for (const id of chosen) {
            if (c.returnCard(c.me, id, "score")) returned++;
          }
          if (returned > 0) c.markDemandReturned();
        }
      }
      if (needsReveal && c.scorePile(c.me).length > 0) {
        c.revealZone(c.me, "score");
      }
    },
    // Optional splay any one color up; if foreseen, splay all colors up.
    (c) => {
      if (c.isForeseen) {
        for (const col of c.colors()) {
          if (c.canSplay(c.me, col, "up")) c.splay(c.me, col, "up");
        }
      } else {
        maybeSplay(c, "any", "up", { prompt: "splay_any_up" });
      }
    },
  ],

  E102: [
    // Claim eligible available standard achievement with 2x score eligibility; repeat if claimed & foreseen (bounded).
    (c) => {
      for (let iter = 0; iter < 20; iter++) {
        const eligibleAges = c
          .availableAchievementAges()
          .filter((age) => isEligibleToAchieveWithMultiplier(c, c.me, age, 2));
        if (eligibleAges.length === 0) break;
        const age = chooseCardValue(c, eligibleAges, { prompt: "claim_achievement_double_score" });
        if (age === null) break;
        const claimed = claimAvailableStandardAchievement(c, c.me, age);
        if (!(claimed && c.isForeseen)) break;
      }
    },
  ],

  E103: [
    // Echo: draw an 11.
    (c) => {
      c.draw(c.me, 11);
    },
    // Optional draw & score any value; transfer bottom red to hand; win if hand values multiset === score values multiset.
    (c) => {
      const [valStr] = c.chooseOptions({
        prompt: "draw_score_optional",
        options: valueOptions(1, c.maxAge()),
        min: 0,
        max: 1,
      });
      if (valStr) c.drawAndScore(c.me, Number(valStr));

      const bottomRed = c.pile(c.me, "red").cards[0];
      if (bottomRed !== undefined) {
        c.transfer({ from: c.me, to: c.me, card: bottomRed, source: "board_bottom", dest: "hand" });
      }

      const handVals = c
        .hand(c.me)
        .map((id) => c.value(id))
        .sort((a, b) => a - b);
      const scoreVals = c
        .scorePile(c.me)
        .map((id) => c.value(id))
        .sort((a, b) => a - b);
      if (handVals.length === scoreVals.length && handVals.every((v, idx) => v === scoreVals[idx])) {
        c.win(c.me);
      }
    },
  ],

  E104: [
    // Echo: meld a card from your score pile.
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const picked =
        score.length === 1
          ? score[0]
          : c.chooseCards({ prompt: "echo_meld_score", cards: score, min: 1, max: 1 })[0];
      if (picked) c.meld(c.me, picked, "score");
    },
    // Optional score bottom 1 or 2 cards of one color; win if all 5 colors have identical visibleCardCount > 0.
    (c) => {
      const nonEmptyColors = c.colors().filter((col) => c.pile(c.me, col).cards.length > 0);
      if (nonEmptyColors.length > 0) {
        const chosenColor = chooseColor(c, nonEmptyColors, { prompt: "score_bottom_color", optional: true });
        if (chosenColor) {
          let count = 1;
          if (c.pile(c.me, chosenColor).cards.length >= 2) {
            const [countStr] = c.chooseOptions({
              prompt: "score_bottom_count",
              options: [{ id: "1" }, { id: "2" }],
              min: 1,
              max: 1,
            });
            if (countStr === "2") count = 2;
          }
          for (let i = 0; i < count; i++) {
            const bottom = c.pile(c.me, chosenColor).cards[0];
            if (bottom === undefined) break;
            c.score(c.me, bottom, "board_bottom");
          }
        }
      }

      const counts = c.colors().map((col) => c.visibleCardCount(c.me, col));
      const first = counts[0] ?? 0;
      if (first > 0 && counts.every((n) => n === first)) {
        c.win(c.me);
      }
    },
    // Draw and meld a 10.
    (c) => {
      c.drawAndMeld(c.me, 10);
    },
  ],

  E105: [
    // Echo: optional hand tuck (any count, chosen order).
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "echo_tuck_hand",
        cards: hand,
        min: 0,
        max: hand.length,
        ordered: true,
      });
      for (const id of chosen) c.tuck(c.me, id, "hand");
    },
    // Draw & meld chosen value; 9 distinct visible bonuses wins, else selfExecute.
    (c) => {
      const [valStr] = c.chooseOptions({
        prompt: "choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (!valStr) return;
      const melded = c.drawAndMeld(c.me, Number(valStr));
      if (new Set(c.visibleBonuses(c.me)).size === 9) {
        c.win(c.me);
        return;
      }
      if (melded !== null) c.selfExecute(c.me, melded);
    },
  ],
};
