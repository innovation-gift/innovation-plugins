import {
  chooseCardValue,
  chooseColor,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import { UZ } from "../model.ts";
import { chooseSafeIndex, safeCards, safeLimit, safeguard } from "./helpers.ts";

export const age7: Record<string, CardEffect[]> = {
  // U066 (red): junk 2 equal-value top board cards & safeguard them, OR score 2 equal-value secrets (by index); draw 7 per special.
  U066: [
    (c: CardCtx) => {
      const topsByVal = new Map<number, CardId[]>();
      for (const { card } of c.topCards(c.me)) {
        const v = c.value(card);
        topsByVal.set(v, [...(topsByVal.get(v) ?? []), card]);
      }
      const junkVals = [...topsByVal.entries()].filter(([, list]) => list.length >= 2).map(([v]) => v);

      const safe = safeCards(c, c.me);
      const safeIdxByVal = new Map<number, number[]>();
      safe.forEach((id, idx) => {
        const v = c.value(id);
        safeIdxByVal.set(v, [...(safeIdxByVal.get(v) ?? []), idx]);
      });
      const safeVals = [...safeIdxByVal.entries()].filter(([, list]) => list.length >= 2).map(([v]) => v);

      if (junkVals.length === 0 && safeVals.length === 0) return;
      const [mode] =
        junkVals.length > 0 && safeVals.length > 0
          ? c.chooseOptions({
              prompt: "choose_u066_mode",
              options: [{ id: "junk_safeguard_tops" }, { id: "score_two_secrets" }],
              min: 1,
              max: 1,
            })
          : [junkVals.length > 0 ? "junk_safeguard_tops" : "score_two_secrets"];

      if (mode === "junk_safeguard_tops") {
        const val = chooseCardValue(c, junkVals, { prompt: "choose_top_pair_val" });
        if (val === null) return;
        const candidates = topsByVal.get(val)!;
        const picked =
          candidates.length === 2
            ? candidates
            : c.chooseCards({ prompt: "junk_two_tops", cards: candidates, min: 2, max: 2 });
        const junked: CardId[] = [];
        for (const id of picked) {
          if (c.junk(c.me, id, "board_top")) junked.push(id);
        }
        for (const id of junked) {
          safeguard(c, c.me, id, Z.junk(c.age(id)));
        }
      } else {
        const val = chooseCardValue(c, safeVals, { prompt: "choose_secret_pair_val" });
        if (val === null) return;
        const idxs = safeIdxByVal.get(val)!;
        const chosenIdxs =
          idxs.length === 2
            ? idxs
            : c
                .chooseOptions({
                  prompt: "score_two_secrets_idx",
                  options: idxs.map((i) => ({ id: String(i) })),
                  min: 2,
                  max: 2,
                })
                .map(Number);
        const cardsToScore = chosenIdxs.map((i) => safe[i]).filter((id): id is CardId => id !== undefined);
        for (const id of cardsToScore) c.score(c.me, id, UZ.safe(c.me));
      }
    },
    (c: CardCtx) => {
      const specials = c.achievements(c.me).specials.length;
      if (specials > 0) drawMany(c, c.me, 7, specials);
    },
  ],

  // U067 (red): optionally draw+junk two 7s OR bulk-exchange score pile with all valued cards in junk.
  U067: [
    (c: CardCtx) => {
      const [mode] = c.chooseOptions({
        prompt: "choose_u067_mode",
        options: [{ id: "draw_junk_two_7" }, { id: "exchange_score_junk" }],
        min: 0,
        max: 1,
      });
      if (mode === undefined) return;
      if (mode === "draw_junk_two_7") {
        for (let i = 0; i < 2; i++) {
          const id = c.draw(c.me, 7);
          if (id !== null) c.junk(c.me, id, "hand");
        }
      } else {
        const scoreSnap = [...c.scorePile(c.me)];
        const junkSnap: CardId[] = [];
        for (let age = 1; age <= c.maxAge(); age++) {
          for (const id of c.pileOf(Z.junk(age)).cards) junkSnap.push(id);
        }
        for (const id of scoreSnap) {
          c.transfer({ from: c.me, to: c.me, card: id, source: "score", dest: Z.junk(c.age(id)) });
        }
        for (const id of junkSnap) {
          c.transfer({ from: c.me, to: c.me, card: id, source: Z.junk(c.age(id)), dest: "score" });
        }
      }
    },
  ],

  // U068 (yellow): demand give lowest secret (by index) to activator's safe; tuck from any score pile (by seat:idx); optional splay red/yellow right.
  U068: [
    (c: CardCtx) => {
      if (safeCards(c, c.activator).length >= safeLimit(c, c.activator)) return;
      const safe = safeCards(c, c.me);
      if (safe.length === 0) return;
      const minVal = Math.min(...safe.map((id) => c.value(id)));
      const idx = chooseSafeIndex(c, c.me, "give_lowest_secret", { filter: (id) => c.value(id) === minVal });
      if (idx === null) return;
      const secret = safe[idx];
      if (secret !== undefined && safeguard(c, c.activator, secret, UZ.safe(c.me), c.me)) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      const options: Array<{ id: string }> = [];
      for (const seat of c.activePlayers()) {
        c.scorePile(seat).forEach((_id, idx) => options.push({ id: `${seat}:${idx}` }));
      }
      if (options.length === 0) return;
      const [picked] =
        options.length === 1
          ? [options[0]!.id]
          : c.chooseOptions({ prompt: "tuck_any_score_idx", options, min: 1, max: 1 });
      if (picked === undefined) return;
      const sep = picked.lastIndexOf(":");
      const owner = picked.slice(0, sep);
      const card = c.scorePile(owner)[Number(picked.slice(sep + 1))];
      if (card !== undefined) c.tuck(c.me, card, "score", owner);
    },
    (c: CardCtx) => {
      maybeSplay(c, ["red", "yellow"], "right", { prompt: "splay_ry_right" });
    },
  ],

  // U069 (yellow): draw+tuck 7; if >= 7 visible cards of its color, draw 9; else junk that board color & draw 8.
  U069: [
    (c: CardCtx) => {
      const tucked = c.drawAndTuck(c.me, 7);
      if (tucked === null) return;
      const col = c.colorOf(tucked);
      if (c.visibleCardCount(c.me, col) >= 7) {
        c.draw(c.me, 9);
      } else {
        for (const id of [...c.pile(c.me, col).cards]) {
          c.junk(c.me, id, "board_any");
        }
        c.draw(c.me, 8);
      }
    },
  ],

  // U070 (green): optional safeguard hand card -> choose & reveal 2 pool achievements by age -> optional meld (no clock/person), return unmelded.
  U070: [
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0 || safeCards(c, c.me).length >= safeLimit(c, c.me)) return;
      const [picked] = c.chooseCards({ prompt: "safeguard_hand", cards: hand, min: 0, max: 1 });
      if (picked === undefined || !safeguard(c, c.me, picked, "hand")) return;

      const avail = c.availableAchievementAges();
      if (avail.length === 0) return;
      const revealCount = Math.min(2, avail.length);
      const chosenAges =
        avail.length <= revealCount
          ? avail
          : c
              .chooseOptions({
                prompt: "reveal_two_pool_ages",
                options: avail.map((a) => ({ id: String(a) })),
                min: revealCount,
                max: revealCount,
              })
              .map(Number);

      const revealed: Array<{ age: number; card: CardId }> = [];
      for (const age of chosenAges) {
        const poolRef = Z.pool(age);
        const cards = c.pileOf(poolRef).cards;
        const top = cards[cards.length - 1];
        if (top !== undefined) {
          c.reveal(c.me, top, poolRef);
          revealed.push({ age, card: top });
        }
      }
      if (revealed.length === 0) return;

      const eligible = revealed
        .filter((r) => !c.hasIcon(r.card, "clock") && !c.hasIcon(r.card, "person"))
        .map((r) => r.card);
      let meldedId: CardId | null = null;
      if (eligible.length > 0) {
        const [pickMeld] = c.chooseCards({ prompt: "meld_revealed_ach", cards: eligible, min: 0, max: 1 });
        if (pickMeld !== undefined) {
          const entry = revealed.find((r) => r.card === pickMeld)!;
          if (c.meld(c.me, pickMeld, Z.pool(entry.age))) meldedId = pickMeld;
        }
      }

      const toReturn = revealed.filter((r) => r.card !== meldedId);
      if (toReturn.length === 1) {
        c.returnCard(c.me, toReturn[0]!.card, Z.pool(toReturn[0]!.age));
      } else if (toReturn.length > 1) {
        const ordered = c.chooseCards({
          prompt: "return_unmelded_ach",
          cards: toReturn.map((r) => r.card),
          min: toReturn.length,
          max: toReturn.length,
          ordered: true,
        });
        for (const id of ordered) {
          const entry = toReturn.find((r) => r.card === id)!;
          c.returnCard(c.me, id, Z.pool(entry.age));
        }
      }
    },
  ],

  // U071 (green): meld from score, safeguard lowest available achievement, super-execute on own turn else self-execute.
  U071: [
    (c: CardCtx) => {
      const score = c.scorePile(c.me);
      let melded: CardId | null = null;
      if (score.length > 0) {
        const picked =
          score.length === 1
            ? score[0]!
            : c.chooseCards({ prompt: "meld_from_score", cards: score, min: 1, max: 1 })[0];
        if (picked !== undefined && c.meld(c.me, picked, "score")) melded = picked;
      }

      const ages = c.availableAchievementAges();
      let safeguarded = false;
      if (ages.length > 0) {
        const poolRef = Z.pool(ages[0]!);
        const poolCards = c.pileOf(poolRef).cards;
        const top = poolCards[poolCards.length - 1];
        if (top !== undefined) {
          safeguarded = safeguard(c, c.me, top, poolRef);
        }
      }

      if (safeguarded && melded !== null) {
        if (c.isMyTurn(c.me)) c.superExecute(c.me, melded);
        else c.selfExecute(c.me, melded);
      }
    },
  ],

  // U072 (blue): demand tuck top bulb card -> transfer new top of its color to activator's board & draw 7; draw 8.
  U072: [
    (c: CardCtx) => {
      const bulbTops = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.hasIcon(id, "bulb"));
      if (bulbTops.length === 0) return;
      const [picked] =
        bulbTops.length === 1
          ? bulbTops
          : c.chooseCards({ prompt: "tuck_bulb_top", cards: bulbTops, min: 1, max: 1 });
      if (picked === undefined || !c.tuck(c.me, picked, "board_top")) return;
      const col = c.colorOf(picked);
      if (c.transferTopCard(c.me, c.activator, col, "board_top") !== null) {
        c.markDemandTransferred();
      }
      c.draw(c.me, 7);
    },
    (c: CardCtx) => {
      c.draw(c.me, 8);
    },
  ],

  // U073 (blue): demand reveal hand, activator picks card to move to activator's board + draw 7; score a secret (by index); optional splay blue right.
  U073: [
    (c: CardCtx) => {
      const hand = c.revealZone(c.me, "hand");
      if (hand.length > 0) {
        const [picked] =
          hand.length === 1
            ? hand
            : c.chooseCards({ seat: c.activator, prompt: "choose_hand_to_board", cards: hand, min: 1, max: 1 });
        if (picked !== undefined && c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "board_top" })) {
          c.markDemandTransferred();
        }
      }
      c.draw(c.me, 7);
    },
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "score_secret");
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret !== undefined) c.score(c.me, secret, UZ.safe(c.me));
    },
    (c: CardCtx) => {
      maybeSplay(c, ["blue"], "right", { prompt: "splay_blue_right" });
    },
  ],

  // U074 (purple): evaluate separately: any icon == 7 -> draw+score 7; == 8 -> splay green/purple right & draw 8; == 9 -> draw 9.
  U074: [
    (c: CardCtx) => {
      const hasExact = (n: number) => c.coreIcons().some((ic) => c.iconCount(c.me, ic) === n);
      if (hasExact(7)) c.drawAndScore(c.me, 7);
      if (hasExact(8)) {
        const eligible = (["green", "purple"] as const).filter((col) => c.canSplay(c.me, col, "right"));
        const col = chooseColor(c, eligible, { prompt: "splay_gp_right" });
        if (col !== null) c.splay(c.me, col, "right");
        c.draw(c.me, 8);
      }
      if (hasExact(9)) c.draw(c.me, 9);
    },
  ],

  // U075 (purple): draw+reveal 1..5; >=1 green -> splay green/purple right; >=2 -> score all else return all; >=3 -> win.
  U075: [
    (c: CardCtx) => {
      const drawn: CardId[] = [];
      for (const age of [1, 2, 3, 4, 5]) {
        const id = c.drawAndReveal(c.me, age);
        if (id !== null) drawn.push(id);
      }
      const greens = drawn.filter((id) => c.colorOf(id) === "green").length;
      if (greens >= 1) {
        const eligible = (["green", "purple"] as const).filter((col) => c.canSplay(c.me, col, "right"));
        const col = chooseColor(c, eligible, { prompt: "splay_gp_right" });
        if (col !== null) c.splay(c.me, col, "right");
      }
      if (greens >= 2) {
        for (const id of drawn) c.score(c.me, id, "hand");
      } else {
        returnAllInChosenOrder(c, c.me, drawn, "hand", { prompt: "return_slot_cards" });
      }
      if (greens >= 3) c.win(c.me);
    },
  ],
};
