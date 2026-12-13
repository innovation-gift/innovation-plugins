import {
  chooseColor,
  returnAllInChosenOrder,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  boardValue,
  claimAvailableAchievement,
  junkAvailableAchievement,
  pickCard,
  scorePileValue,
} from "./helpers.js";

export const age3: Record<string, CardEffect[]> = {
  // A026
  A026: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter(({ color, card }) => {
          const actTop = c.topCard(c.activator, color);
          const actVal = actTop !== null ? boardValue(c, actTop) : 0;
          return boardValue(c, card) > actVal;
        })
        .map((t) => t.card);
      const picked = pickCard(c, eligible, { prompt: "transfer_higher" });
      if (picked !== null && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
  ],

  // A027
  A027: [
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      const picked = pickCard(c, tops, { prompt: "choose_top" });
      if (picked === null) return;
      const color = c.colorOf(picked);
      const cards = [...c.pile(c.me, color).cards];
      let moved = false;
      for (const id of cards) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_any", dest: "score" })) {
          moved = true;
        }
      }
      if (moved) c.markDemandTransferred();
    },
  ],

  // A028
  A028: [
    (c) => {
      const hand = c.revealZone(c.me, "hand");
      if (hand.length === 0) return;
      const picked = pickCard(c, hand, { seat: c.activator, prompt: "choose_revealed" });
      if (picked === null) return;
      if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "board_top" })) {
        c.markDemandTransferred();
        c.junkDeck(boardValue(c, picked));
      }
    },
  ],

  // A029
  A029: [
    (c) => {
      for (;;) {
        const drawn = c.drawAndReveal(c.me, 4);
        if (drawn === null) break;
        const color = c.colorOf(drawn);
        if (color === "yellow") {
          c.tuck(c.me, drawn, "hand");
          break;
        }
        if (color === "purple") {
          c.score(c.me, drawn, "hand");
          break;
        }
      }
    },
  ],

  // A030
  A030: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      if (picked === null) return;
      const count = scorePileValue(c, picked);
      if (!c.returnCard(c.me, picked, "hand")) return;
      const hand = c.hand(c.me);
      const toTake = Math.min(count, hand.length);
      let totalVal = 0;
      if (toTake > 0) {
        const chosen =
          hand.length <= toTake
            ? [...hand]
            : c.chooseCards({ prompt: "score_hand", cards: hand, min: toTake, max: toTake });
        for (const id of chosen) {
          if (c.score(c.me, id, "hand")) totalVal += scorePileValue(c, id);
        }
      }
      if (totalVal > 0) c.junkDeck(totalVal);
    },
  ],

  // A031
  A031: [
    (c) => {
      const unsplayed = c
        .colors()
        .filter((color) => c.pile(c.me, color).splay === "none" && c.canSplay(c.me, color, "right"));
      const color = chooseColor(c, unsplayed, { prompt: "splay_unsplayed_right" });
      let count = 0;
      if (color !== null && c.splay(c.me, color, "right")) {
        count = c.pile(c.me, color).cards.length;
      }
      const junked = count > 0 ? junkAvailableAchievement(c, [count], false, "junk_ach") : null;
      if (junked === null) {
        c.draw(c.me, Math.max(1, count));
      }
    },
  ],

  // A032
  A032: [
    (c) => {
      const returned = returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
      c.draw(c.me, Math.max(1, returned.length));
    },
  ],

  // A033
  A033: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "reveal_hand" });
      if (picked === null) return;
      c.reveal(c.me, picked, "hand");
      const color = c.colorOf(picked);
      c.splay(c.me, color, "left");
      const candidates: string[] = [];
      for (const seat of c.activePlayers()) {
        const top = c.topCard(seat, color);
        if (top !== null && top !== "A033" && c.hasEffects(top)) candidates.push(top);
      }
      const target = pickCard(c, candidates, { prompt: "self_exec_top" });
      if (target !== null) c.selfExecute(c.me, target);
    },
  ],

  // A034
  A034: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 3);
      if (drawn === null) return;
      switch (c.colorOf(drawn)) {
        case "yellow":
          returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
          break;
        case "green":
          for (const color of c.colors()) {
            if (c.canSplay(c.me, color, "none")) c.splay(c.me, color, "none");
          }
          break;
        case "red":
          returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_score" });
          break;
        case "blue":
          c.draw(c.me, 9);
          break;
        default:
          break;
      }
    },
  ],

  // A035
  A035: [
    (c) => {
      const handCard = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      if (handCard === null || !c.returnCard(c.me, handCard, "hand")) return;
      const color = c.colorOf(handCard);
      const top = c.topCard(c.me, color);
      const didBoard = top !== null && c.returnCard(c.me, top, "board_top");
      const scoreCards = c.scorePile(c.me).filter((id) => c.colorOf(id) === color);
      const scoreCard = pickCard(c, scoreCards, { prompt: "return_score" });
      const didScore = scoreCard !== null && c.returnCard(c.me, scoreCard, "score");
      if (didBoard && didScore) {
        claimAvailableAchievement(c, { prompt: "claim_ach" });
      }
    },
  ],
};
