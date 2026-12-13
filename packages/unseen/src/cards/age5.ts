import {
  chooseCardValue,
  chooseColor,
  drawAndScoreMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { UZ } from "../model.js";
import {
  chooseAndSafeguardAchievement,
  chooseSafeIndex,
  drawAndSafeguard,
  safeCards,
  safeLimit,
  safeguard,
} from "./helpers.js";

export const age5: Record<string, CardEffect[]> = {
  // U046 (red): demand transfer hand cards matching activator's secret values to activator's score + draw 5; safeguard achievement matching a top card.
  U046: [
    (c: CardCtx) => {
      const secretValues = new Set(safeCards(c, c.activator).map((id) => c.value(id)));
      for (const id of [...c.hand(c.me)]) {
        if (secretValues.has(c.value(id))) {
          if (c.transfer({ from: c.me, to: c.activator, card: id, source: "hand", dest: "score" })) {
            c.markDemandTransferred();
          }
        }
      }
      c.draw(c.me, 5);
    },
    (c: CardCtx) => {
      const topVals = [...new Set(c.topCards(c.me).map((t) => c.value(t.card)))];
      chooseAndSafeguardAchievement(c, c.me, topVals, "safeguard_top_val");
    },
  ],

  // U047 (red): demand draw+reveal 5; return top board card of its color, another hand card of its color, and a score card; repeat if all 3 returned.
  U047: [
    (c: CardCtx) => {
      for (let round = 0; round < 32; round++) {
        const drawn = c.drawAndReveal(c.me, 5);
        if (drawn === null) break;
        const color = c.colorOf(drawn);

        const top = c.topCard(c.me, color);
        const rBoard = top !== null && c.returnCard(c.me, top, "board_top");

        const otherHand = c.hand(c.me).filter((id) => id !== drawn && c.colorOf(id) === color);
        let rHand = false;
        if (otherHand.length > 0) {
          const [pickHand] =
            otherHand.length === 1
              ? otherHand
              : c.chooseCards({ prompt: `return_other_${color}`, cards: otherHand, min: 1, max: 1 });
          if (pickHand !== undefined) rHand = c.returnCard(c.me, pickHand, "hand");
        } else if (c.hand(c.me).length > 0) {
          c.revealZone(c.me, "hand");
        }

        const score = c.scorePile(c.me);
        let rScore = false;
        if (score.length > 0) {
          const [pickScore] =
            score.length === 1
              ? score
              : c.chooseCards({ prompt: "return_score_card", cards: score, min: 1, max: 1 });
          if (pickScore !== undefined) rScore = c.returnCard(c.me, pickScore, "score");
        }

        if (rBoard || rHand || rScore) c.markDemandReturned();
        if (!rBoard || !rHand || !rScore) break;
      }
    },
  ],

  // U048 (yellow): draw+reveal 3,4,5,6 -> meld green/yellow in chosen order, return others; optional splay green/yellow right.
  U048: [
    (c: CardCtx) => {
      const drawn: CardId[] = [];
      for (const age of [3, 4, 5, 6]) {
        const id = c.drawAndReveal(c.me, age);
        if (id !== null) drawn.push(id);
      }
      const toMeld = drawn.filter((id) => {
        const col = c.colorOf(id);
        return col === "green" || col === "yellow";
      });
      const meldOrder =
        toMeld.length <= 1
          ? toMeld
          : c.chooseCards({ prompt: "meld_gy_order", cards: toMeld, min: toMeld.length, max: toMeld.length, ordered: true });
      for (const id of meldOrder) c.meld(c.me, id, "hand");

      const toReturn = drawn.filter((id) => !toMeld.includes(id));
      returnAllInChosenOrder(c, c.me, toReturn, "hand", { prompt: "return_other_drawn" });
    },
    (c: CardCtx) => {
      maybeSplay(c, ["green", "yellow"], "right", { prompt: "splay_gy_right" });
    },
  ],

  // U049 (yellow): if 2 in score draw 6; if 1 in score draw 7 else draw 5.
  U049: [
    (c: CardCtx) => {
      if (c.scorePile(c.me).some((id) => c.value(id) === 2)) c.draw(c.me, 6);
    },
    (c: CardCtx) => {
      if (c.scorePile(c.me).some((id) => c.value(id) === 1)) c.draw(c.me, 7);
      else c.draw(c.me, 5);
    },
  ],

  // U050 (green): pick odd value; move all matching score cards from all players to pool; if >=4 moved, draw+safeguard it & score 3 achievements.
  U050: [
    (c: CardCtx) => {
      const odds: number[] = [];
      for (let v = 1; v <= c.maxAge(); v += 2) odds.push(v);
      const val = chooseCardValue(c, odds, { prompt: "choose_odd_val" });
      if (val === null) return;
      let moved = 0;
      for (const seat of c.activePlayers()) {
        const matching = c.scorePile(seat).filter((id) => c.value(id) === val);
        for (const id of matching) {
          if (c.transfer({ from: seat, to: seat, card: id, source: "score", dest: Z.pool(c.age(id)) })) {
            moved++;
          }
        }
      }
      if (moved < 4) return;
      drawAndSafeguard(c, c.me, val);
      for (let i = 0; i < 3; i++) {
        const ages = c.availableAchievementAges();
        if (ages.length === 0) break;
        const picked =
          ages.length === 1
            ? ages[0]!
            : Number(
                c.chooseOptions({
                  prompt: `score_ach_${i}`,
                  options: ages.map((a) => ({ id: String(a) })),
                  min: 1,
                  max: 1,
                })[0],
              );
        const poolRef = Z.pool(picked);
        const cards = c.pileOf(poolRef).cards;
        const top = cards[cards.length - 1];
        if (top !== undefined) c.score(c.me, top, poolRef);
      }
    },
  ],

  // U051 (green): demand transfer one secret to activator's safe; if red & purple splayed right claim Mystery else splay red/purple right.
  U051: [
    (c: CardCtx) => {
      if (safeCards(c, c.activator).length >= safeLimit(c, c.activator)) return;
      const idx = chooseSafeIndex(c, c.me, "transfer_secret_to_activator");
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret !== undefined && safeguard(c, c.activator, secret, UZ.safe(c.me), c.me)) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      if (c.pile(c.me, "red").splay === "right" && c.pile(c.me, "purple").splay === "right") {
        c.claimSpecial(c.me, "unseen-mystery");
        return;
      }
      const eligible = (["red", "purple"] as const).filter((col) => c.canSplay(c.me, col, "right"));
      const color = chooseColor(c, eligible, { prompt: "splay_rp_right" });
      if (color !== null) c.splay(c.me, color, "right");
    },
  ],

  // U052 (blue): draw+meld value = any top green; draw+meld (own top yellow + 1); optional splay blue right.
  U052: [
    (c: CardCtx) => {
      const greenVals = c
        .activePlayers()
        .map((s) => c.topCard(s, "green"))
        .filter((id): id is CardId => id !== null)
        .map((id) => c.value(id));
      const val = chooseCardValue(c, greenVals, { prompt: "choose_top_green_val" });
      if (val !== null) c.drawAndMeld(c.me, val);
    },
    (c: CardCtx) => {
      const topYellow = c.topCard(c.me, "yellow");
      if (topYellow !== null) c.drawAndMeld(c.me, c.value(topYellow) + 1);
    },
    (c: CardCtx) => {
      maybeSplay(c, ["blue"], "right", { prompt: "splay_blue_right" });
    },
  ],

  // U053 (blue): return hand; draw+reveal+return two 6s -> distinct icons 2 => draw+score two 6s, 4 => draw 7; draw 6.
  U053: [
    (c: CardCtx) => {
      returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
    },
    (c: CardCtx) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const id = c.drawAndReveal(c.me, 6);
        if (id !== null) drawn.push(id);
      }
      returnAllInChosenOrder(c, c.me, drawn, "hand", { prompt: "return_two_sixes" });
      const distinctIcons = new Set<string>();
      for (const id of drawn) {
        for (const ic of c.slotIcons(id)) distinctIcons.add(ic);
      }
      if (distinctIcons.size === 2) drawAndScoreMany(c, c.me, 6, 2);
      if (distinctIcons.size === 4) c.draw(c.me, 7);
      c.draw(c.me, 6);
    },
  ],

  // U054 (purple): tuck hand card -> draw+tuck 4 -> score all board cards of one tucked color & splay right other; draw+tuck 4.
  U054: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1
          ? hand
          : c.chooseCards({ prompt: "tuck_hand", cards: hand, min: 1, max: 1 });
      if (picked === undefined || !c.tuck(c.me, picked, "hand")) return;
      const colA = c.colorOf(picked);
      const tuckedB = c.drawAndTuck(c.me, 4);
      const colB = tuckedB !== null ? c.colorOf(tuckedB) : colA;

      let scoreCol = colA;
      let splayCol = colB;
      if (colA !== colB) {
        const [chosen] = c.chooseOptions({
          prompt: "choose_score_color",
          options: [{ id: colA }, { id: colB }],
          min: 1,
          max: 1,
        });
        scoreCol = chosen === colB ? colB : colA;
        splayCol = scoreCol === colA ? colB : colA;
      }
      for (const id of [...c.pile(c.me, scoreCol).cards]) {
        c.score(c.me, id, "board_any");
      }
      c.splay(c.me, splayCol, "right");
    },
    (c: CardCtx) => {
      c.drawAndTuck(c.me, 4);
    },
  ],

  // U055 (purple): splay unsplayed non-purple color left & self-execute top, OR meld hand card & splay its color right.
  U055: [
    (c: CardCtx) => {
      const unsplayedNonPurple = c
        .colors()
        .filter((col) => col !== "purple" && c.pile(c.me, col).cards.length > 0 && c.pile(c.me, col).splay === "none");
      const hand = c.hand(c.me);
      const canSplayOpt = unsplayedNonPurple.length > 0;
      const canMeldOpt = hand.length > 0;
      if (!canSplayOpt && !canMeldOpt) return;

      const [mode] =
        canSplayOpt && canMeldOpt
          ? c.chooseOptions({
              prompt: "choose_u055_mode",
              options: [{ id: "splay_left_exec" }, { id: "meld_splay_right" }],
              min: 1,
              max: 1,
            })
          : [canSplayOpt ? "splay_left_exec" : "meld_splay_right"];

      if (mode === "splay_left_exec") {
        const color = chooseColor(c, unsplayedNonPurple, { prompt: "splay_non_purple_left" });
        if (color === null) return;
        c.splay(c.me, color, "left");
        const top = c.topCard(c.me, color);
        if (top !== null) c.selfExecute(c.me, top);
      } else {
        const [picked] =
          hand.length === 1
            ? hand
            : c.chooseCards({ prompt: "meld_and_splay_right", cards: hand, min: 1, max: 1 });
        if (picked !== undefined && c.meld(c.me, picked, "hand")) {
          c.splay(c.me, c.colorOf(picked), "right");
        }
      }
    },
  ],
};
