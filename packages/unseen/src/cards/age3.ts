import {
  chooseCardValue,
  chooseColor,
  confirm,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, PileRef } from "@innovation/engine";
import { UZ } from "../model.js";
import {
  chooseSafeIndex,
  safeCards,
  safeguard,
  safeguardAchievement,
  seatOnRight,
} from "./helpers.js";

export const age3: Record<string, CardEffect[]> = {
  // U026 (red): demand unsplay a splayed color & transfer its top card to activator's score; optional splay red/green left.
  U026: [
    (c: CardCtx) => {
      const splayed = c.colors().filter((col) => c.pile(c.me, col).splay !== "none");
      if (splayed.length === 0) return;
      const color = chooseColor(c, splayed, { prompt: "unsplay_color" });
      if (color === null || !c.splay(c.me, color, "none")) return;
      const top = c.topCard(c.me, color);
      if (top !== null && c.transfer({ from: c.me, to: c.activator, card: top, source: "board_top", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      maybeSplay(c, ["red", "green"], "left", { prompt: "splay_rg_left" });
    },
  ],

  // U027 (red): pick a value with 2-3 cards across hand+score & give to right opponent's score; optional score 2-3 from hand.
  U027: [
    (c: CardCtx) => {
      const right = seatOnRight(c, c.me);
      if (right === null) return;
      const hand = c.hand(c.me);
      const score = c.scorePile(c.me);
      const byVal = new Map<number, { hand: CardId[]; score: CardId[] }>();
      for (const id of hand) {
        const v = c.value(id);
        const entry = byVal.get(v) ?? { hand: [], score: [] };
        entry.hand.push(id);
        byVal.set(v, entry);
      }
      for (const id of score) {
        const v = c.value(id);
        const entry = byVal.get(v) ?? { hand: [], score: [] };
        entry.score.push(id);
        byVal.set(v, entry);
      }
      const eligibleValues = [...byVal.entries()]
        .filter(([, group]) => {
          const total = group.hand.length + group.score.length;
          return total === 2 || total === 3;
        })
        .map(([v]) => v);
      const val = chooseCardValue(c, eligibleValues, { prompt: "choose_two_or_three_val" });
      if (val === null) return;
      const group = byVal.get(val)!;
      for (const id of group.hand) c.transfer({ from: c.me, to: right, card: id, source: "hand", dest: "score" });
      for (const id of group.score) c.transfer({ from: c.me, to: right, card: id, source: "score", dest: "score" });
    },
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length < 2) return;
      if (!confirm(c, "score_two_or_three")) return;
      const max = Math.min(3, hand.length);
      const picked =
        hand.length === 2
          ? hand
          : c.chooseCards({ prompt: "choose_score_2_3", cards: hand, min: 2, max });
      for (const id of picked) c.score(c.me, id, "hand");
    },
  ],

  // U028 (yellow): optional tuck 1 hand card per color -> if yellow or expansion tucked, draw two 3s; optional splay yellow/blue left.
  U028: [
    (c: CardCtx) => {
      let bonus = false;
      for (const color of c.colors()) {
        const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
        if (matching.length === 0) continue;
        const [picked] = c.chooseCards({ prompt: `tuck_${color}`, cards: matching, min: 0, max: 1 });
        if (picked !== undefined && c.tuck(c.me, picked, "hand")) {
          if (color === "yellow" || c.setOf(picked) !== "base") bonus = true;
        }
      }
      if (bonus) drawMany(c, c.me, 3, 2);
    },
    (c: CardCtx) => {
      maybeSplay(c, ["yellow", "blue"], "left", { prompt: "splay_yb_left" });
    },
  ],

  // U029 (yellow): demand tuck hand card + return top of its color (repeat while done, else draw 3); optional tuck any of one color.
  U029: [
    (c: CardCtx) => {
      for (let round = 0; round < 64; round++) {
        const hand = c.hand(c.me);
        if (hand.length === 0) {
          c.draw(c.me, 3);
          return;
        }
        const [picked] =
          hand.length === 1
            ? hand
            : c.chooseCards({ prompt: "tuck_hand_card", cards: hand, min: 1, max: 1 });
        if (picked === undefined) {
          c.draw(c.me, 3);
          return;
        }
        const color = c.colorOf(picked);
        const tucked = c.tuck(c.me, picked, "hand");
        const top = c.topCard(c.me, color);
        const returned = top !== null && c.returnCard(c.me, top, "board_top");
        if (returned) c.markDemandReturned();
        if (!tucked || !returned) {
          c.draw(c.me, 3);
          return;
        }
      }
    },
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      const colors = c.colors().filter((col) => hand.some((id) => c.colorOf(id) === col));
      if (colors.length === 0) return;
      const color = chooseColor(c, colors, { prompt: "choose_tuck_color", optional: true });
      if (color === null) return;
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      const picked = c.chooseCards({
        prompt: `tuck_many_${color}`,
        cards: matching,
        min: 0,
        max: matching.length,
        ordered: true,
      });
      for (const id of picked) c.tuck(c.me, id, "hand");
    },
  ],

  // U030 (green): reveal a value-4 secret by index and resolve by color, else safeguard top card of a 4 deck.
  U030: [
    (c: CardCtx) => {
      const safeRef = UZ.safe(c.me);
      const idx = chooseSafeIndex(c, c.me, "choose_safe_4", {
        filter: (id) => c.value(id) === 4,
      });
      if (idx !== null) {
        const chosen = safeCards(c, c.me)[idx];
        if (chosen === undefined) return;
        c.reveal(c.me, chosen, safeRef);
        const color = c.colorOf(chosen);
        if (color === "green") c.tuck(c.me, chosen, safeRef);
        else if (color === "purple") c.meld(c.me, chosen, safeRef);
        else if (color === "red") c.achieveCard(c.me, chosen, safeRef);
        else if (color === "yellow") c.score(c.me, chosen, safeRef);
        else if (color === "blue") c.draw(c.me, 5);
        return;
      }

      const decks = c.query<PileRef[]>("unseen.orderedDecksForAge", { age: 4 });
      for (const deck of decks) {
        const cards = c.pileOf(deck).cards;
        const top = cards[cards.length - 1];
        if (top !== undefined) {
          safeguard(c, c.me, top, deck);
          return;
        }
      }
    },
  ],

  // U031 (green): demand transfer score cards matching victim's top yellow value and activator's top yellow value.
  U031: [
    (c: CardCtx) => {
      const myYellow = c.topCard(c.me, "yellow");
      const actYellow = c.topCard(c.activator, "yellow");
      const targets: number[] = [];
      if (myYellow !== null) targets.push(c.value(myYellow));
      if (actYellow !== null) targets.push(c.value(actYellow));
      for (const val of targets) {
        const matching = c.scorePile(c.me).filter((id) => c.value(id) === val);
        if (matching.length === 0) continue;
        const [picked] =
          matching.length === 1
            ? matching
            : c.chooseCards({ prompt: `transfer_score_${val}`, cards: matching, min: 1, max: 1 });
        if (picked !== undefined && c.transfer({ from: c.me, to: c.activator, card: picked, source: "score", dest: "score" })) {
          c.markDemandTransferred();
        }
      }
    },
  ],

  // U032 (blue): draw+meld 3 (or last+1); repeat whenever melded over a top card with bulb.
  U032: [
    (c: CardCtx) => {
      let lastVal: number | null = null;
      for (let round = 0; round < 32; round++) {
        let targetAge = 3;
        if (lastVal !== null && lastVal + 1 !== 3) {
          const nextAge = lastVal + 1;
          const [picked] = c.chooseOptions({
            prompt: "choose_meld_age",
            options: [{ id: "3" }, { id: String(nextAge) }],
            min: 1,
            max: 1,
          });
          targetAge = picked === undefined ? 3 : Number(picked);
        }
        const topsBefore = new Map<string, CardId | null>();
        for (const col of c.colors()) topsBefore.set(col, c.topCard(c.me, col));

        const melded = c.drawAndMeld(c.me, targetAge);
        if (melded === null) break;
        lastVal = c.value(melded);
        const prevTop = topsBefore.get(c.colorOf(melded)) ?? null;
        if (prevTop === null || !c.hasIcon(prevTop, "bulb")) break;
      }
    },
  ],

  // U033 (blue): return 5 from hand/score; draw 2 of value = distinct returned colors; meld one, score other.
  U033: [
    (c: CardCtx) => {
      const handSet = new Set(c.hand(c.me));
      const pool = [...c.hand(c.me), ...c.scorePile(c.me)];
      const count = Math.min(5, pool.length);
      const picked =
        count <= 1
          ? pool
          : c.chooseCards({ prompt: "return_five", cards: pool, min: count, max: count, ordered: true });
      const colorsReturned = new Set<string>();
      for (const id of picked) {
        const src = handSet.has(id) ? "hand" : "score";
        if (c.returnCard(c.me, id, src)) colorsReturned.add(c.colorOf(id));
      }
      const drawAge = Math.max(1, colorsReturned.size);
      const drawn = drawMany(c, c.me, drawAge, 2);
      if (drawn.length === 0) return;
      if (drawn.length === 1) {
        c.meld(c.me, drawn[0]!, "hand");
        return;
      }
      const [toMeld] = c.chooseCards({ prompt: "meld_one_drawn", cards: drawn, min: 1, max: 1 });
      const meldId = toMeld ?? drawn[0]!;
      const scoreId = drawn.find((id) => id !== meldId);
      c.meld(c.me, meldId, "hand");
      if (scoreId !== undefined) c.score(c.me, scoreId, "hand");
    },
  ],

  // U034 (purple): safeguard achievement = hand size -> return matching hand cards (if 4 returned, claim Anonymity); optional splay purple left.
  U034: [
    (c: CardCtx) => {
      const size = c.hand(c.me).length;
      if (size <= 0) return;
      if (!safeguardAchievement(c, c.me, size)) return;
      const matching = c.hand(c.me).filter((id) => c.value(id) === size);
      const returned = returnAllInChosenOrder(c, c.me, matching, "hand", { prompt: "return_hand_val" });
      if (returned.some((id) => c.value(id) === 4)) {
        c.claimSpecial(c.me, "unseen-anonymity");
      }
    },
    (c: CardCtx) => {
      maybeSplay(c, ["purple"], "left", { prompt: "splay_purple_left" });
    },
  ],

  // U035 (purple): pick any color, move all board cards of that color to hand; draw+meld 3 -> if bottom, score it & any hand cards of its color.
  U035: [
    (c: CardCtx) => {
      const color = chooseColor(c, c.colors(), { prompt: "board_to_hand_color" });
      if (color === null) return;
      for (const id of [...c.pile(c.me, color).cards]) {
        c.transfer({ from: c.me, to: c.me, card: id, source: "board_any", dest: "hand" });
      }
    },
    (c: CardCtx) => {
      const melded = c.drawAndMeld(c.me, 3);
      if (melded === null) return;
      const color = c.colorOf(melded);
      const pile = c.pile(c.me, color).cards;
      if (pile[0] !== melded) return;
      c.score(c.me, melded, "board_bottom");
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      if (matching.length === 0) return;
      const picked = c.chooseCards({
        prompt: `score_hand_${color}`,
        cards: matching,
        min: 0,
        max: matching.length,
      });
      for (const id of picked) c.score(c.me, id, "hand");
    },
  ],
};
