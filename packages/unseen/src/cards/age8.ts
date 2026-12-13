import {
  chooseCardValue,
  chooseColor,
  distinctValues,
  drawMany,
  extremeCards,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, PileRef } from "@innovation/engine";
import { UZ } from "../model.ts";
import { chooseSafeIndex, safeCards, safeLimit, safeguard, safeguardAchievement } from "./helpers.ts";

export const age8: Record<string, CardEffect[]> = {
  // U076 (red): demand tuck all secrets (by index order); safeguard bottom purple board card.
  U076: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 32; guard++) {
        const idx = chooseSafeIndex(c, c.me, "tuck_secret");
        if (idx === null) break;
        const secret = safeCards(c, c.me)[idx];
        if (secret === undefined || !c.tuck(c.me, secret, UZ.safe(c.me))) break;
      }
    },
    (c: CardCtx) => {
      const bottom = c.pile(c.me, "purple").cards[0];
      if (bottom !== undefined) safeguard(c, c.me, bottom, "board_bottom");
    },
  ],

  // U077 (red): safeguard all pool achievements OR secrets->hand OR hand->pool; splay a left-splayed color up.
  U077: [
    (c: CardCtx) => {
      const [mode] = c.chooseOptions({
        prompt: "choose_u077_mode",
        options: [{ id: "safeguard_all_pool" }, { id: "secrets_to_hand" }, { id: "hand_to_pool" }],
        min: 1,
        max: 1,
      });
      if (mode === "safeguard_all_pool") {
        while (safeCards(c, c.me).length < safeLimit(c, c.me)) {
          const avail = c.availableAchievementAges();
          if (avail.length === 0) break;
          const picked =
            avail.length === 1
              ? avail[0]!
              : Number(
                  c.chooseOptions({
                    prompt: "safeguard_pool_age",
                    options: avail.map((a) => ({ id: String(a) })),
                    min: 1,
                    max: 1,
                  })[0],
                );
          if (!safeguardAchievement(c, c.me, picked)) break;
        }
      } else if (mode === "secrets_to_hand") {
        for (const id of [...safeCards(c, c.me)]) {
          c.transfer({ from: c.me, to: c.me, card: id, source: UZ.safe(c.me), dest: "hand" });
        }
      } else if (mode === "hand_to_pool") {
        for (const id of [...c.hand(c.me)]) {
          c.transfer({ from: c.me, to: c.me, card: id, source: "hand", dest: Z.pool(c.age(id)) });
        }
      }
    },
    (c: CardCtx) => {
      const leftColors = c.colors().filter((col) => c.pile(c.me, col).splay === "left");
      const col = chooseColor(c, leftColors, { prompt: "splay_left_to_up" });
      if (col !== null) c.splay(c.me, col, "up");
    },
  ],

  // U078 (yellow): demand transfer highest top card without clock to activator's board & unsplay its color; unsplay most-visible color.
  U078: [
    (c: CardCtx) => {
      const noClock = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "clock"));
      const highest = extremeCards(c, noClock, "highest");
      if (highest.length === 0) return;
      const [picked] =
        highest.length === 1
          ? highest
          : c.chooseCards({ prompt: "give_highest_no_clock", cards: highest, min: 1, max: 1 });
      if (picked === undefined) return;
      const col = c.colorOf(picked);
      if (c.transferTopCard(c.me, c.activator, col, "board_top") !== null) {
        c.markDemandTransferred();
        c.splay(c.me, col, "none");
      }
    },
    (c: CardCtx) => {
      const counts = c.colors().map((col) => ({ col, n: c.visibleCardCount(c.me, col) }));
      const best = Math.max(...counts.map((e) => e.n));
      if (best <= 0) return;
      const tied = counts.filter((e) => e.n === best).map((e) => e.col);
      const col = chooseColor(c, tied, { prompt: "unsplay_most_visible" });
      if (col !== null) c.splay(c.me, col, "none");
    },
  ],

  // U079 (yellow): draw+tuck 8; if factory score it, else draw+meld 8 and repeat if its value is 8.
  U079: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 32; guard++) {
        const tucked = c.drawAndTuck(c.me, 8);
        if (tucked === null) break;
        if (c.hasIcon(tucked, "factory")) {
          c.score(c.me, tucked, "board_bottom");
          break;
        }
        const melded = c.drawAndMeld(c.me, 8);
        if (melded === null || c.value(melded) !== 8) break;
      }
    },
  ],

  // U080 (green): optional: bottom of each color->hand, OR tuck entire score pile, OR score all hand cards of one value.
  U080: [
    (c: CardCtx) => {
      const [mode] = c.chooseOptions({
        prompt: "choose_u080_mode",
        options: [{ id: "bottoms_to_hand" }, { id: "tuck_all_score" }, { id: "score_hand_value" }],
        min: 0,
        max: 1,
      });
      if (mode === "bottoms_to_hand") {
        for (const col of c.colors()) {
          const bottom = c.pile(c.me, col).cards[0];
          if (bottom !== undefined) {
            c.transfer({ from: c.me, to: c.me, card: bottom, source: "board_bottom", dest: "hand" });
          }
        }
      } else if (mode === "tuck_all_score") {
        const score = c.scorePile(c.me);
        const order =
          score.length <= 1
            ? score
            : c.chooseCards({ prompt: "tuck_score_order", cards: score, min: score.length, max: score.length, ordered: true });
        for (const id of order) c.tuck(c.me, id, "score");
      } else if (mode === "score_hand_value") {
        const vals = distinctValues(c, c.hand(c.me));
        const val = chooseCardValue(c, vals, { prompt: "choose_score_val" });
        if (val !== null) {
          for (const id of c.hand(c.me).filter((card) => c.value(card) === val)) {
            c.score(c.me, id, "hand");
          }
        }
      }
    },
  ],

  // U081 (green): choose opponent -> they move a hand card to your board -> delegated selfExecute with visibility stack.
  U081: [
    (c: CardCtx) => {
      const key = `U081_pending_${c.me}`;
      const pending = c.scopeData<number>(key) ?? 0;
      if (pending > 0) {
        c.setScopeData(key, pending - 1);
        c.op("unseenPopDelegatedViewer", {});
        return;
      }

      const opps = c.opponents(c.me);
      if (opps.length === 0) return;
      const [opp] =
        opps.length === 1
          ? opps
          : c.chooseOptions({
              prompt: "choose_hitchhiker",
              options: opps.map((s) => ({ id: s })),
              min: 1,
              max: 1,
            });
      if (opp === undefined) return;
      const oppHand = c.hand(opp);
      if (oppHand.length === 0) return;
      const [picked] =
        oppHand.length === 1
          ? oppHand
          : c.chooseCards({ seat: opp, prompt: "give_board_card", cards: oppHand, min: 1, max: 1 });
      if (picked === undefined) return;
      if (!c.transfer({ from: opp, to: c.me, card: picked, source: "hand", dest: "board_top" })) return;
      if (c.selfExecute(c.me, picked, { decisionSeat: opp, resumeAfter: true })) {
        c.setScopeData(key, pending + 1);
        c.op("unseenPushDelegatedViewer", { owner: c.me, viewer: opp });
      }
    },
  ],

  // U082 (blue): unsplay one color OR splay up an unsplayed color & draw 9.
  U082: [
    (c: CardCtx) => {
      const splayed = c.colors().filter((col) => c.pile(c.me, col).splay !== "none");
      const unsplayed = c.colors().filter((col) => c.pile(c.me, col).splay === "none" && c.canSplay(c.me, col, "up"));
      const [mode] = c.chooseOptions({
        prompt: "choose_u082_mode",
        options: [{ id: "unsplay" }, { id: "splay_up_draw_9" }],
        min: 1,
        max: 1,
      });
      if (mode === "unsplay") {
        const col = chooseColor(c, splayed, { prompt: "choose_unsplay_color" });
        if (col !== null) c.splay(c.me, col, "none");
      } else if (mode === "splay_up_draw_9") {
        const col = chooseColor(c, unsplayed, { prompt: "choose_splay_up_color" });
        if (col !== null) c.splay(c.me, col, "up");
        c.draw(c.me, 9);
      }
    },
  ],

  // U083 (blue): draw+reveal two 9s; return 1-2 (ordered); if 2 returned, reveal top of ordered 10 deck & draw 10 on color match.
  U083: [
    (c: CardCtx) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 2; i++) {
        const id = c.drawAndReveal(c.me, 9);
        if (id !== null) drawn.push(id);
      }
      if (drawn.length === 0) return;
      const toReturn =
        drawn.length === 1
          ? drawn
          : c.chooseCards({ prompt: "return_drawn_9", cards: drawn, min: 1, max: drawn.length, ordered: true });
      const returnedColors = new Set<string>();
      let returnedCount = 0;
      for (const id of toReturn) {
        if (c.returnCard(c.me, id, "hand")) {
          returnedCount++;
          returnedColors.add(c.colorOf(id));
        }
      }
      if (returnedCount < 2) return;
      const decks = c.query<PileRef[]>("unseen.orderedDecksForAge", { age: 10 });
      for (const deck of decks) {
        const cards = c.pileOf(deck).cards;
        const top = cards[cards.length - 1];
        if (top !== undefined) {
          c.reveal(c.me, top, deck);
          if (returnedColors.has(c.colorOf(top))) c.draw(c.me, 10);
          return;
        }
      }
    },
  ],

  // U084 (purple): demand exchange hand with activator's lowest hand cards; optional score all hand cards of one value + top purple.
  U084: [
    (c: CardCtx) => {
      const lowestAct = extremeCards(c, c.hand(c.activator), "lowest");
      if (
        c.exchange(
          { seat: c.me, zone: "hand", cards: c.hand(c.me) },
          { seat: c.activator, zone: "hand", cards: lowestAct },
        )
      ) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      const vals = distinctValues(c, c.hand(c.me));
      const val = chooseCardValue(c, vals, { prompt: "choose_score_hand_val", optional: true });
      if (val === null) return;
      let scoredAny = false;
      for (const id of c.hand(c.me).filter((card) => c.value(card) === val)) {
        if (c.score(c.me, id, "hand")) scoredAny = true;
      }
      if (scoredAny) {
        const topPurple = c.topCard(c.me, "purple");
        if (topPurple !== null) c.score(c.me, topPurple, "board_top");
      }
    },
  ],

  // U085 (purple): reveal highest score card -> splay its color up & safeguard it; draw 8 per color splayed up.
  U085: [
    (c: CardCtx) => {
      const highest = extremeCards(c, c.scorePile(c.me), "highest");
      if (highest.length === 0) return;
      const [picked] =
        highest.length === 1
          ? highest
          : c.chooseCards({ prompt: "reveal_highest_score", cards: highest, min: 1, max: 1 });
      if (picked === undefined) return;
      c.reveal(c.me, picked, "score");
      c.splay(c.me, c.colorOf(picked), "up");
      safeguard(c, c.me, picked, "score");
    },
    (c: CardCtx) => {
      const upCount = c.colors().filter((col) => c.pile(c.me, col).splay === "up").length;
      if (upCount > 0) drawMany(c, c.me, 8, upCount);
    },
  ],
};
