import {
  chooseColor,
  confirm,
  drawMany,
  extremeCards,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  chooseAndSafeguardAchievement,
  drawAndSafeguard,
  safeguardAchievement,
  seatOnLeft,
} from "./helpers.js";

export const age1: Record<string, CardEffect[]> = {
  // U001 (red): demand draw+reveal 1, transfer with board top on castle; claim Confidence if no top green anywhere.
  U001: [
    (c: CardCtx) => {
      const drawn = c.drawAndReveal(c.me, 1);
      if (drawn === null || !c.hasIcon(drawn, "castle")) return;
      const color = c.colorOf(drawn);
      if (c.transfer({ from: c.me, to: c.activator, card: drawn, source: "hand", dest: "score" })) {
        c.markDemandTransferred();
      }
      const top = c.topCard(c.me, color);
      if (top !== null && c.transfer({ from: c.me, to: c.activator, card: top, source: "board_top", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      if (c.activePlayers().every((seat) => c.topCard(seat, "green") === null)) {
        c.claimSpecial(c.me, "unseen-confidence");
      }
    },
  ],

  // U002 (red): demand score matching colors of activator's hand or swap hand with activator's score.
  U002: [
    (c: CardCtx) => {
      c.revealZone(c.activator, "hand");
      const activatorHand = c.hand(c.activator);
      const neededByColor = new Map<string, number>();
      for (const id of activatorHand) {
        const color = c.colorOf(id);
        neededByColor.set(color, (neededByColor.get(color) ?? 0) + 1);
      }

      let shortfall = false;
      for (const color of c.colors()) {
        const need = neededByColor.get(color) ?? 0;
        if (need === 0) continue;
        const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
        if (matching.length < need) shortfall = true;
        const count = Math.min(need, matching.length);
        if (count === 0) continue;
        const picked =
          matching.length <= count
            ? matching
            : c.chooseCards({ prompt: `score_${color}`, cards: matching, min: count, max: count });
        for (const id of picked) {
          c.reveal(c.me, id, "hand");
          if (!c.score(c.me, id, "hand")) shortfall = true;
        }
      }

      if (shortfall && c.hand(c.activator).length > 0) {
        c.revealZone(c.me, "hand");
        c.exchange(
          { seat: c.me, zone: "hand", cards: c.hand(c.me) },
          { seat: c.activator, zone: "score", cards: c.scorePile(c.activator) },
        );
      }
    },
  ],

  // U003 (red): optional ascending return-and-safeguard loop from 1; optional junk age-1 deck.
  U003: [
    (c: CardCtx) => {
      for (let val = 1; val <= c.maxAge(); val++) {
        const matching = c.hand(c.me).filter((id) => c.value(id) === val);
        if (matching.length === 0) break;
        const [picked] = c.chooseCards({
          prompt: `return_val_${val}`,
          cards: matching,
          min: 0,
          max: 1,
        });
        if (picked === undefined) break;
        if (!c.returnCard(c.me, picked, "hand")) break;
        safeguardAchievement(c, c.me, val);
      }
    },
    (c: CardCtx) => {
      if (confirm(c, "junk_deck_1")) c.junkDeck(1);
    },
  ],

  // U004 (yellow): demand take activator's hand, then choose two colors and send all matching back.
  U004: [
    (c: CardCtx) => {
      for (const id of [...c.hand(c.activator)]) {
        if (c.transfer({ from: c.activator, to: c.me, card: id, source: "hand", dest: "hand" })) {
          c.markDemandTransferred();
        }
      }
      const presentColors = c.colors().filter((col) => c.hand(c.me).some((id) => c.colorOf(id) === col));
      if (presentColors.length === 0) return;
      const chosen =
        presentColors.length <= 2
          ? presentColors
          : c.chooseOptions({
              prompt: "choose_two_colors",
              options: presentColors.map((col) => ({ id: col })),
              min: 2,
              max: 2,
            });
      for (const id of [...c.hand(c.me)]) {
        if (chosen.includes(c.colorOf(id))) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "hand" })) {
            c.markDemandTransferred();
          }
        }
      }
    },
  ],

  // U005 (yellow): safeguard achievement (1 + achievement count); optionally take lowest achievement & return yellow/blue boards.
  U005: [
    (c: CardCtx) => {
      safeguardAchievement(c, c.me, 1 + c.achievementCount(c.me));
    },
    (c: CardCtx) => {
      const ages = c.availableAchievementAges();
      if (ages.length === 0) return;
      if (!confirm(c, "take_lowest_ach")) return;
      const poolRef = Z.pool(ages[0]!);
      const poolCards = c.pileOf(poolRef).cards;
      const top = poolCards[poolCards.length - 1];
      if (top === undefined) return;
      if (!c.transfer({ from: c.me, to: c.me, card: top, source: poolRef, dest: "hand" })) return;
      const toReturn = [...c.pile(c.me, "yellow").cards, ...c.pile(c.me, "blue").cards];
      returnAllInChosenOrder(c, c.me, toReturn, "board_any", { prompt: "return_yb_board" });
    },
  ],

  // U006 (yellow): draw+meld 2; if bottom card of its pile, score it.
  U006: [
    (c: CardCtx) => {
      const melded = c.drawAndMeld(c.me, 2);
      if (melded === null) return;
      const pile = c.pile(c.me, c.colorOf(melded)).cards;
      if (pile[0] === melded) c.score(c.me, melded, "board_bottom");
    },
  ],

  // U007 (green): transfer own top castle card to another board, then meld that player's lowest top non-castle card.
  U007: [
    (c: CardCtx) => {
      const castleTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "castle"));
      const opps = c.opponents(c.me);
      if (castleTops.length === 0 || opps.length === 0) return;
      const [card] =
        castleTops.length === 1
          ? castleTops
          : c.chooseCards({ prompt: "give_castle_top", cards: castleTops, min: 1, max: 1 });
      if (card === undefined) return;
      const [target] =
        opps.length === 1
          ? opps
          : c.chooseOptions({
              prompt: "choose_opponent",
              options: opps.map((s) => ({ id: s })),
              min: 1,
              max: 1,
            });
      if (target === undefined) return;
      if (!c.transfer({ from: c.me, to: target, card, source: "board_top", dest: "board_top" })) return;
      const nonCastle = c
        .topCards(target)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "castle"));
      const lowest = extremeCards(c, nonCastle, "lowest");
      if (lowest.length === 0) return;
      const [steal] =
        lowest.length === 1
          ? lowest
          : c.chooseCards({ prompt: "meld_lowest_non_castle", cards: lowest, min: 1, max: 1 });
      if (steal !== undefined) c.meld(c.me, steal, "board_top", target);
    },
  ],

  // U008 (green): return a score card to draw +1; transfer a hand card to left opponent.
  U008: [
    (c: CardCtx) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [picked] =
        score.length === 1
          ? score
          : c.chooseCards({ prompt: "return_score", cards: score, min: 1, max: 1 });
      if (picked === undefined) return;
      const val = c.value(picked);
      if (c.returnCard(c.me, picked, "score")) c.draw(c.me, val + 1);
    },
    (c: CardCtx) => {
      const left = seatOnLeft(c, c.me);
      const hand = c.hand(c.me);
      if (left === null || hand.length === 0) return;
      const [picked] =
        hand.length === 1
          ? hand
          : c.chooseCards({ prompt: "give_left", cards: hand, min: 1, max: 1 });
      if (picked !== undefined) {
        c.transfer({ from: c.me, to: left, card: picked, source: "hand", dest: "hand" });
      }
    },
  ],

  // U009 (green): meld a hand card; optionally score one hand card per color on own board.
  U009: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1
          ? hand
          : c.chooseCards({ prompt: "meld_hand", cards: hand, min: 1, max: 1 });
      if (picked !== undefined) c.meld(c.me, picked, "hand");
    },
    (c: CardCtx) => {
      const boardColors = c.topCards(c.me).map((t) => t.color);
      for (const color of boardColors) {
        const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
        if (matching.length === 0) continue;
        const [picked] = c.chooseCards({ prompt: `score_${color}`, cards: matching, min: 0, max: 1 });
        if (picked !== undefined) c.score(c.me, picked, "hand");
      }
    },
  ],

  // U010 (blue): demand reveal hand card; if activator lacks its color in hand, transfer & repeat.
  U010: [
    (c: CardCtx) => {
      for (let round = 0; round < 64; round++) {
        const hand = c.hand(c.me);
        if (hand.length === 0) break;
        const [picked] =
          hand.length === 1
            ? hand
            : c.chooseCards({ prompt: "reveal_hand_card", cards: hand, min: 1, max: 1 });
        if (picked === undefined) break;
        c.reveal(c.me, picked, "hand");
        const color = c.colorOf(picked);
        const activatorHasColor = c.hand(c.activator).some((id) => c.colorOf(id) === color);
        if (activatorHasColor) break;
        if (!c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "hand" })) break;
        c.markDemandTransferred();
      }
    },
  ],

  // U011 (blue): draw+meld 1; return 2 hand cards to draw+score 2.
  U011: [
    (c: CardCtx) => {
      c.drawAndMeld(c.me, 1);
    },
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const count = Math.min(2, hand.length);
      const picked =
        count <= 1
          ? hand
          : c.chooseCards({ prompt: "return_two", cards: hand, min: count, max: count, ordered: true });
      let returned = 0;
      for (const id of picked) {
        if (c.returnCard(c.me, id, "hand")) returned++;
      }
      if (returned === 2) c.drawAndScore(c.me, 2);
    },
  ],

  // U012 (blue): draw+reveal+return 1; if yellow/purple safeguard achievement matching hand value & return hand, else draw two 1s.
  U012: [
    (c: CardCtx) => {
      const drawn = c.drawAndReveal(c.me, 1);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      c.returnCard(c.me, drawn, "hand");
      if (color === "yellow" || color === "purple") {
        const handValues = [...new Set(c.hand(c.me).map((id) => c.value(id)))];
        chooseAndSafeguardAchievement(c, c.me, handValues, "safeguard_hand_val");
        returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_all_hand" });
      } else {
        drawMany(c, c.me, 1, 2);
      }
    },
  ],

  // U013 (purple): if 2 same-color cards in hand, tuck both, splay left, draw+safeguard bottom value.
  U013: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      const pairs = c.colors().filter((col) => hand.filter((id) => c.colorOf(id) === col).length >= 2);
      if (pairs.length === 0) return;
      const color = chooseColor(c, pairs, { prompt: "choose_pair_color" });
      if (color === null) return;
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      const picked = c.chooseCards({ prompt: "tuck_two_same", cards: matching, min: 2, max: 2, ordered: true });
      let tucked = 0;
      for (const id of picked) {
        if (c.tuck(c.me, id, "hand")) tucked++;
      }
      if (tucked === 2) {
        c.splay(c.me, color, "left");
        const bottom = c.pile(c.me, color).cards[0];
        if (bottom !== undefined) drawAndSafeguard(c, c.me, c.value(bottom));
      }
    },
  ],

  // U014 (purple): meld disjoint-icon hand cards repeatedly; draw+tuck 1.
  U014: [
    (c: CardCtx) => {
      const usedIcons = new Set<string>();
      for (let round = 0; round < 64; round++) {
        const eligible = c
          .hand(c.me)
          .filter((id) => c.slotIcons(id).every((ic) => !usedIcons.has(ic)));
        if (eligible.length === 0) {
          if (c.hand(c.me).length > 0) c.revealZone(c.me, "hand");
          break;
        }
        const [picked] =
          eligible.length === 1
            ? eligible
            : c.chooseCards({ prompt: "meld_disjoint", cards: eligible, min: 1, max: 1 });
        if (picked === undefined) break;
        if (!c.meld(c.me, picked, "hand")) break;
        for (const ic of c.slotIcons(picked)) usedIcons.add(ic);
      }
    },
    (c: CardCtx) => {
      c.drawAndTuck(c.me, 1);
    },
  ],

  // U015 (purple): tiered icon count draw (4x4 -> 4, 3x3 -> 3, 2x2 -> 2).
  U015: [
    (c: CardCtx) => {
      const counts = c.coreIcons().map((ic) => c.iconCount(c.me, ic));
      if (counts.filter((n) => n >= 4).length >= 4) c.draw(c.me, 4);
      else if (counts.filter((n) => n >= 3).length >= 3) c.draw(c.me, 3);
      else if (counts.filter((n) => n >= 2).length >= 2) c.draw(c.me, 2);
    },
  ],
};
