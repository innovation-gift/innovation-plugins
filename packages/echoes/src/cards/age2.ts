import {
  chooseCardValue,
  confirm,
  distinctValues,
  drawMany,
  maybeSplay,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, PileRef, Seat } from "@innovation/engine";
import { EZ } from "../model.ts";
import {
  achieveHighestJunkIfEligible,
  drawAndForeshadow,
  forecastCards,
  forecastRemaining,
  hasCardsInAgeDecks,
  tuckAllInChosenOrder,
} from "./helpers.ts";

export const age2: Record<string, CardEffect[]> = {
  E016: [
    // Demand: transfer an expansion card from hand to activator's score pile.
    (c) => {
      const exp = c.hand(c.me).filter((id) => c.setOf(id) !== "base");
      if (exp.length === 0) return;
      const picked =
        exp.length === 1
          ? exp[0]
          : c.chooseCards({ prompt: "transfer_expansion", cards: exp, min: 1, max: 1 })[0];
      if (picked && c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
    // Transfer a card from hand to any opponent's board.
    (c) => {
      const hand = c.hand(c.me);
      const opps = c.opponents(c.me);
      if (hand.length === 0 || opps.length === 0) return;
      const picked =
        hand.length === 1
          ? hand[0]
          : c.chooseCards({ prompt: "transfer_to_board", cards: hand, min: 1, max: 1 })[0];
      if (!picked) return;
      const target =
        opps.length === 1
          ? opps[0]!
          : c.chooseOptions({
              prompt: "transfer_target",
              options: opps.map((id) => ({ id })),
              min: 1,
              max: 1,
            })[0];
      if (target) {
        c.transfer({ from: c.me, to: target, card: picked, source: "hand", dest: "board_top" });
      }
    },
  ],

  E017: [
    // Echo: optional draw-and-foreshadow 2 or 3.
    (c) => {
      if (forecastRemaining(c, c.me) === 0) return;
      const [picked] = c.chooseOptions({
        prompt: "echo_foreshadow_age",
        options: [{ id: "2" }, { id: "3" }],
        min: 0,
        max: 1,
      });
      if (picked) drawAndForeshadow(c, c.me, Number(picked));
    },
    // Demand: transfer top card without castle or factory to activator's board; if moved, draw and meld 2.
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "castle") && !c.hasIcon(id, "factory"));
      if (eligible.length === 0) return;
      const picked =
        eligible.length === 1
          ? eligible[0]
          : c.chooseCards({ prompt: "transfer_top", cards: eligible, min: 1, max: 1 })[0];
      if (picked && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
        c.drawAndMeld(c.me, 2);
      }
    },
  ],

  E018: [
    // Echo: tuck hand cards sharing one chosen value.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const val = chooseCardValue(c, distinctValues(c, hand), { prompt: "echo_tuck_value" });
      if (val === null) return;
      const matching = c.hand(c.me).filter((id) => c.value(id) === val);
      tuckAllInChosenOrder(c, c.me, matching, "hand", { prompt: "echo_tuck_order" });
    },
    // Optional splay any one color left.
    (c) => {
      maybeSplay(c, "any", "left", { prompt: "splay_left" });
    },
    // Optional junk deck 2; if junked, achieve highest card in junk if eligible.
    (c) => {
      if (!hasCardsInAgeDecks(c, 2)) return;
      if (!confirm(c, "junk_deck_2")) return;
      if (c.junkDeck(2) > 0) {
        achieveHighestJunkIfEligible(c, c.me, "achieve_junk");
      }
    },
  ],

  E019: [
    // Draw matching a visible board bonus (if any).
    (c) => {
      const bonus = chooseCardValue(c, c.visibleBonuses(c.me), { prompt: "choose_bonus" });
      if (bonus !== null) c.draw(c.me, bonus);
    },
    // Tuck a card from hand; if foreseen, tuck all cards from every deck of that value (top-to-bottom).
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked =
        hand.length === 1
          ? hand[0]
          : c.chooseCards({ prompt: "tuck_hand", cards: hand, min: 1, max: 1 })[0];
      if (!picked) return;
      const tuckedValue = c.value(picked);
      if (!c.tuck(c.me, picked, "hand")) return;
      if (!c.isForeseen) return;

      const decks = c.query<PileRef[]>("base.decksForAge", { age: tuckedValue });
      for (const deck of decks) {
        const cards = [...c.pileOf(deck).cards].reverse();
        for (const id of cards) {
          c.tuck(c.me, id, deck);
        }
      }
    },
  ],

  E020: [
    // Echo: score an expansion card from hand.
    (c) => {
      const exp = c.hand(c.me).filter((id) => c.setOf(id) !== "base");
      if (exp.length === 0) return;
      const picked =
        exp.length === 1
          ? exp[0]
          : c.chooseCards({ prompt: "echo_score_expansion", cards: exp, min: 1, max: 1 })[0];
      if (picked) c.score(c.me, picked, "hand");
    },
    // Draw and foreshadow value three higher than lowest non-green top card (0 if none -> 3).
    (c) => {
      const nonGreen = c
        .topCards(c.me)
        .filter((t) => t.color !== "green")
        .map((t) => c.value(t.card));
      const lowestNonGreenTop = nonGreen.length > 0 ? Math.min(...nonGreen) : 0;
      drawAndForeshadow(c, c.me, lowestNonGreenTop + 3);
    },
    // Junk all decks for chosen age 2 or 3.
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_junk_deck",
        options: [{ id: "2" }, { id: "3" }],
        min: 1,
        max: 1,
      });
      if (picked) c.junkDeck(Number(picked));
    },
  ],

  E021: [
    // Echo: score bottom yellow card.
    (c) => {
      const yellow = c.pile(c.me, "yellow").cards;
      if (yellow.length > 0) c.score(c.me, yellow[0]!, "board_bottom");
    },
    // Optionally choose up to 2 hand cards; for each, meld or score it.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const chosen = c.chooseCards({
        prompt: "choose_up_to_2",
        cards: hand,
        min: 0,
        max: Math.min(2, hand.length),
        ordered: hand.length > 1,
      });
      for (const id of chosen) {
        if (!c.hand(c.me).includes(id)) continue;
        const [mode] = c.chooseOptions({
          prompt: "meld_or_score",
          options: [{ id: "meld" }, { id: "score" }],
          min: 1,
          max: 1,
        });
        if (mode === "meld") c.meld(c.me, id, "hand");
        else if (mode === "score") c.score(c.me, id, "hand");
      }
    },
    // If Paper (B031) is a top card on any active player's board, score it.
    (c) => {
      for (const seat of c.activePlayers()) {
        if (c.topCards(seat).some((t) => t.card === "B031")) {
          c.score(c.me, "B031", "board_top", seat);
          break;
        }
      }
    },
  ],

  E022: [
    // Echo: draw two 2s.
    (c) => {
      drawMany(c, c.me, 2, 2);
    },
    // Optionally return any number of hand cards; for every two of matching value returned, draw value + 1.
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
      const counts = new Map<number, number>();
      for (const id of chosen) {
        const val = c.value(id);
        if (c.returnCard(c.me, id, "hand")) {
          counts.set(val, (counts.get(val) ?? 0) + 1);
        }
      }
      const vals = [...counts.keys()].sort((a, b) => a - b);
      for (const val of vals) {
        const pairs = Math.floor((counts.get(val) ?? 0) / 2);
        if (pairs > 0) drawMany(c, c.me, val + 1, pairs);
      }
    },
  ],

  E023: [
    // Echo: branch draw(3) vs drawAndForeshadow(4).
    (c) => {
      const [mode] = c.chooseOptions({
        prompt: "echo_choose_mode",
        options: [{ id: "draw_3" }, { id: "foreshadow_4" }],
        min: 1,
        max: 1,
      });
      if (mode === "draw_3") c.draw(c.me, 3);
      else if (mode === "foreshadow_4") drawAndForeshadow(c, c.me, 4);
    },
    // Draw matching any active board bonus; foreseen clears pool at that value.
    (c) => {
      const bonuses: number[] = [];
      for (const seat of c.activePlayers()) {
        bonuses.push(...c.visibleBonuses(seat));
      }
      const bonus = chooseCardValue(c, bonuses, { prompt: "choose_bonus" });
      if (bonus === null) return;
      const drawn = c.draw(c.me, bonus);
      if (drawn !== null && c.isForeseen) {
        while (c.junkAchievement(bonus)) {
          // Clear all standard achievements stacked in this age pool (e.g. via E040).
        }
      }
    },
  ],

  E024: [
    // Foreshadow 3; optional same-color hand tuck -> meld drawn; foreseen melds opponents' color piles.
    (c) => {
      const drawn = drawAndForeshadow(c, c.me, 3);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const matching = c.hand(c.me).filter((id) => id !== drawn && c.colorOf(id) === color);
      if (matching.length === 0) return;
      const [toTuck] = c.chooseCards({ prompt: "tuck_matching_color", cards: matching, min: 0, max: 1 });
      if (!toTuck || !c.tuck(c.me, toTuck, "hand")) return;

      let melded = false;
      if (forecastCards(c, c.me).includes(drawn)) {
        melded = c.meld(c.me, drawn, EZ.forecast(c.me));
      } else if (c.hand(c.me).includes(drawn)) {
        melded = c.meld(c.me, drawn, "hand");
      }
      if (!melded || !c.isForeseen) return;

      const entries: Array<{ owner: Seat; card: CardId }> = [];
      for (const opp of c.opponents(c.me)) {
        for (const id of c.pile(opp, color).cards) {
          entries.push({ owner: opp, card: id });
        }
      }
      if (entries.length === 0) return;
      const allIds = entries.map((e) => e.card);
      const ownerOf = new Map(entries.map((e) => [e.card, e.owner]));
      const ordered =
        allIds.length === 1
          ? allIds
          : c.chooseCards({
              prompt: "meld_other_boards",
              cards: allIds,
              min: allIds.length,
              max: allIds.length,
              ordered: true,
            });
      for (const id of ordered) {
        const owner = ownerOf.get(id);
        if (owner !== undefined) c.meld(c.me, id, "board_any", owner);
      }
    },
  ],

  E025: [
    // Meld a card from hand (0 if empty), then always draw and foreshadow equal value (0 clamps to 1).
    (c) => {
      let meldedValue = 0;
      const hand = c.hand(c.me);
      if (hand.length > 0) {
        const picked =
          hand.length === 1
            ? hand[0]
            : c.chooseCards({ prompt: "meld_hand", cards: hand, min: 1, max: 1 })[0];
        if (picked && c.meld(c.me, picked, "hand")) {
          meldedValue = c.value(picked);
        }
      }
      drawAndForeshadow(c, c.me, meldedValue);
    },
    // Foreseen: draw and foreshadow value equal to number of colors on your board (0 clamps to 1).
    (c) => {
      if (!c.isForeseen) return;
      drawAndForeshadow(c, c.me, c.topCards(c.me).length);
    },
  ],
};
