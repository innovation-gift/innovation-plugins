import {
  chooseColor,
  drawMany,
  extremeCards,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, PileRef } from "@innovation/engine";
import { UZ } from "../model.ts";
import {
  chooseSafeIndex,
  drawAndSafeguard,
  safeCards,
  safeguard,
  safeguardAchievement,
  seatOnRight,
} from "./helpers.ts";

type LegendState = {
  color: string;
  totalScored: number;
  phase: "after_exec";
};

export const age4: Record<string, CardEffect[]> = {
  // U036 (red): demand activator picks color; return hand card of it -> transfer top board card of it to activator; optional splay red right.
  U036: [
    (c: CardCtx) => {
      const color = chooseColor(c, c.colors(), { seat: c.activator, prompt: "choose_return_color" });
      if (color === null) return;
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      if (matching.length === 0) {
        if (c.hand(c.me).length > 0) c.revealZone(c.me, "hand");
        return;
      }
      const [picked] =
        matching.length === 1
          ? matching
          : c.chooseCards({ prompt: `return_${color}`, cards: matching, min: 1, max: 1 });
      if (picked === undefined || !c.returnCard(c.me, picked, "hand")) return;
      c.markDemandReturned();
      const top = c.topCard(c.me, color);
      if (top !== null && c.transfer({ from: c.me, to: c.activator, card: top, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      maybeSplay(c, ["red"], "right", { prompt: "splay_red_right" });
    },
  ],

  // U037 (red): demand return all non-highest hand and score cards; if U037 is top red on board, return all own red board cards.
  U037: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length > 0) {
        const highestHand = new Set(extremeCards(c, hand, "highest"));
        const toReturn = hand.filter((id) => !highestHand.has(id));
        if (returnAllInChosenOrder(c, c.me, toReturn, "hand", { prompt: "return_non_highest_hand" }).length > 0) {
          c.markDemandReturned();
        }
      }
      const score = c.scorePile(c.me);
      if (score.length > 0) {
        const highestScore = new Set(extremeCards(c, score, "highest"));
        const toReturn = score.filter((id) => !highestScore.has(id));
        if (returnAllInChosenOrder(c, c.me, toReturn, "score", { prompt: "return_non_highest_score" }).length > 0) {
          c.markDemandReturned();
        }
      }
    },
    (c: CardCtx) => {
      if (c.topCard(c.me, "red") !== "U037") return;
      returnAllInChosenOrder(c, c.me, c.pile(c.me, "red").cards, "board_any", { prompt: "return_red_board" });
    },
  ],

  // U038 (yellow): transfer hand/score card to right opponent's board or claim Folklore; splay yellow right+unsplay purple or vice versa.
  U038: [
    (c: CardCtx) => {
      const right = seatOnRight(c, c.me);
      const handSet = new Set(c.hand(c.me));
      const pool = [...c.hand(c.me), ...c.scorePile(c.me)];
      let transferred = false;
      if (right !== null && pool.length > 0) {
        const [picked] =
          pool.length === 1
            ? pool
            : c.chooseCards({ prompt: "give_to_right_board", cards: pool, min: 1, max: 1 });
        if (picked !== undefined) {
          transferred = c.transfer({
            from: c.me,
            to: right,
            card: picked,
            source: handSet.has(picked) ? "hand" : "score",
            dest: "board_top",
          });
        }
      }
      if (!transferred) c.claimSpecial(c.me, "unseen-folklore");
    },
    (c: CardCtx) => {
      const [mode] = c.chooseOptions({
        prompt: "splay_unsplay_yp",
        options: [{ id: "yellow_right_purple_none" }, { id: "purple_right_yellow_none" }],
        min: 1,
        max: 1,
      });
      if (mode === "yellow_right_purple_none") {
        c.splay(c.me, "yellow", "right");
        c.splay(c.me, "purple", "none");
      } else if (mode === "purple_right_yellow_none") {
        c.splay(c.me, "purple", "right");
        c.splay(c.me, "yellow", "none");
      }
    },
  ],

  // U039 (yellow): move a secret to achievement pool & draw val+1; else safeguard achievement = top red value.
  U039: [
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "secret_to_pool");
      if (idx !== null) {
        const secret = safeCards(c, c.me)[idx];
        if (
          secret !== undefined &&
          c.transfer({
            from: c.me,
            to: c.me,
            card: secret,
            source: UZ.safe(c.me),
            dest: Z.pool(c.age(secret)),
          })
        ) {
          c.draw(c.me, c.value(secret) + 1);
          return;
        }
      }
      const topRed = c.topCard(c.me, "red");
      if (topRed !== null) safeguardAchievement(c, c.me, c.value(topRed));
    },
  ],

  // U040 (green): demand reveal hand, activator chooses card to meld, reveal score, activator picks revealed card to force-self-execute.
  U040: [
    (c: CardCtx) => {
      const revealedHand = c.revealZone(c.me, "hand");
      if (revealedHand.length > 0) {
        const [pickMeld] =
          revealedHand.length === 1
            ? revealedHand
            : c.chooseCards({
                seat: c.activator,
                prompt: "choose_meld_revealed",
                cards: revealedHand,
                min: 1,
                max: 1,
              });
        if (pickMeld !== undefined) c.meld(c.me, pickMeld, "hand");
      }
      const revealedScore = c.revealZone(c.me, "score");
      const allRevealed = [...new Set([...revealedHand, ...revealedScore])];
      if (allRevealed.length === 0) return;
      const [pickExec] =
        allRevealed.length === 1
          ? allRevealed
          : c.chooseCards({
              seat: c.activator,
              prompt: "choose_force_self_exec",
              cards: allRevealed,
              min: 1,
              max: 1,
            });
      if (pickExec !== undefined) {
        c.selfExecute(c.me, pickExec, { forceOptional: true });
      }
    },
  ],

  // U041 (green): draw+meld 3, 2, 1; if 3 crowns score age-5 decks; if >=2 crowns splay green & blue right.
  U041: [
    (c: CardCtx) => {
      const melded: CardId[] = [];
      for (const age of [3, 2, 1]) {
        const card = c.drawAndMeld(c.me, age);
        if (card !== null) melded.push(card);
      }
      const crownCount = melded.filter((id) => c.hasIcon(id, "crown")).length;
      if (melded.length === 3 && crownCount === 3) {
        const decks = c.query<PileRef[]>("base.decksForAge", { age: 5 });
        for (const deck of decks) {
          for (const id of [...c.pileOf(deck).cards]) {
            c.score(c.me, id, deck);
          }
        }
      }
      if (crownCount >= 2) {
        c.splay(c.me, "green", "right");
        c.splay(c.me, "blue", "right");
      }
    },
  ],

  // U042 (blue): score a hand card or draw 4; return 2 hand cards -> draw (sum of leaf + bulb icons on them).
  U042: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) {
        c.draw(c.me, 4);
        return;
      }
      const [mode] = c.chooseOptions({
        prompt: "score_or_draw_4",
        options: [{ id: "score" }, { id: "draw_4" }],
        min: 1,
        max: 1,
      });
      if (mode === "score") {
        const [picked] =
          hand.length === 1
            ? hand
            : c.chooseCards({ prompt: "score_hand", cards: hand, min: 1, max: 1 });
        if (picked !== undefined) c.score(c.me, picked, "hand");
      } else {
        c.draw(c.me, 4);
      }
    },
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length < 2) return;
      const picked = c.chooseCards({ prompt: "return_two_hand", cards: hand, min: 2, max: 2, ordered: true });
      const returned: CardId[] = [];
      for (const id of picked) {
        if (c.returnCard(c.me, id, "hand")) returned.push(id);
      }
      if (returned.length === 2) {
        let iconSum = 0;
        for (const id of returned) {
          for (const ic of c.slotIcons(id)) {
            if (ic === "leaf" || ic === "bulb") iconSum++;
          }
        }
        c.draw(c.me, Math.max(1, iconSum));
      }
    },
  ],

  // U043 (blue): draw+safeguard 4 OR draw+reveal (secret+1), on red/purple meld another secret & safeguard drawn.
  U043: [
    (c: CardCtx) => {
      const safe = safeCards(c, c.me);
      const [mode] =
        safe.length === 0
          ? ["draw_safeguard_4"]
          : c.chooseOptions({
              prompt: "choose_prophecy_mode",
              options: [{ id: "draw_safeguard_4" }, { id: "draw_reveal_higher" }],
              min: 1,
              max: 1,
            });
      if (mode === "draw_safeguard_4") {
        drawAndSafeguard(c, c.me, 4);
        return;
      }
      const chosenIdx = chooseSafeIndex(c, c.me, "choose_secret_base");
      if (chosenIdx === null) return;
      const chosenSecret = safeCards(c, c.me)[chosenIdx];
      if (chosenSecret === undefined) return;
      const drawn = c.drawAndReveal(c.me, c.value(chosenSecret) + 1);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      if (color !== "red" && color !== "purple") return;
      const otherIdx = chooseSafeIndex(c, c.me, "meld_other_secret", {
        filter: (_id, idx) => idx !== chosenIdx,
      });
      if (otherIdx === null) return;
      const otherSecret = safeCards(c, c.me)[otherIdx];
      if (otherSecret !== undefined && c.meld(c.me, otherSecret, UZ.safe(c.me))) {
        safeguard(c, c.me, drawn, "hand");
      }
    },
  ],

  // U044 (purple): return top castle card of each color (if none, meld score card & draw+score 4); draw 4 per 4 in score.
  U044: [
    (c: CardCtx) => {
      const castleTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "castle"));
      const returned = returnAllInChosenOrder(c, c.me, castleTops, "board_top", { prompt: "return_castle_tops" });
      if (returned.length === 0) {
        const score = c.scorePile(c.me);
        if (score.length > 0) {
          const [picked] =
            score.length === 1
              ? score
              : c.chooseCards({ prompt: "meld_from_score", cards: score, min: 1, max: 1 });
          if (picked !== undefined) c.meld(c.me, picked, "score");
        }
        c.drawAndScore(c.me, 4);
      }
    },
    (c: CardCtx) => {
      const fours = c.scorePile(c.me).filter((id) => c.value(id) === 4).length;
      if (fours > 0) drawMany(c, c.me, 4, fours);
    },
  ],

  // U045 (purple): pick non-purple color, self-execute top, then score top; repeat while scored < 9 points.
  U045: [
    (c: CardCtx) => {
      const key = `U045_${c.me}`;
      const state = c.scopeData<LegendState | null>(key);

      if (state == null) {
        const nonPurple = c.colors().filter((col) => col !== "purple");
        const color = chooseColor(c, nonPurple, { prompt: "choose_legend_color" });
        if (color === null) return;
        const top = c.topCard(c.me, color);
        if (top === null) return;
        c.setScopeData(key, { color, totalScored: 0, phase: "after_exec" });
        if (c.selfExecute(c.me, top, { resumeAfter: true })) return;
        // Fallback when top has no effects or max depth reached: proceed straight to scoring loop below.
      }

      const active = c.scopeData<LegendState | null>(key);
      if (active == null) return;
      let total = active.totalScored;
      const color = active.color;

      for (let guard = 0; guard < 16; guard++) {
        const topToScore = c.topCard(c.me, color);
        if (topToScore === null || !c.score(c.me, topToScore, "board_top")) {
          c.setScopeData(key, null);
          return;
        }
        total += c.value(topToScore);
        if (total >= 9) {
          c.setScopeData(key, null);
          return;
        }
        const nextTop = c.topCard(c.me, color);
        if (nextTop === null) {
          c.setScopeData(key, null);
          return;
        }
        c.setScopeData(key, { color, totalScored: total, phase: "after_exec" });
        if (c.selfExecute(c.me, nextTop, { resumeAfter: true })) return;
      }
      c.setScopeData(key, null);
    },
  ],
};
