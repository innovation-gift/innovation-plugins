import {
  distinctValues,
  drawAndScoreMany,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  selectTopNByValue,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { UZ } from "../model.js";
import { chooseSafeIndex, safeCards, safeLimit, safeguard, safeguardAchievement } from "./helpers.js";

export const age10: Record<string, CardEffect[]> = {
  // U096 (red): demand achieve one secret (by index) into activator's achievements via achieveCard; optional splay yellow up.
  U096: [
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "give_secret_to_ach");
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret !== undefined && c.achieveCard(c.activator, secret, UZ.safe(c.me), c.me)) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      maybeSplay(c, ["yellow"], "up", { prompt: "splay_yellow_up" });
    },
  ],

  // U097 (red): demand meld card from activator's score pile (by index); draw+score three 10s.
  U097: [
    (c: CardCtx) => {
      const actScore = c.scorePile(c.activator);
      if (actScore.length === 0) return;
      const idx =
        actScore.length === 1
          ? 0
          : Number(
              c.chooseOptions({
                prompt: "meld_act_score_idx",
                options: actScore.map((_id, i) => ({ id: String(i) })),
                min: 1,
                max: 1,
              })[0],
            );
      const card = actScore[idx];
      if (card !== undefined) c.meld(c.me, card, "score", c.activator);
    },
    (c: CardCtx) => {
      drawAndScoreMany(c, c.me, 10, 3);
    },
  ],

  // U098 (yellow): optional splay green up; meld non-yellow top clock card from opponent & self-execute it, else draw 11.
  U098: [
    (c: CardCtx) => {
      maybeSplay(c, ["green"], "up", { prompt: "splay_green_up" });
    },
    (c: CardCtx) => {
      const entries: Array<{ owner: string; card: CardId }> = [];
      for (const opp of c.opponents(c.me)) {
        for (const { color, card } of c.topCards(opp)) {
          if (color !== "yellow" && c.hasIcon(card, "clock")) entries.push({ owner: opp, card });
        }
      }
      if (entries.length === 0) {
        c.draw(c.me, 11);
        return;
      }
      const [picked] =
        entries.length === 1
          ? [entries[0]!.card]
          : c.chooseCards({ prompt: "meld_opp_clock_top", cards: entries.map((e) => e.card), min: 1, max: 1 });
      const entry = entries.find((e) => e.card === picked);
      if (entry && c.meld(c.me, entry.card, "board_top", entry.owner)) {
        c.selfExecute(c.me, entry.card);
      } else {
        c.draw(c.me, 11);
      }
    },
  ],

  // U099 (yellow): ascending 1..maxAge, if value absent from own top cards and score pile, draw+score that value.
  U099: [
    (c: CardCtx) => {
      for (let val = 1; val <= c.maxAge(); val++) {
        const hasTop = c.topCards(c.me).some((t) => c.value(t.card) === val);
        const hasScore = c.scorePile(c.me).some((id) => c.value(id) === val);
        if (!hasTop && !hasScore) c.drawAndScore(c.me, val);
      }
    },
  ],

  // U100 (green): return entire score pile -> draw+score a 10 per distinct value returned; optional splay red up.
  U100: [
    (c: CardCtx) => {
      const returned = returnAllInChosenOrder(c, c.me, c.scorePile(c.me), "score", { prompt: "return_all_score" });
      const distinctCount = distinctValues(c, returned).length;
      if (distinctCount > 0) drawAndScoreMany(c, c.me, 10, distinctCount);
    },
    (c: CardCtx) => {
      maybeSplay(c, ["red"], "up", { prompt: "splay_red_up" });
    },
  ],

  // U101 (green): optional achieve a secret (by index) via achieveCard; optional splay purple up.
  U101: [
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "achieve_secret", { optional: true });
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret !== undefined) c.achieveCard(c.me, secret, UZ.safe(c.me));
    },
    (c: CardCtx) => {
      maybeSplay(c, ["purple"], "up", { prompt: "splay_purple_up" });
    },
  ],

  // U102 (blue): demand give 2 highest secrets (by index) to activator's safe, 2 highest score cards to activator, meld 2 lowest score cards.
  U102: [
    (c: CardCtx) => {
      for (let i = 0; i < 2; i++) {
        if (safeCards(c, c.activator).length >= safeLimit(c, c.activator)) break;
        const safe = safeCards(c, c.me);
        if (safe.length === 0) break;
        const maxVal = Math.max(...safe.map((id) => c.value(id)));
        const idx = chooseSafeIndex(c, c.me, `give_high_secret_${i}`, { filter: (id) => c.value(id) === maxVal });
        if (idx === null) break;
        const secret = safe[idx];
        if (secret !== undefined && safeguard(c, c.activator, secret, UZ.safe(c.me), c.me)) {
          c.markDemandTransferred();
        }
      }

      const hi = selectTopNByValue(c, c.scorePile(c.me), 2, "highest");
      const hiChosen = [...hi.guaranteed];
      if (hi.needFromTied > 0) {
        hiChosen.push(
          ...c.chooseCards({
            prompt: "give_tied_high_score",
            cards: hi.tied,
            min: hi.needFromTied,
            max: hi.needFromTied,
          }),
        );
      }
      for (const id of hiChosen) {
        if (c.transfer({ from: c.me, to: c.activator, card: id, source: "score", dest: "score" })) {
          c.markDemandTransferred();
        }
      }

      const lo = selectTopNByValue(c, c.scorePile(c.me), 2, "lowest");
      const loChosen = [...lo.guaranteed];
      if (lo.needFromTied > 0) {
        loChosen.push(
          ...c.chooseCards({
            prompt: "meld_tied_low_score",
            cards: lo.tied,
            min: lo.needFromTied,
            max: lo.needFromTied,
            ordered: true,
          }),
        );
      }
      const meldOrder =
        loChosen.length <= 1
          ? loChosen
          : c.chooseCards({
              prompt: "meld_low_score_order",
              cards: loChosen,
              min: loChosen.length,
              max: loChosen.length,
              ordered: true,
            });
      for (const id of meldOrder) c.meld(c.me, id, "score");
    },
  ],

  // U103 (blue): optional place top board card on deck top + optional meld hand card (repeat if either done); draw 11 per empty color.
  U103: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 24; guard++) {
        let didEither = false;
        const tops = c.topCards(c.me).map((t) => t.card);
        if (tops.length > 0) {
          const [topPick] = c.chooseCards({ prompt: "place_top_on_deck", cards: tops, min: 0, max: 1 });
          if (topPick !== undefined && c.placeOnTopOfDeck(c.me, topPick, "board_top")) didEither = true;
        }
        const hand = c.hand(c.me);
        if (hand.length > 0) {
          const [handPick] = c.chooseCards({ prompt: "meld_hand_card", cards: hand, min: 0, max: 1 });
          if (handPick !== undefined && c.meld(c.me, handPick, "hand")) didEither = true;
        }
        if (!didEither) break;
      }
    },
    (c: CardCtx) => {
      const missingColors = c.colors().filter((col) => c.pile(c.me, col).cards.length === 0).length;
      if (missingColors > 0) drawMany(c, c.me, 11, missingColors);
    },
  ],

  // U104 (purple): return top/bottom board card -> achieve matching-value secret (by index) & safeguard pool achievement -> repeat if done.
  U104: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 16; guard++) {
        const edgeCards: CardId[] = [];
        for (const col of c.colors()) {
          const pile = c.pile(c.me, col).cards;
          if (pile.length === 0) continue;
          edgeCards.push(pile[0]!);
          if (pile.length > 1) edgeCards.push(pile[pile.length - 1]!);
        }
        if (edgeCards.length === 0) break;
        const [ret] =
          edgeCards.length === 1
            ? edgeCards
            : c.chooseCards({ prompt: "return_edge_card", cards: edgeCards, min: 1, max: 1 });
        if (ret === undefined) break;
        const val = c.value(ret);
        const col = c.colorOf(ret);
        const isTop = c.topCard(c.me, col) === ret;
        if (!c.returnCard(c.me, ret, isTop ? "board_top" : "board_bottom")) break;

        const secIdx = chooseSafeIndex(c, c.me, "achieve_matching_secret", { filter: (id) => c.value(id) === val });
        let achieved = false;
        if (secIdx !== null) {
          const sec = safeCards(c, c.me)[secIdx];
          if (sec !== undefined) achieved = c.achieveCard(c.me, sec, UZ.safe(c.me));
        }

        let safeguarded = false;
        const avail = c.availableAchievementAges();
        if (avail.length > 0 && safeCards(c, c.me).length < safeLimit(c, c.me)) {
          const age =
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
          safeguarded = safeguardAchievement(c, c.me, age);
        }
        if (!achieved || !safeguarded) break;
      }
    },
  ],

  // U105 (purple): 3 in score -> eliminate; 7 in hand -> win; meld 2, score 4 from hand, splay blue up.
  U105: [
    (c: CardCtx) => {
      if (c.scorePile(c.me).some((id) => c.value(id) === 3)) c.eliminate(c.me);
    },
    (c: CardCtx) => {
      if (c.hand(c.me).some((id) => c.value(id) === 7)) {
        c.revealZone(c.me, "hand");
        c.win(c.me);
      }
    },
    (c: CardCtx) => {
      const h1 = c.hand(c.me);
      const meldCount = Math.min(2, h1.length);
      if (meldCount > 0) {
        const picked =
          meldCount <= 1
            ? h1
            : c.chooseCards({ prompt: "meld_two_hand", cards: h1, min: meldCount, max: meldCount, ordered: true });
        for (const id of picked) c.meld(c.me, id, "hand");
      }
      const h2 = c.hand(c.me);
      const scoreCount = Math.min(4, h2.length);
      if (scoreCount > 0) {
        const picked =
          h2.length <= scoreCount
            ? h2
            : c.chooseCards({ prompt: "score_four_hand", cards: h2, min: scoreCount, max: scoreCount });
        for (const id of picked) c.score(c.me, id, "hand");
      }
      c.splay(c.me, "blue", "up");
    },
  ],
};
