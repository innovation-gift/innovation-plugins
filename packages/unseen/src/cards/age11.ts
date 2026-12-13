import {
  chooseColor,
  drawAndTuckMany,
  extremeCards,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { UZ } from "../model.js";
import { chooseSafeIndex, safeCards, safeLimit, safeguard, safeguardAchievement } from "./helpers.js";

export const age11: Record<string, CardEffect[]> = {
  // U106 (red): demand transfer one claimed standard achievement (chosen by age, never ID) to activator's safe.
  U106: [
    (c: CardCtx) => {
      if (safeCards(c, c.activator).length >= safeLimit(c, c.activator)) return;
      const ages = [...new Set(c.achievements(c.me).standardAges)];
      if (ages.length === 0) return;
      const age =
        ages.length === 1
          ? ages[0]!
          : Number(
              c.chooseOptions({
                prompt: "give_std_ach_age",
                options: ages.map((a) => ({ id: String(a) })),
                min: 1,
                max: 1,
              })[0],
            );
      const ref = Z.achievements(c.me, age);
      const cards = c.pileOf(ref).cards;
      const top = cards[cards.length - 1];
      if (top !== undefined && safeguard(c, c.activator, top, ref, c.me)) {
        c.markDemandTransferred();
      }
    },
  ],

  // U107 (red): unsplay any color on any board; safeguard any # pool achievements OR achieve any # secrets (by index).
  U107: [
    (c: CardCtx) => {
      const options: Array<{ id: string }> = [];
      for (const seat of c.activePlayers()) {
        for (const col of c.colors()) {
          if (c.pile(seat, col).splay !== "none") options.push({ id: `${seat}:${col}` });
        }
      }
      if (options.length === 0) return;
      const [picked] =
        options.length === 1
          ? [options[0]!.id]
          : c.chooseOptions({ prompt: "unsplay_any_board", options, min: 1, max: 1 });
      if (picked === undefined) return;
      const sep = picked.lastIndexOf(":");
      c.splay(picked.slice(0, sep), picked.slice(sep + 1), "none");
    },
    (c: CardCtx) => {
      const [mode] = c.chooseOptions({
        prompt: "choose_u107_mode",
        options: [{ id: "safeguard_pool" }, { id: "achieve_secrets" }],
        min: 1,
        max: 1,
      });
      if (mode === "safeguard_pool") {
        while (safeCards(c, c.me).length < safeLimit(c, c.me)) {
          const avail = c.availableAchievementAges();
          if (avail.length === 0) break;
          const [picked] = c.chooseOptions({
            prompt: "safeguard_pool_opt",
            options: avail.map((a) => ({ id: String(a) })),
            min: 0,
            max: 1,
          });
          if (picked === undefined || !safeguardAchievement(c, c.me, Number(picked))) break;
        }
      } else if (mode === "achieve_secrets") {
        for (let guard = 0; guard < 16; guard++) {
          const idx = chooseSafeIndex(c, c.me, "achieve_secret_opt", { optional: true });
          if (idx === null) break;
          const secret = safeCards(c, c.me)[idx];
          if (secret === undefined || !c.achieveCard(c.me, secret, UZ.safe(c.me))) break;
        }
      }
    },
  ],

  // U108 (yellow): demand draw+reveal+score 11 & score matching-color hand card or eliminate; score 4 non-yellow clock tops.
  U108: [
    (c: CardCtx) => {
      const drawn = c.drawAndReveal(c.me, 11);
      if (drawn === null) {
        c.eliminate(c.me);
        return;
      }
      const col = c.colorOf(drawn);
      c.score(c.me, drawn, "hand");
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === col);
      if (matching.length === 0) {
        if (c.hand(c.me).length > 0) c.revealZone(c.me, "hand");
        c.eliminate(c.me);
        return;
      }
      const [picked] =
        matching.length === 1
          ? matching
          : c.chooseCards({ prompt: `score_hand_${col}`, cards: matching, min: 1, max: 1 });
      if (picked === undefined || !c.score(c.me, picked, "hand")) c.eliminate(c.me);
    },
    (c: CardCtx) => {
      const tops = c
        .topCards(c.me)
        .filter((t) => t.color !== "yellow" && c.hasIcon(t.card, "clock"))
        .map((t) => t.card);
      for (const id of tops.slice(0, 4)) c.score(c.me, id, "board_top");
    },
  ],

  // U109 (yellow): tuck top crown/factory card of each color & optionally safeguard one; score all but top 5 yellow/purple & splay aslant.
  U109: [
    (c: CardCtx) => {
      const tucked: CardId[] = [];
      for (const { card } of c.topCards(c.me)) {
        if (c.hasIcon(card, "crown") || c.hasIcon(card, "factory")) {
          if (c.tuck(c.me, card, "board_top")) tucked.push(card);
        }
      }
      if (tucked.length > 0 && safeCards(c, c.me).length < safeLimit(c, c.me)) {
        const [picked] = c.chooseCards({ prompt: "safeguard_tucked", cards: tucked, min: 0, max: 1 });
        if (picked !== undefined) safeguard(c, c.me, picked, "board_bottom");
      }
    },
    (c: CardCtx) => {
      for (const col of ["yellow", "purple"] as const) {
        const pile = c.pile(c.me, col).cards;
        const trim = pile.length - 5;
        if (trim > 0) {
          for (const id of pile.slice(0, trim)) c.score(c.me, id, "board_any");
        }
        c.splay(c.me, col, "aslant");
      }
    },
  ],

  // U110 (green): score all non-top green board cards; draw+tuck an 11 per card scored.
  U110: [
    (c: CardCtx) => {
      const pile = c.pile(c.me, "green").cards;
      if (pile.length <= 1) return;
      const nonTop = pile.slice(0, -1);
      let scored = 0;
      for (const id of nonTop) {
        if (c.score(c.me, id, "board_any")) scored++;
      }
      if (scored > 0) drawAndTuckMany(c, c.me, 11, scored);
    },
  ],

  // U111 (green): claim available standard achievement by age -> reveal before achieveCard & selfExecute (zero prompt leak + tracks Anonymity).
  U111: [
    (c: CardCtx) => {
      const avail = c.availableAchievementAges();
      if (avail.length === 0) return;
      const age =
        avail.length === 1
          ? avail[0]!
          : Number(
              c.chooseOptions({
                prompt: "claim_ach_age",
                options: avail.map((a) => ({ id: String(a) })),
                min: 1,
                max: 1,
              })[0],
            );
      const poolRef = Z.pool(age);
      const cards = c.pileOf(poolRef).cards;
      const top = cards[cards.length - 1];
      if (top === undefined) return;
      c.reveal(c.me, top, poolRef);
      if (c.achieveCard(c.me, top, poolRef)) {
        c.selfExecute(c.me, top);
      }
    },
  ],

  // U112 (blue): return a bottom board card, splay its color aslant, score all board cards of that color without leaf.
  U112: [
    (c: CardCtx) => {
      const bottoms = c
        .colors()
        .map((col) => c.pile(c.me, col).cards[0])
        .filter((id): id is CardId => id !== undefined);
      if (bottoms.length === 0) return;
      const [picked] =
        bottoms.length === 1
          ? bottoms
          : c.chooseCards({ prompt: "return_bottom_board", cards: bottoms, min: 1, max: 1 });
      if (picked === undefined) return;
      const col = c.colorOf(picked);
      c.returnCard(c.me, picked, "board_bottom");
      c.splay(c.me, col, "aslant");
      for (const id of [...c.pile(c.me, col).cards]) {
        if (!c.hasIcon(id, "leaf")) c.score(c.me, id, "board_any");
      }
    },
  ],

  // U113 (blue): demand coin flip or elimination; non-demand coin flip loop returning a secret by index on loss.
  U113: [
    (c: CardCtx) => {
      if (!c.flipCoin()) c.eliminate(c.me);
    },
    (c: CardCtx) => {
      const safeRef = UZ.safe(c.me);
      for (let round = 0; round < 64 && !c.isEliminated(c.me); round++) {
        if (c.flipCoin()) return;
        const safe = safeCards(c, c.me);
        if (safe.length === 0) {
          c.eliminate(c.me);
          return;
        }
        const idx = chooseSafeIndex(c, c.me, "return_secret");
        const secret = idx === null ? undefined : safe[idx];
        if (secret === undefined || !c.returnCard(c.me, secret, safeRef)) {
          c.eliminate(c.me);
          return;
        }
      }
    },
  ],

  // U114 (purple): pick red/blue/green -> score all but top 5 & splay aslant -> if both, bulk-exchange lowest score cards with lower-value std achievements.
  U114: [
    (c: CardCtx) => {
      const col = chooseColor(c, ["red", "blue", "green"], { prompt: "choose_rbg" });
      if (col === null) return;
      const pile = c.pile(c.me, col).cards;
      const trim = pile.length - 5;
      let scoredAny = false;
      if (trim > 0) {
        for (const id of pile.slice(0, trim)) {
          if (c.score(c.me, id, "board_any")) scoredAny = true;
        }
      }
      const splayed = c.splay(c.me, col, "aslant");
      if (!scoredAny || !splayed) return;

      const lowestScore = extremeCards(c, c.scorePile(c.me), "lowest");
      if (lowestScore.length === 0) return;
      const minVal = c.value(lowestScore[0]!);
      const lowerAchs: Array<{ age: number; card: CardId }> = [];
      for (let age = 1; age < minVal && age <= c.maxAge(); age++) {
        for (const id of c.pileOf(Z.achievements(c.me, age)).cards) {
          lowerAchs.push({ age, card: id });
        }
      }
      if (lowerAchs.length === 0) return;
      for (const id of lowestScore) c.achieveCard(c.me, id, "score");
      for (const { age, card } of lowerAchs) c.score(c.me, card, Z.achievements(c.me, age));
    },
  ],

  // U115 (purple): score top card of each splayed color; if < 3 scored, eliminate.
  U115: [
    (c: CardCtx) => {
      let scored = 0;
      for (const col of c.colors()) {
        if (c.pile(c.me, col).splay === "none") continue;
        const top = c.topCard(c.me, col);
        if (top !== null && c.score(c.me, top, "board_top")) scored++;
      }
      if (scored < 3) c.eliminate(c.me);
    },
  ],
};
