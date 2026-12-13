import {
  chooseColor,
  confirm,
  distinctValues,
  drawAndTuckMany,
  extremeCards,
  maybeSplay,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { EZ } from "../model.js";
import { drawAndForeshadow, forecastCards, isEligibleToAchieve } from "./helpers.js";

export const age6: Record<string, CardEffect[]> = {
  E056: [
    // Echo: score your lowest top card.
    (c) => {
      const lowest = extremeCards(
        c,
        c.topCards(c.me).map((t) => t.card),
        "lowest",
      );
      if (lowest.length === 0) return;
      const picked =
        lowest.length === 1
          ? lowest[0]
          : c.chooseCards({ prompt: "echo_score_lowest_top", cards: lowest, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "board_top");
    },
    // Optional: return 2 distinct-value score cards -> draw & tuck three 6s.
    (c) => {
      const score = c.scorePile(c.me);
      if (distinctValues(c, score).length < 2) return;
      if (!confirm(c, "return_two_diff_score")) return;

      const [first] = c.chooseCards({ prompt: "return_first_score", cards: score, min: 1, max: 1 });
      if (!first) return;
      const firstVal = c.value(first);
      const secondCandidates = score.filter((id) => id !== first && c.value(id) !== firstVal);
      if (secondCandidates.length === 0) return;
      const second =
        secondCandidates.length === 1
          ? secondCandidates[0]
          : c.chooseCards({ prompt: "return_second_score", cards: secondCandidates, min: 1, max: 1 })[0];
      if (!second) return;

      let returned = 0;
      if (c.returnCard(c.me, first, "score")) returned++;
      if (c.returnCard(c.me, second, "score")) returned++;
      if (returned === 2) {
        drawAndTuckMany(c, c.me, 6, 3);
      }
    },
    // If you have at least five hex icons on your board in one color, claim Heritage.
    (c) => {
      if (c.colors().some((color) => c.countVisibleSlotIcon(c.me, color, "hex") >= 5)) {
        c.claimSpecial(c.me, "echoes-heritage");
      }
    },
  ],

  E057: [
    // Demand: draw and tuck a 6; transfer top 2 of its color to activator's score; score bottom of its color on activator's board.
    (c) => {
      const tucked = c.drawAndTuck(c.me, 6);
      if (tucked === null) return;
      const color = c.colorOf(tucked);
      for (let i = 0; i < 2; i++) {
        const top = c.topCard(c.me, color);
        if (top === null) break;
        if (c.transfer({ from: c.me, to: c.activator, card: top, source: "board_top", dest: "score" })) {
          c.markDemandTransferred();
        }
      }
      const actPile = c.pile(c.activator, color).cards;
      const bottom = actPile[0];
      if (bottom !== undefined) {
        c.score(c.me, bottom, "board_bottom", c.activator);
      }
    },
  ],

  E058: [
    // Echo: draw and tuck a 6, recording its color per seat in scopeData.
    (c) => {
      const tucked = c.drawAndTuck(c.me, 6);
      if (tucked !== null) {
        c.setScopeData(`e058:color:${c.me}`, c.colorOf(tucked));
      }
    },
    // Score top two non-bottom cards of last tucked color; if none, draw and tuck a 6 and repeat (bounded).
    (c) => {
      const key = `e058:color:${c.me}`;
      for (let iter = 0; iter < 120; iter++) {
        const lastColor = c.scopeData<string>(key);
        if (lastColor) {
          const cards = c.pile(c.me, lastColor).cards;
          if (cards.length >= 2) {
            const toScore = Math.min(2, cards.length - 1);
            for (let i = 0; i < toScore; i++) {
              const cur = c.pile(c.me, lastColor).cards;
              if (cur.length < 2) break;
              c.score(c.me, cur[cur.length - 1]!, "board_top");
            }
            return;
          }
        }
        const tucked = c.drawAndTuck(c.me, 6);
        if (tucked === null) return;
        c.setScopeData(key, c.colorOf(tucked));
      }
    },
    // Optional splay blue right.
    (c) => {
      maybeSplay(c, ["blue"], "right", { prompt: "splay_blue_right" });
    },
  ],

  E059: [
    // Echo: score an odd-valued card from your hand.
    (c) => {
      const odd = c.hand(c.me).filter((id) => c.value(id) % 2 === 1);
      if (odd.length === 0) return;
      const picked =
        odd.length === 1
          ? odd[0]
          : c.chooseCards({ prompt: "echo_score_odd_hand", cards: odd, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "hand");
    },
    // Demand: return all odd-valued cards in hand, tracking highest returned value, then draw a 6.
    (c) => {
      const odd = c.hand(c.me).filter((id) => c.value(id) % 2 === 1);
      const returned = returnAllInChosenOrder(c, c.me, odd, "hand", { prompt: "return_odd_hand" });
      if (returned.length > 0) {
        c.markDemandReturned();
        const prev = c.scopeData<number>("e059:maxReturned") ?? 0;
        const best = Math.max(prev, ...returned.map((id) => c.value(id)));
        c.setScopeData("e059:maxReturned", best);
      }
      c.draw(c.me, 6);
    },
    // Draw (maxReturned + 1) when demand returned any card.
    (c) => {
      const maxReturned = c.scopeData<number>("e059:maxReturned") ?? 0;
      if (maxReturned > 0) c.draw(c.me, maxReturned + 1);
    },
    // Optional splay red right.
    (c) => {
      maybeSplay(c, ["red"], "right", { prompt: "splay_red_right" });
    },
  ],

  E060: [
    // Echo: draw and score a 7.
    (c) => {
      c.drawAndScore(c.me, 7);
    },
    // Optional achieve eligible opponent top matching one of their achievement values -> transfer top green to them; else draw & meld 7.
    (c) => {
      const targets: Array<{ opp: Seat; card: CardId }> = [];
      for (const opp of c.opponents(c.me)) {
        const oppAchAges = new Set(c.achievements(opp).standardAges);
        if (oppAchAges.size === 0) continue;
        for (const t of c.topCards(opp)) {
          const val = c.cardValue(t.card, true);
          if (oppAchAges.has(val) && isEligibleToAchieve(c, c.me, val)) {
            targets.push({ opp, card: t.card });
          }
        }
      }

      if (targets.length > 0) {
        const [picked] = c.chooseCards({
          prompt: "achieve_opp_top",
          cards: targets.map((t) => t.card),
          min: 0,
          max: 1,
        });
        if (picked) {
          const match = targets.find((t) => t.card === picked);
          if (match && c.achieveCard(c.me, match.card, "board_top", match.opp)) {
            c.transferTopCard(c.me, match.opp, "green", "board_top");
            return;
          }
        }
      }

      c.drawAndMeld(c.me, 7);
    },
  ],

  E061: [
    // Demand: draw and reveal a 6; blue/yellow -> transfer entire hand to activator hand; red/green -> transfer 2 score cards to activator score.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 6);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      if (color === "blue" || color === "yellow") {
        for (const id of [...c.hand(c.me)]) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
            c.markDemandTransferred();
          }
        }
      } else if (color === "red" || color === "green") {
        const score = c.scorePile(c.me);
        if (score.length === 0) return;
        const count = Math.min(2, score.length);
        const chosen =
          score.length <= count
            ? [...score]
            : c.chooseCards({ prompt: "transfer_two_score", cards: score, min: count, max: count });
        for (const id of chosen) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "score", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
    },
  ],

  E062: [
    // Echo: return a card from your forecast.
    (c) => {
      const fc = forecastCards(c, c.me);
      if (fc.length === 0) return;
      const picked =
        fc.length === 1
          ? fc[0]
          : c.chooseCards({ prompt: "echo_return_forecast", cards: fc, min: 1, max: 1 })[0];
      if (picked) c.returnCard(c.me, picked, EZ.forecast(c.me));
    },
    // Draw and foreshadow a 7; if foreseen, draw and foreshadow lowest available standard achievement value.
    (c) => {
      drawAndForeshadow(c, c.me, 7);
      if (c.isForeseen) {
        const available = c.availableAchievementAges();
        if (available.length > 0) drawAndForeshadow(c, c.me, available[0]!);
      }
    },
    // Optional splay green right -> mandatory splay any eligible color up.
    (c) => {
      if (!maybeSplay(c, ["green"], "right", { prompt: "splay_green_right" })) return;
      const eligible = c.colors().filter((col) => c.canSplay(c.me, col, "up"));
      const picked = chooseColor(c, eligible, { prompt: "splay_any_up" });
      if (picked) c.splay(c.me, picked, "up");
    },
  ],

  E063: [
    // Echo: meld blue or yellow hand card (reveal hand on miss).
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const eligible = hand.filter((id) => c.colorOf(id) === "blue" || c.colorOf(id) === "yellow");
      if (eligible.length === 0) {
        c.revealZone(c.me, "hand");
        return;
      }
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "echo_meld_blue_yellow", cards: eligible, min: 1, max: 1 })[0];
      if (picked && c.meld(c.me, picked, "hand") && c.colorOf(picked) === "blue") {
        c.setScopeData(`e063:blue:${c.me}`, true);
      }
    },
    // Draw a 7; if echo melded blue, draw 8 (and if foreseen, also draw 9).
    (c) => {
      c.draw(c.me, 7);
      if (c.scopeData<boolean>(`e063:blue:${c.me}`) === true) {
        c.draw(c.me, 8);
        if (c.isForeseen) c.draw(c.me, 9);
      }
    },
    // Optional splay yellow right.
    (c) => {
      maybeSplay(c, ["yellow"], "right", { prompt: "splay_yellow_right" });
    },
  ],

  E064: [
    // Demand: return 2 score cards (or all if foreseen).
    (c) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      if (c.isForeseen || score.length <= 2) {
        const moved = returnAllInChosenOrder(c, c.me, score, "score", { prompt: "return_score_all" });
        if (moved.length > 0) c.markDemandReturned();
        return;
      }
      const chosen = c.chooseCards({ prompt: "return_two_score", cards: score, min: 2, max: 2, ordered: true });
      let returned = 0;
      for (const id of chosen) {
        if (c.returnCard(c.me, id, "score")) returned++;
      }
      if (returned > 0) c.markDemandReturned();
    },
    // Score one matching-value hand card per distinct score-pile value.
    (c) => {
      for (const val of distinctValues(c, c.scorePile(c.me))) {
        const matching = c.hand(c.me).filter((id) => c.value(id) === val);
        if (matching.length === 0) continue;
        const picked =
          matching.length === 1
            ? matching[0]
            : c.chooseCards({ prompt: "score_matching_hand", cards: matching, min: 1, max: 1 })[0];
        if (picked) c.score(c.me, picked, "hand");
      }
    },
  ],

  E065: [
    // Draw and meld a 7; optional splay its color right.
    (c) => {
      const melded = c.drawAndMeld(c.me, 7);
      if (melded !== null) {
        maybeSplay(c, [c.colorOf(melded)], "right", { prompt: "splay_melded_right" });
      }
    },
    // Junk available standard achievement matching bulb count; if foreseen, junk all lower available standard achievements.
    (c) => {
      const bulbs = c.iconCount(c.me, "bulb");
      if (c.availableAchievementAges().includes(bulbs)) {
        c.junkAchievement(bulbs);
      }
      if (c.isForeseen) {
        for (const age of c.availableAchievementAges()) {
          if (age >= bulbs) continue;
          for (let guard = 0; guard < 120 && c.availableAchievementAges().includes(age); guard++) {
            if (!c.junkAchievement(age)) break;
          }
        }
      }
    },
  ],
};
