import {
  chooseCardValue,
  drawAndScoreMany,
  extremeCards,
  returnAllInChosenOrder,
  uniqueLeader,
  valueOptions,
  Z,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import {
  boardValue,
  claimAvailableAchievement,
  decksForAge,
  findTopCardOnAnyBoard,
  junkAvailableAchievement,
  pickCard,
  scorePileValue,
} from "./helpers.ts";

export const age8: Record<string, CardEffect[]> = {
  // A076
  A076: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 8);
      if (drawn === null) return;
      const cards = [...c.pile(c.me, c.colorOf(drawn)).cards];
      const returned = returnAllInChosenOrder(c, c.me, cards, "board_any", { prompt: "return_color" });
      if (returned.length > 0) c.markDemandReturned();
    },
  ],

  // A077 (zero-effect; face-up 11 / face-down 8)
  A077: [],

  // A078
  A078: [
    (c) => {
      const [picked] = c.chooseOptions({
        prompt: "choose_value",
        options: valueOptions(1, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (picked === undefined) return;
      const val = Number(picked);
      for (const { color, card } of c.topCards(c.me)) {
        if (boardValue(c, card) === val) c.splay(c.me, color, "up");
      }
      for (const seat of c.activePlayers()) {
        const matching = c.scorePile(seat).filter((id) => scorePileValue(c, id) === val);
        returnAllInChosenOrder(c, seat, matching, "score", { prompt: "return_score_val" });
      }
    },
  ],

  // A079
  A079: [
    (c) => {
      for (let iter = 0; iter < 64; iter++) {
        const drawn = c.draw(c.me, 8);
        if (drawn === null) break;
        if (c.colorOf(drawn) === "green") {
          const owner = findTopCardOnAnyBoard(c, "A079");
          if (owner !== null) {
            c.achieveCard(c.me, "A079", "board_top", owner);
          }
          break;
        }
        if (c.hasIcon(drawn, "clock")) {
          if (c.returnCard(c.me, drawn, "hand")) c.markDemandReturned();
          const top = c.topCard(c.me, c.colorOf(drawn));
          if (top !== null && c.hasIcon(top, "clock")) {
            if (c.achieveCard(c.activator, top, "board_top", c.me)) {
              c.markDemandTransferred();
            }
            continue;
          }
        }
        break;
      }
    },
  ],

  // A080
  A080: [
    (c) => {
      for (const color of c.colors()) {
        const pile = c.pile(c.me, color).cards;
        if (pile.length > 0) c.score(c.me, pile[0]!, "board_bottom");
      }
    },
    (c) => {
      for (let age = 1; age <= c.maxAge(); age++) {
        if (decksForAge(c, age).some((ref) => c.pileOf(ref).cards.length > 0)) {
          c.junkDeck(age);
          break;
        }
      }
    },
  ],

  // A081
  A081: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      let ok = false;
      let scored: CardId[] = [];
      if (picked !== null) {
        const val = scorePileValue(c, picked);
        if (c.returnCard(c.me, picked, "hand")) {
          scored = drawAndScoreMany(c, c.me, val, 3);
          if (scored.length === 3 && scored.every((id) => scorePileValue(c, id) === val)) {
            ok = true;
          }
        }
      }
      if (!ok && scored.length > 0) {
        const high = extremeCards(c, scored, "highest", false);
        if (high.length > 0) c.junkDeck(scorePileValue(c, high[0]!));
      }
    },
  ],

  // A082
  A082: [
    (c) => {
      const h = c.highestTop(c.me);
      const melded = c.drawAndMeld(c.me, h + 1);
      const junked = junkAvailableAchievement(c, undefined, false, "junk_std");
      if (junked === null && melded !== null) {
        const clocks = c.slotIcons(melded).filter((ic) => ic === "clock").length;
        if (clocks >= 3) c.win(c.me);
      }
    },
  ],

  // A083
  A083: [
    (c) => {
      for (let val = 8; val >= 1; val--) {
        const matching = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => boardValue(c, id) === val);
        const picked = pickCard(c, matching, { prompt: `junk_top_${val}` });
        if (picked !== null) c.junk(c.me, picked, "board_top");
      }
      let allPresent = true;
      for (let age = 1; age <= 8; age++) {
        if (c.pileOf(Z.junk(age)).cards.length === 0) {
          allPresent = false;
          break;
        }
      }
      if (allPresent) c.win(c.me);
    },
    (c) => {
      claimAvailableAchievement(c, { prompt: "claim_ach" });
    },
  ],

  // A084
  A084: [
    (c) => {
      const eights = c.hand(c.me).filter((id) => scorePileValue(c, id) === 8);
      const picked = pickCard(c, eights, { prompt: "meld_eight" });
      if (picked === null || !c.meld(c.me, picked, "hand")) return;
      if (!c.hasEffects(picked)) {
        c.win(c.me);
      } else {
        c.selfExecute(c.me, picked);
      }
    },
  ],

  // A085
  A085: [
    (c) => {
      const ages = [...new Set(c.achievements(c.me).standardAges)].sort((a, b) => a - b);
      const chosenAge = chooseCardValue(c, ages, { prompt: "return_std_ach_age" });
      if (chosenAge === null) return;
      const pile = Z.achievements(c.me, chosenAge);
      const cards = c.pileOf(pile).cards;
      const top = cards[cards.length - 1];
      if (top !== undefined && c.returnCard(c.me, top, pile)) {
        c.markDemandReturned();
      }
    },
    (c) => {
      for (;;) {
        const drawn = c.drawAndReveal(c.me, 8);
        if (drawn === null) break;
        const color = c.colorOf(drawn);
        const entries: Array<{ id: Seat; value: number; card: CardId }> = [];
        for (const seat of c.activePlayers()) {
          const top = c.topCard(seat, color);
          if (top !== null) entries.push({ id: seat, value: boardValue(c, top), card: top });
        }
        const leader = uniqueLeader(entries, "max");
        if (leader === null) break;
        const entry = entries.find((e) => e.id === leader)!;
        if (!c.achieveCard(leader, entry.card, "board_top", leader)) break;
      }
    },
  ],
};
