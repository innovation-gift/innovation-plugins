import {
  chooseCardValue,
  chooseColor,
  confirm,
  distinctValues,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  type CardCtx,
  type CardEffect,
  type Splay,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { safeCards, safeLimit, safeguard, safeguardAchievement } from "./helpers.js";

export const age6: Record<string, CardEffect[]> = {
  // U056 (red): splay red left/right/up; draw+tuck 6 -> if same splay as red, splay up else unsplay.
  U056: [
    (c: CardCtx) => {
      const dirs = (["left", "right", "up"] as const).filter((d) => c.canSplay(c.me, "red", d));
      if (dirs.length === 0) return;
      const [picked] =
        dirs.length === 1
          ? dirs
          : c.chooseOptions({
              prompt: "splay_red_dir",
              options: dirs.map((d) => ({ id: d })),
              min: 1,
              max: 1,
            });
      if (picked !== undefined) c.splay(c.me, "red", picked as Splay);
    },
    (c: CardCtx) => {
      const tucked = c.drawAndTuck(c.me, 6);
      if (tucked === null) return;
      const col = c.colorOf(tucked);
      const redSplay = c.pile(c.me, "red").splay;
      if (c.pile(c.me, col).splay === redSplay && redSplay !== "none") {
        c.splay(c.me, col, "up");
      } else {
        c.splay(c.me, col, "none");
      }
    },
  ],

  // U057 (red): demand activator picks color; unsplay it, meld bottom card, transfer bottom non-top card to activator's board.
  U057: [
    (c: CardCtx) => {
      const color = chooseColor(c, c.colors(), { seat: c.activator, prompt: "choose_unsplay_color" });
      if (color === null) return;
      c.splay(c.me, color, "none");
      const beforeMeld = c.pile(c.me, color).cards;
      if (beforeMeld.length > 0) {
        c.meld(c.me, beforeMeld[0]!, "board_bottom");
      }
      const afterMeld = c.pile(c.me, color).cards;
      if (afterMeld.length >= 2) {
        const bottomNonTop = afterMeld[0]!;
        if (c.transfer({ from: c.me, to: c.activator, card: bottomNonTop, source: "board_bottom", dest: "board_top" })) {
          c.markDemandTransferred();
        }
      }
    },
  ],

  // U058 (yellow): optional score or safeguard hand card; return a score card; draw+score value matching a score card.
  U058: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "score_or_safeguard_hand", cards: hand, min: 0, max: 1 });
      if (picked === undefined) return;
      const canSafe = safeCards(c, c.me).length < safeLimit(c, c.me);
      const [mode] = canSafe
        ? c.chooseOptions({ prompt: "choose_score_or_safe", options: [{ id: "score" }, { id: "safeguard" }], min: 1, max: 1 })
        : ["score"];
      if (mode === "safeguard") safeguard(c, c.me, picked, "hand");
      else c.score(c.me, picked, "hand");
    },
    (c: CardCtx) => {
      const score = c.scorePile(c.me);
      if (score.length === 0) return;
      const [picked] =
        score.length === 1 ? score : c.chooseCards({ prompt: "return_score", cards: score, min: 1, max: 1 });
      if (picked !== undefined) c.returnCard(c.me, picked, "score");
    },
    (c: CardCtx) => {
      const vals = distinctValues(c, c.scorePile(c.me));
      const val = chooseCardValue(c, vals, { prompt: "choose_score_val" });
      if (val !== null) c.drawAndScore(c.me, val);
    },
  ],

  // U059 (yellow): demand draw 6, reveal hand, activator chooses card to return; tuck top board + matching score cards of that color.
  U059: [
    (c: CardCtx) => {
      c.draw(c.me, 6);
      const hand = c.revealZone(c.me, "hand");
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1
          ? hand
          : c.chooseCards({ seat: c.activator, prompt: "choose_return_revealed", cards: hand, min: 1, max: 1 });
      if (picked === undefined || !c.returnCard(c.me, picked, "hand")) return;
      c.markDemandReturned();
      const color = c.colorOf(picked);
      const top = c.topCard(c.me, color);
      if (top !== null) c.tuck(c.me, top, "board_top");
      const scoreMatches = c.scorePile(c.me).filter((id) => c.colorOf(id) === color);
      const order =
        scoreMatches.length <= 1
          ? scoreMatches
          : c.chooseCards({
              prompt: "tuck_score_order",
              cards: scoreMatches,
              min: scoreMatches.length,
              max: scoreMatches.length,
              ordered: true,
            });
      for (const id of order) c.tuck(c.me, id, "score");
    },
  ],

  // U060 (green): draw+reveal 6 -> if top of its color has factory, tuck & draw+reveal 7 -> if 2nd has leaf, meld & draw 8.
  U060: [
    (c: CardCtx) => {
      const first = c.drawAndReveal(c.me, 6);
      if (first === null) return;
      const top = c.topCard(c.me, c.colorOf(first));
      if (top === null || !c.hasIcon(top, "factory")) return;
      c.tuck(c.me, first, "hand");
      const second = c.drawAndReveal(c.me, 7);
      if (second !== null && c.hasIcon(second, "leaf")) {
        c.meld(c.me, second, "hand");
        c.draw(c.me, 8);
      }
    },
  ],

  // U061 (green): safeguard achievement = score count -> if done, score matching hand cards; draw 6 per secret in safe.
  U061: [
    (c: CardCtx) => {
      const count = c.scorePile(c.me).length;
      if (count <= 0) return;
      if (!safeguardAchievement(c, c.me, count)) return;
      for (const id of c.hand(c.me).filter((card) => c.value(card) === count)) {
        c.score(c.me, id, "hand");
      }
    },
    (c: CardCtx) => {
      const secrets = safeCards(c, c.me).length;
      if (secrets > 0) drawMany(c, c.me, 6, secrets);
    },
  ],

  // U062 (blue): return a top board card, optionally repeat same color; draw 7 per return; if exactly one 7 returned, draw 8.
  U062: [
    (c: CardCtx) => {
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const [first] =
        tops.length === 1 ? tops : c.chooseCards({ prompt: "return_top_start", cards: tops, min: 1, max: 1 });
      if (first === undefined) return;
      const color = c.colorOf(first);
      const returned: CardId[] = [];
      if (c.returnCard(c.me, first, "board_top")) returned.push(first);
      for (let guard = 0; guard < 32; guard++) {
        const nextTop = c.topCard(c.me, color);
        if (nextTop === null) break;
        if (!confirm(c, "repeat_return_same_color")) break;
        if (!c.returnCard(c.me, nextTop, "board_top")) break;
        returned.push(nextTop);
      }
      if (returned.length > 0) drawMany(c, c.me, 7, returned.length);
      if (returned.filter((id) => c.value(id) === 7).length === 1) c.draw(c.me, 8);
    },
  ],

  // U063 (blue): demand reveal hand; draw+reveal three 7s, return 2 (ordered), optional splay remaining card's color right.
  U063: [
    (c: CardCtx) => {
      c.revealZone(c.me, "hand");
    },
    (c: CardCtx) => {
      const drawn: CardId[] = [];
      for (let i = 0; i < 3; i++) {
        const id = c.drawAndReveal(c.me, 7);
        if (id !== null) drawn.push(id);
      }
      if (drawn.length === 0) return;
      const toReturnCount = Math.min(2, drawn.length);
      const toReturn =
        toReturnCount <= 1
          ? drawn
          : c.chooseCards({
              prompt: "return_two_drawn_7",
              cards: drawn,
              min: toReturnCount,
              max: toReturnCount,
              ordered: true,
            });
      for (const id of toReturn) c.returnCard(c.me, id, "hand");
      const kept = drawn.find((id) => !toReturn.includes(id));
      if (kept !== undefined) maybeSplay(c, [c.colorOf(kept)], "right", { prompt: "splay_kept_right" });
    },
  ],

  // U064 (purple): reveal hand card, splay its color right, safeguard top of that color, safeguard achievement = secret + 1.
  U064: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1 ? hand : c.chooseCards({ prompt: "reveal_hand_card", cards: hand, min: 1, max: 1 });
      if (picked === undefined) return;
      c.reveal(c.me, picked, "hand");
      const color = c.colorOf(picked);
      c.splay(c.me, color, "right");
      const top = c.topCard(c.me, color);
      if (top !== null && safeguard(c, c.me, top, "board_top")) {
        safeguardAchievement(c, c.me, c.value(top) + 1);
      }
    },
  ],

  // U065 (purple): if hand >= 3, return one + splay its color right, tuck one, score one.
  U065: [
    (c: CardCtx) => {
      if (c.hand(c.me).length < 3) return;
      const [ret] = c.chooseCards({ prompt: "return_for_splay", cards: c.hand(c.me), min: 1, max: 1 });
      if (ret !== undefined && c.returnCard(c.me, ret, "hand")) {
        c.splay(c.me, c.colorOf(ret), "right");
      }
      const handAfterRet = c.hand(c.me);
      if (handAfterRet.length > 0) {
        const [tuckId] =
          handAfterRet.length === 1
            ? handAfterRet
            : c.chooseCards({ prompt: "tuck_hand", cards: handAfterRet, min: 1, max: 1 });
        if (tuckId !== undefined) c.tuck(c.me, tuckId, "hand");
      }
      const handAfterTuck = c.hand(c.me);
      if (handAfterTuck.length > 0) {
        const [scoreId] =
          handAfterTuck.length === 1
            ? handAfterTuck
            : c.chooseCards({ prompt: "score_hand", cards: handAfterTuck, min: 1, max: 1 });
        if (scoreId !== undefined) c.score(c.me, scoreId, "hand");
      }
    },
  ],
};
