import {
  chooseColor,
  returnAllInChosenOrder,
  uniqueLeader,
  type CardEffect,
  type Source,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId, Seat } from "@innovation/engine";
import { chooseCoreIcon, isEligibleToAchieve } from "./helpers.ts";

function restoreIfStillTop(c: Parameters<CardEffect>[0], card: CardId | null, originalOwner: Seat | null): void {
  if (!card || !originalOwner || c.isEliminated(originalOwner)) return;
  const color = c.colorOf(card);
  for (const seat of c.activePlayers()) {
    if (c.topCard(seat, color) === card) {
      if (seat !== originalOwner) {
        c.transfer({ from: seat, to: originalOwner, card, source: "board_top", dest: "board_top" });
      }
      return;
    }
  }
}

export const age11: Record<string, CardEffect[]> = {
  E106: [
    // Draw & reveal 10; if own pile < 6 cards splay it aslant and stop; else return bottom 5 of its color from all boards and repeat.
    (c) => {
      for (let iter = 0; iter < 50; iter++) {
        const drawn = c.drawAndReveal(c.me, 10);
        if (drawn === null) break;
        const color = c.colorOf(drawn);
        if (c.pile(c.me, color).cards.length < 6) {
          if (c.canSplay(c.me, color, "aslant")) c.splay(c.me, color, "aslant");
          break;
        }
        let returnedCount = 0;
        for (const seat of c.activePlayers()) {
          const toReturn = c.pile(seat, color).cards.slice(0, 5);
          if (toReturn.length === 0) continue;
          const moved = returnAllInChosenOrder(c, seat, toReturn, "board_any", {
            seat: c.me,
            prompt: "return_bottom_five",
          });
          returnedCount += moved.length;
        }
        if (returnedCount === 0) break;
      }
    },
  ],

  E107: [
    // Demand: transfer all but the lowest cards in hand to activator's score pile.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const minVal = Math.min(...hand.map((id) => c.value(id)));
      for (const id of hand.filter((cid) => c.value(cid) > minVal)) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "score" })) {
          c.markDemandTransferred();
        }
      }
    },
    // Optional achieve eligible card from any active player's hand via leak-safe seat:idx options; repeat if done & foreseen.
    (c) => {
      for (let iter = 0; iter < 50; iter++) {
        const targets: Array<{ id: string; seat: Seat; card: CardId }> = [];
        for (const seat of c.activePlayers()) {
          const hand = c.hand(seat);
          for (let idx = 0; idx < hand.length; idx++) {
            const card = hand[idx]!;
            if (!isEligibleToAchieve(c, c.me, c.cardValue(card, false))) continue;
            targets.push({ id: `${seat}:${idx}`, seat, card });
          }
        }
        if (targets.length === 0) break;
        const [picked] = c.chooseOptions({
          prompt: "achieve_from_hand",
          options: targets.map((t) => ({ id: t.id })),
          min: 0,
          max: 1,
        });
        if (!picked) break;
        const target = targets.find((t) => t.id === picked);
        if (!target) break;
        const ok = c.achieveCard(c.me, target.card, "hand", target.seat);
        if (!(ok && c.isForeseen)) break;
      }
    },
  ],

  E108: [
    // Demand: draw & reveal 11; reveal score if non-empty; return all matching-color cards from own board & score pile in chosen order.
    (c) => {
      const drawn = c.drawAndReveal(c.me, 11);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const score = c.scorePile(c.me);
      if (score.length > 0) c.revealZone(c.me, "score");

      const items: Array<{ card: CardId; from: Source }> = [
        ...c.pile(c.me, color).cards.map((card) => ({ card, from: "board_any" as Source })),
        ...score.filter((id) => c.colorOf(id) === color).map((card) => ({ card, from: "score" as Source })),
      ];
      if (items.length === 0) return;

      const byCard = new Map(items.map((item) => [item.card, item.from]));
      const ordered =
        items.length === 1
          ? [items[0]!.card]
          : c.chooseCards({
              prompt: "return_matching_board_and_score",
              cards: items.map((item) => item.card),
              min: items.length,
              max: items.length,
              ordered: true,
            });
      let returned = 0;
      for (const id of ordered) {
        const from = byCard.get(id);
        if (from && c.returnCard(c.me, id, from)) returned++;
      }
      if (returned > 0) c.markDemandReturned();
    },
  ],

  E109: [
    // For each non-yellow top card ascending, draw & score equal value; win if >= 1 existed, all scored, and foreseen.
    (c) => {
      const ages = c
        .topCards(c.me)
        .filter((t) => t.color !== "yellow")
        .map((t) => c.value(t.card))
        .sort((a, b) => a - b);
      if (ages.length === 0) return;
      let scored = 0;
      for (const age of ages) {
        if (c.drawAndScore(c.me, age) !== null) scored++;
      }
      if (scored === ages.length && scored > 0 && c.isForeseen) {
        c.win(c.me);
      }
    },
  ],

  E110: [
    // Choose core icon; if unique leader by iconCount, reveal non-leader hands & all score piles and transfer all featuredIcon===icon cards to leader's hand.
    (c) => {
      const icon = chooseCoreIcon(c, { prompt: "choose_icon" });
      if (!icon) return;
      const leader = uniqueLeader(
        c.activePlayers().map((seat) => ({ id: seat, value: c.iconCount(seat, icon) })),
        "max",
      );
      if (leader === null) return;

      for (const seat of c.activePlayers()) {
        if (seat !== leader && c.hand(seat).length > 0) {
          c.revealZone(seat, "hand");
          for (const id of c.hand(seat).filter((cid) => c.featuredIcon(cid) === icon)) {
            c.transfer({ from: seat, to: leader, card: id, source: "hand", dest: "hand" });
          }
        }
        if (c.scorePile(seat).length > 0) {
          c.revealZone(seat, "score");
          for (const id of c.scorePile(seat).filter((cid) => c.featuredIcon(cid) === icon)) {
            c.transfer({ from: seat, to: leader, card: id, source: "score", dest: "hand" });
          }
        }
      }
    },
  ],

  E111: [
    // Choose opponent; opponent picks unrevealed hand index; meld it; on own turn self-execute with resumeAfter & repeat (bounded).
    (c) => {
      const iterKey = `e111:iter:${c.me}`;
      for (;;) {
        const iter = c.scopeData<number>(iterKey) ?? 0;
        if (iter >= 50) return;
        const hand = c.hand(c.me);
        if (hand.length === 0) return;
        const opps = c.opponents(c.me);
        if (opps.length === 0) return;

        const opp =
          opps.length === 1
            ? opps[0]!
            : c.chooseOptions({
                prompt: "choose_opponent",
                options: opps.map((id) => ({ id })),
                min: 1,
                max: 1,
              })[0];
        if (!opp) return;

        const idxStr =
          hand.length === 1
            ? "0"
            : c.chooseOptions({
                seat: opp,
                prompt: "choose_hand_index",
                options: hand.map((_, i) => ({ id: String(i) })),
                min: 1,
                max: 1,
              })[0];
        if (idxStr === undefined) return;
        const chosenCard = hand[Number(idxStr)];
        if (!chosenCard) return;

        c.setScopeData(iterKey, iter + 1);
        if (!c.meld(c.me, chosenCard, "hand")) return;
        if (!c.isMyTurn(c.me)) return;
        if (c.selfExecute(c.me, chosenCard, { resumeAfter: true }) || c.hasEffects(chosenCard)) return;
      }
    },
  ],

  E112: [
    // Choose non-empty color on own board; achieve (if eligible) or score its top card; repeat on same color if done & foreseen.
    (c) => {
      const eligibleColors = c.colors().filter((col) => c.topCard(c.me, col) !== null);
      const chosenColor = chooseColor(c, eligibleColors, { prompt: "choose_color" });
      if (!chosenColor) return;

      for (let iter = 0; iter < 50; iter++) {
        const top = c.topCard(c.me, chosenColor);
        if (top === null) break;
        const canAchieve = isEligibleToAchieve(c, c.me, c.cardValue(top, true));
        let mode: "achieve" | "score" = "score";
        if (canAchieve) {
          const [picked] = c.chooseOptions({
            prompt: "achieve_or_score",
            options: [{ id: "achieve" }, { id: "score" }],
            min: 1,
            max: 1,
          });
          if (picked === "achieve") mode = "achieve";
        }
        const did = mode === "achieve" ? c.achieveCard(c.me, top, "board_top") : c.score(c.me, top, "board_top");
        if (!(did && c.isForeseen)) break;
      }
    },
  ],

  E113: [
    // Splay each color with >= 2 cards by exact count (2-3 aslant, 4-5 up, 6-7 right, >=8 left); win if 5 colors splayed.
    (c) => {
      let splayedCount = 0;
      for (const col of c.colors()) {
        const count = c.pile(c.me, col).cards.length;
        if (count < 2) continue;
        const dir: Splay = count <= 3 ? "aslant" : count <= 5 ? "up" : count <= 7 ? "right" : "left";
        if (c.splay(c.me, col, dir)) splayedCount++;
      }
      if (splayedCount === 5) c.win(c.me);
    },
  ],

  E114: [
    // Own-turn: borrow any board top card, super-execute a non-E114 top card with effects, then restore if still top.
    (c) => {
      const phase = c.scopeData<string | null>("e114:phase");
      if (phase === "restore") {
        const card = c.scopeData<CardId | null>("e114:card") ?? null;
        const owner = c.scopeData<Seat | null>("e114:owner") ?? null;
        c.setScopeData("e114:phase", null);
        c.setScopeData("e114:card", null);
        c.setScopeData("e114:owner", null);
        restoreIfStillTop(c, card, owner);
        return;
      }
      if (!c.isMyTurn(c.me)) return;

      const allTops: Array<{ owner: Seat; card: CardId }> = [];
      for (const seat of c.activePlayers()) {
        for (const entry of c.topCards(seat)) {
          allTops.push({ owner: seat, card: entry.card });
        }
      }

      let transferredCard: CardId | null = null;
      let originalOwner: Seat | null = null;
      if (allTops.length > 0) {
        const chosenId =
          allTops.length === 1
            ? allTops[0]!.card
            : c.chooseCards({
                prompt: "transfer_top",
                cards: allTops.map((t) => t.card),
                min: 1,
                max: 1,
              })[0];
        const match = allTops.find((t) => t.card === chosenId);
        if (match) {
          transferredCard = match.card;
          originalOwner = match.owner;
          if (match.owner !== c.me) {
            c.transfer({
              from: match.owner,
              to: c.me,
              card: match.card,
              source: "board_top",
              dest: "board_top",
            });
          }
        }
      }

      const eligibleSuper = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => id !== c.card && c.hasEffects(id));
      if (eligibleSuper.length > 0) {
        const targetCard =
          eligibleSuper.length === 1
            ? eligibleSuper[0]
            : c.chooseCards({
                prompt: "super_execute_top",
                cards: eligibleSuper,
                min: 1,
                max: 1,
              })[0];
        if (targetCard) {
          c.setScopeData("e114:phase", "restore");
          c.setScopeData("e114:card", transferredCard);
          c.setScopeData("e114:owner", originalOwner);
          if (c.superExecute(c.me, targetCard, { resumeAfter: true })) return;
        }
      }

      c.setScopeData("e114:phase", null);
      c.setScopeData("e114:card", null);
      c.setScopeData("e114:owner", null);
      restoreIfStillTop(c, transferredCard, originalOwner);
    },
  ],

  E115: [
    // Demand: choose core icon of which activator has most; transfer all cards on own board with that visible icon to activator's board (or achievements if foreseen).
    (c) => {
      const counts = c.coreIcons().map((icon) => ({ icon, count: c.iconCount(c.activator, icon) }));
      const maxCount = Math.max(...counts.map((x) => x.count));
      const tiedMax = counts.filter((x) => x.count === maxCount).map((x) => x.icon);
      const chosenIcon = chooseCoreIcon(c, { icons: tiedMax, prompt: "choose_activator_max_icon" });
      if (!chosenIcon) return;

      const matching: CardId[] = [];
      for (const col of c.colors()) {
        for (const id of c.pile(c.me, col).cards) {
          if (c.isCardSlotIconVisible(c.me, id, chosenIcon)) matching.push(id);
        }
      }
      if (matching.length === 0) return;

      if (c.isForeseen) {
        for (const id of matching) {
          if (c.achieveCard(c.activator, id, "board_any", c.me)) {
            c.markDemandTransferred();
          }
        }
        return;
      }

      const ordered =
        matching.length <= 1
          ? matching
          : c.chooseCards({
              prompt: "transfer_matching_order",
              cards: matching,
              min: matching.length,
              max: matching.length,
              ordered: true,
            });
      for (const id of ordered) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "board_any", dest: "board_top" })) {
          c.markDemandTransferred();
        }
      }
    },
  ],
};
