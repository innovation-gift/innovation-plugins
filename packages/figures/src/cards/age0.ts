import {
  confirm,
  extremeCards,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";

/** All 15 Age 0 cards (Z001-Z015) for `@innovation/figures`. */
export const AGE0_CARDS: Record<CardId, CardEffect[]> = {
  // Z001: Splay an unsplayed board color left or lose.
  Z001: [
    (c) => {
      const eligible = c.colors().filter((col) => {
        const pile = c.pile(c.me, col);
        return pile.splay === "none" && c.canSplay(c.me, col, "left");
      });
      if (eligible.length === 0) {
        c.eliminate(c.me);
        return;
      }
      const [col] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseOptions({
              prompt: "splay_left",
              options: eligible.map((id) => ({ id })),
              min: 1,
              max: 1,
            });
      if (!col || !c.splay(c.me, col, "left")) {
        c.eliminate(c.me);
      }
    },
  ],

  // Z002: [0 demand] Score hand card or lose if fewer score cards; [1] swap hand with 2 score cards.
  Z002: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 1) {
        c.score(c.me, hand[0]!, "hand", c.me, false);
      } else if (hand.length > 1) {
        const [picked] = c.chooseCards({ prompt: "score_hand", cards: hand, min: 1, max: 1 });
        if (picked) c.score(c.me, picked, "hand", c.me, false);
      }
      if (c.scorePile(c.me).length < c.scorePile(c.activator).length) {
        c.eliminate(c.me);
      }
    },
    (c) => {
      const hand = c.hand(c.me);
      const score = c.scorePile(c.me);
      if (hand.length === 0 && score.length === 0) return;
      const toSwap =
        score.length <= 2
          ? score
          : c.chooseCards({ prompt: "exchange_score", cards: score, min: 2, max: 2 });
      c.exchange({ seat: c.me, zone: "hand", cards: hand }, { seat: c.me, zone: "score", cards: toSwap });
    },
  ],

  // Z003: Score a board card with food; meld one hand card per food slot on it.
  Z003: [
    (c) => {
      const eligible = c.topCards(c.me).filter((t) => c.hasIcon(t.card, "food")).map((t) => t.card);
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseCards({ prompt: "score_food", cards: eligible, min: 1, max: 1 });
      if (!picked) return;
      const foodCount = c.slotIcons(picked).filter((ic) => ic === "food").length;
      if (!c.score(c.me, picked, "board_top", c.me, true) || foodCount <= 0) return;
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const count = Math.min(foodCount, hand.length);
      const chosen = c.chooseCards({ prompt: "meld_hand", cards: hand, min: count, max: count, ordered: true });
      for (const id of chosen) c.meld(c.me, id);
    },
  ],

  // Z004: Draw & meld 0, reveal all hands, pull matching color, bonus 1 for Z001, bonus 2 for 3 same-color.
  Z004: [
    (c) => {
      const drawn = c.drawAndMeld(c.me, 0);
      if (!drawn) return;
      const drawnColor = c.colorOf(drawn);
      for (const seat of c.activePlayers()) c.revealZone(seat, "hand");
      for (const opp of c.opponents(c.me)) {
        const matching = c.hand(opp).filter((id) => c.colorOf(id) === drawnColor);
        for (const id of matching) {
          c.transfer({ from: opp, to: c.me, card: id, source: "hand", dest: "hand" });
        }
      }
      if (drawn === "Z001") c.draw(c.me, 1);
      const counts = new Map<string, number>();
      for (const id of c.hand(c.me)) {
        const col = c.colorOf(id);
        counts.set(col, (counts.get(col) ?? 0) + 1);
      }
      if ([...counts.values()].some((n) => n >= 3)) c.draw(c.me, 2);
    },
  ],

  // Z005: Draw 0; if no food, optionally reveal, score, and draw another 0.
  Z005: [
    (c) => {
      const drawn = c.draw(c.me, 0);
      if (!drawn || c.hasIcon(drawn, "food")) return;
      if (!confirm(c, "score_drawn")) return;
      c.reveal(c.me, drawn, "hand");
      c.score(c.me, drawn, "hand", c.me, true);
      c.draw(c.me, 0);
    },
  ],

  // Z006 (demand): Draw & reveal two 0s; activator chooses one to transfer to activator's board.
  Z006: [
    (c) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const id = c.drawAndReveal(c.me, 0);
        if (id) drawn.push(id);
      }
      if (drawn.length === 0) return;
      const [picked] =
        drawn.length === 1
          ? [drawn[0]!]
          : c.chooseCards({ seat: c.activator, prompt: "pick_transfer", cards: drawn, min: 1, max: 1 });
      if (picked && c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
  ],

  // Z007: [0 demand] Reveal hand card of absent activator color or >0 value else lose; [1] meld board color else lose.
  Z007: [
    (c) => {
      const actColors = new Set(c.topCards(c.activator).map((t) => t.color));
      const threshold = c.printedValue(0);
      const eligible = c
        .hand(c.me)
        .filter((id) => !actColors.has(c.colorOf(id)) || c.cardValue(id, false) > threshold);
      if (eligible.length === 0) {
        c.eliminate(c.me);
        return;
      }
      const [picked] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseCards({ prompt: "reveal_hand", cards: eligible, min: 1, max: 1 });
      if (!picked) {
        c.eliminate(c.me);
        return;
      }
      c.reveal(c.me, picked, "hand");
    },
    (c) => {
      const boardColors = new Set(c.topCards(c.me).map((t) => t.color));
      const eligible = c.hand(c.me).filter((id) => boardColors.has(c.colorOf(id)));
      if (eligible.length === 0) {
        c.eliminate(c.me);
        return;
      }
      const [picked] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseCards({ prompt: "meld_board_color", cards: eligible, min: 1, max: 1 });
      if (!picked || !c.meld(c.me, picked)) c.eliminate(c.me);
    },
  ],

  // Z008: [0 demand] Draw, reveal, return 0 and transfer matching top; [1] if Z003 top, draw 1.
  Z008: [
    (c) => {
      const drawn = c.drawAndReveal(c.me, 0);
      if (!drawn) return;
      const color = c.colorOf(drawn);
      c.returnCard(c.me, drawn, "hand");
      if (c.transferTopCard(c.me, c.activator, color, "board_top")) {
        c.markDemandTransferred();
      }
    },
    (c) => {
      if (c.topCards(c.me).some((t) => t.card === "Z003")) c.draw(c.me, 1);
    },
  ],

  // Z009 (demand): Reveal own hand and activator score; transfer matching-color hand cards to activator.
  Z009: [
    (c) => {
      c.revealZone(c.me, "hand");
      const actScore = c.revealZone(c.activator, "score");
      const colors = new Set(actScore.map((id) => c.colorOf(id)));
      for (const id of c.hand(c.me).filter((x) => colors.has(c.colorOf(x)))) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
        }
      }
    },
  ],

  // Z010: Win if five top cards of value 0 on board.
  Z010: [
    (c) => {
      const targetVal = c.printedValue(0);
      const count = c.topCards(c.me).filter((t) => c.value(t.card) === targetVal).length;
      if (count >= 5) c.win(c.me);
    },
  ],

  // Z011: [0] Score two hand cards; [1] transfer score card to opponent board and meld their bottom card of that color.
  Z011: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const toScore =
        hand.length <= 2
          ? hand
          : c.chooseCards({ prompt: "score_two", cards: hand, min: 2, max: 2 });
      for (const id of toScore) c.score(c.me, id, "hand", c.me, false);
    },
    (c) => {
      const score = c.scorePile(c.me);
      const opps = c.opponents(c.me);
      if (score.length === 0 || opps.length === 0) return;
      const [card] =
        score.length === 1
          ? [score[0]!]
          : c.chooseCards({ prompt: "pick_score", cards: score, min: 1, max: 1 });
      if (!card) return;
      const [target] =
        opps.length === 1
          ? [opps[0]!]
          : c.chooseOptions({ prompt: "pick_opponent", options: opps.map((id) => ({ id })), min: 1, max: 1 });
      if (!target) return;
      const color = c.colorOf(card);
      if (c.transfer({ from: c.me, to: target, card, source: "score", dest: "board_top" })) {
        const bottom = c.pile(target, color).cards[0];
        if (bottom) c.meld(c.me, bottom, "board_bottom", target);
      }
    },
  ],

  // Z012: Draw two 0s and return one of them.
  Z012: [
    (c) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const id = c.draw(c.me, 0);
        if (id) drawn.push(id);
      }
      if (drawn.length === 0) return;
      const [picked] =
        drawn.length === 1
          ? [drawn[0]!]
          : c.chooseCards({ prompt: "return_one", cards: drawn, min: 1, max: 1 });
      if (picked) c.returnCard(c.me, picked, "hand");
    },
  ],

  // Z013: [0] Score another food top card else lose; [1] optionally swap hand with highest score cards of opponent.
  Z013: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.card !== "Z013" && c.hasIcon(t.card, "food"))
        .map((t) => t.card);
      if (eligible.length === 0) {
        c.eliminate(c.me);
        return;
      }
      const [picked] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseCards({ prompt: "score_food", cards: eligible, min: 1, max: 1 });
      if (!picked || !c.score(c.me, picked, "board_top", c.me, true)) c.eliminate(c.me);
    },
    (c) => {
      const opps = c.opponents(c.me);
      if (opps.length === 0) return;
      const options = opps.map((opp) => ({
        id: opp,
        enabled: c.hand(c.me).length > 0 || c.scorePile(opp).length > 0,
      }));
      if (!options.some((o) => o.enabled)) return;
      const [target] = c.chooseOptions({ prompt: "exchange_opponent", options, min: 0, max: 1 });
      if (!target) return;
      const highestOpp = extremeCards(c, c.scorePile(target), "highest", false);
      c.exchange(
        { seat: c.me, zone: "hand", cards: c.hand(c.me) },
        { seat: target, zone: "score", cards: highestOpp },
      );
    },
  ],

  // Z014: Return top board card, draw 0, reveal hand; meld lone matching-color hand card else lose.
  Z014: [
    (c) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      let returnedColor: string | null = null;
      if (tops.length === 1) {
        returnedColor = c.colorOf(tops[0]!);
        c.returnCard(c.me, tops[0]!, "board_top");
      } else if (tops.length > 1) {
        const [picked] = c.chooseCards({ prompt: "return_top", cards: tops, min: 1, max: 1 });
        if (picked) {
          returnedColor = c.colorOf(picked);
          c.returnCard(c.me, picked, "board_top");
        }
      }
      c.draw(c.me, 0);
      const hand = c.revealZone(c.me, "hand");
      if (!returnedColor) {
        c.eliminate(c.me);
        return;
      }
      const matching = hand.filter((id) => c.colorOf(id) === returnedColor);
      if (matching.length === 1) {
        c.meld(c.me, matching[0]!);
      } else {
        c.eliminate(c.me);
      }
    },
  ],

  // Z015: Reveal score card matching a color on your board; if so, draw 1.
  Z015: [
    (c) => {
      const boardColors = new Set(c.topCards(c.me).map((t) => t.color));
      const eligible = c.scorePile(c.me).filter((id) => boardColors.has(c.colorOf(id)));
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1
          ? [eligible[0]!]
          : c.chooseCards({ prompt: "reveal_score", cards: eligible, min: 1, max: 1 });
      if (picked) {
        c.reveal(c.me, picked, "score");
        c.draw(c.me, 1);
      }
    },
  ],
};
