import {
  drawAndScoreMany,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import type { CardId, PileRef } from "@innovation/engine";
import { UZ } from "../model.ts";
import { chooseSafeIndex, safeCards, safeLimit, safeguardAchievement } from "./helpers.ts";

export const age9: Record<string, CardEffect[]> = {
  // U086 (red): unsplay each splayed color; for each unsplayed, return its top card and safeguard an available achievement.
  U086: [
    (c: CardCtx) => {
      const splayedColors = c.colors().filter((col) => c.pile(c.me, col).splay !== "none");
      const unsplayed: string[] = [];
      for (const col of splayedColors) {
        if (c.splay(c.me, col, "none")) unsplayed.push(col);
      }
      const tops = unsplayed
        .map((col) => c.topCard(c.me, col))
        .filter((id): id is CardId => id !== null);
      returnAllInChosenOrder(c, c.me, tops, "board_top", { prompt: "return_unsplayed_tops" });
      for (let i = 0; i < unsplayed.length; i++) {
        if (safeCards(c, c.me).length >= safeLimit(c, c.me)) break;
        const avail = c.availableAchievementAges();
        if (avail.length === 0) break;
        const age =
          avail.length === 1
            ? avail[0]!
            : Number(
                c.chooseOptions({
                  prompt: `safeguard_ach_${i}`,
                  options: avail.map((a) => ({ id: String(a) })),
                  min: 1,
                  max: 1,
                })[0],
              );
        safeguardAchievement(c, c.me, age);
      }
    },
  ],

  // U087 (red): demand draw+meld 8 -> if top purple is B085 (Socialism) eliminate; score top purple; optional splay red/blue up.
  U087: [
    (c: CardCtx) => {
      c.drawAndMeld(c.me, 8);
      if (c.topCard(c.me, "purple") === "B085") c.eliminate(c.me);
    },
    (c: CardCtx) => {
      const top = c.topCard(c.me, "purple");
      if (top !== null) c.score(c.me, top, "board_top");
    },
    (c: CardCtx) => {
      maybeSplay(c, ["red", "blue"], "up", { prompt: "splay_rb_up" });
    },
  ],

  // U088 (yellow): pick wish (2x10 / score 2x8 / safeguard 2 pool); draw+tuck 8 -> bulb executes wish; red/purple repeats.
  U088: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 16; guard++) {
        const [wish] = c.chooseOptions({
          prompt: "choose_wish",
          options: [{ id: "draw_two_10" }, { id: "score_two_8" }, { id: "safeguard_two_pool" }],
          min: 1,
          max: 1,
        });
        const tucked = c.drawAndTuck(c.me, 8);
        if (tucked === null) break;
        if (c.hasIcon(tucked, "bulb")) {
          if (wish === "draw_two_10") {
            drawMany(c, c.me, 10, 2);
          } else if (wish === "score_two_8") {
            drawAndScoreMany(c, c.me, 8, 2);
          } else if (wish === "safeguard_two_pool") {
            for (let i = 0; i < 2; i++) {
              if (safeCards(c, c.me).length >= safeLimit(c, c.me)) break;
              const avail = c.availableAchievementAges();
              if (avail.length === 0) break;
              const age =
                avail.length === 1
                  ? avail[0]!
                  : Number(
                      c.chooseOptions({
                        prompt: `wish_safeguard_${i}`,
                        options: avail.map((a) => ({ id: String(a) })),
                        min: 1,
                        max: 1,
                      })[0],
                    );
              safeguardAchievement(c, c.me, age);
            }
          }
        }
        const col = c.colorOf(tucked);
        if (col !== "red" && col !== "purple") break;
      }
    },
  ],

  // U089 (yellow): demand reveal hand -> if non-empty and exact same color set as activator's hand, activator wins; draw 10.
  U089: [
    (c: CardCtx) => {
      const victimHand = c.revealZone(c.me, "hand");
      if (victimHand.length === 0) return;
      const actHand = c.hand(c.activator);
      const victimCols = new Set(victimHand.map((id) => c.colorOf(id)));
      const actCols = new Set(actHand.map((id) => c.colorOf(id)));
      if (victimCols.size === actCols.size && [...victimCols].every((col) => actCols.has(col))) {
        c.revealZone(c.activator, "hand");
        c.win(c.activator);
      }
    },
    (c: CardCtx) => {
      c.draw(c.me, 10);
    },
  ],

  // U090 (green): optional splay green up; draw 11 or safeguard pool achievement; reveal secret (by index) & super-execute on own turn.
  U090: [
    (c: CardCtx) => {
      maybeSplay(c, ["green"], "up", { prompt: "splay_green_up" });
    },
    (c: CardCtx) => {
      const avail = c.availableAchievementAges();
      const canSafe = avail.length > 0 && safeCards(c, c.me).length < safeLimit(c, c.me);
      const [mode] = canSafe
        ? c.chooseOptions({
            prompt: "choose_u090_mode",
            options: [{ id: "draw_11" }, { id: "safeguard_pool" }],
            min: 1,
            max: 1,
          })
        : ["draw_11"];
      if (mode === "safeguard_pool") {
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
        safeguardAchievement(c, c.me, age);
      } else {
        c.draw(c.me, 11);
      }
    },
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "reveal_secret_u090");
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret === undefined) return;
      c.reveal(c.me, secret, UZ.safe(c.me));
      if (c.isMyTurn(c.me)) c.superExecute(c.me, secret);
    },
  ],

  // U091 (green): digital effect_ordinal mode — choose any non-empty value deck from any set,
  // reveal its top card, execute its step-th non-demand effect (0-based); if it mutates state,
  // return the revealed card to the bottom of its deck (if still there) and repeat for step + 1.
  U091: [
    (c: CardCtx) => {
      if (c.query<string>("unseen.teleprompterMode") !== "effect_ordinal") return;
      const stateKey = `u091:${c.me}`;
      const pending = c.scopeData<{ step: number; card: CardId; zone: string; key: string } | null>(stateKey);
      let step = 0;

      if (pending !== null && pending !== undefined) {
        c.setScopeData(stateKey, null);
        if (!c.lastSelfExecuteMutated()) return;
        const prevDeck: PileRef = { zone: pending.zone, key: pending.key };
        if (c.pileOf(prevDeck).cards.includes(pending.card)) {
          c.returnCard(c.me, pending.card, prevDeck);
        }
        step = pending.step + 1;
      }

      const decks: Array<{ id: string; ref: PileRef; key: string }> = [];
      for (let age = 1; age <= c.maxAge(); age++) {
        for (const deck of c.query<PileRef[]>("base.decksForAge", { age })) {
          if (c.pileOf(deck).cards.length === 0) continue;
          const key = deck.key ?? String(age);
          decks.push({ id: `${deck.zone}:${key}`, ref: deck, key });
        }
      }
      if (decks.length === 0) return;

      const chosen =
        decks.length === 1
          ? decks[0]
          : (() => {
              const [picked] = c.chooseOptions({
                prompt: "choose_deck",
                options: decks.map((d) => ({ id: d.id })),
                min: 1,
                max: 1,
              });
              return decks.find((d) => d.id === picked);
            })();
      if (!chosen) return;

      const cards = c.pileOf(chosen.ref).cards;
      const topCard = cards[cards.length - 1];
      if (topCard === undefined) return;

      c.reveal(c.me, topCard, chosen.ref);
      c.setScopeData(stateKey, { step, card: topCard, zone: chosen.ref.zone, key: chosen.key });
      if (!c.selfExecuteEffect(c.me, topCard, step, { resumeAfter: true })) {
        c.setScopeData(stateKey, null);
      }
    },
  ],

  // U092 (blue): choose opponent, draw+meld two 10s, self-execute own top card chosen by that opponent.
  U092: [
    (c: CardCtx) => {
      const opps = c.opponents(c.me);
      let opp: string | undefined;
      if (opps.length === 1) opp = opps[0];
      else if (opps.length > 1) {
        [opp] = c.chooseOptions({
          prompt: "choose_consultant",
          options: opps.map((s) => ({ id: s })),
          min: 1,
          max: 1,
        });
      }
      c.drawAndMeld(c.me, 10);
      c.drawAndMeld(c.me, 10);
      if (opp === undefined) return;
      const tops = c.topCards(c.me).map((t) => t.card);
      if (tops.length === 0) return;
      const [picked] =
        tops.length === 1
          ? tops
          : c.chooseCards({ seat: opp, prompt: "choose_top_self_exec", cards: tops, min: 1, max: 1 });
      if (picked !== undefined) c.selfExecute(c.me, picked);
    },
  ],

  // U093 (blue): reveal top of ordered 9 & 10 decks, return one to bottom; if empty board win, else move all junk cards to hand.
  U093: [
    (c: CardCtx) => {
      const topOf = (age: number): { deck: PileRef; card: CardId } | null => {
        for (const deck of c.query<PileRef[]>("unseen.orderedDecksForAge", { age })) {
          const cards = c.pileOf(deck).cards;
          const top = cards[cards.length - 1];
          if (top !== undefined) return { deck, card: top };
        }
        return null;
      };
      const top9 = topOf(9);
      const top10 = topOf(10);
      if (top9) c.reveal(c.me, top9.card, top9.deck);
      if (top10) c.reveal(c.me, top10.card, top10.deck);
      const opts: Array<{ id: string }> = [];
      if (top9) opts.push({ id: "9" });
      if (top10) opts.push({ id: "10" });
      if (opts.length === 0) return;
      const [picked] =
        opts.length === 1
          ? [opts[0]!.id]
          : c.chooseOptions({ prompt: "return_9_or_10_top", options: opts, min: 1, max: 1 });
      if (picked === "9" && top9) c.returnCard(c.me, top9.card, top9.deck);
      else if (picked === "10" && top10) c.returnCard(c.me, top10.card, top10.deck);
    },
    (c: CardCtx) => {
      if (c.topCards(c.me).length === 0) {
        c.win(c.me);
        return;
      }
      for (let age = 1; age <= c.maxAge(); age++) {
        for (const id of [...c.pileOf(Z.junk(age)).cards]) {
          c.transfer({ from: c.me, to: c.me, card: id, source: Z.junk(age), dest: "hand" });
        }
      }
    },
  ],

  // U094 (purple): demand meld card from activator's score pile (by index); repeat if melded card has no crown.
  U094: [
    (c: CardCtx) => {
      for (let guard = 0; guard < 32; guard++) {
        const actScore = c.scorePile(c.activator);
        if (actScore.length === 0) break;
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
        if (card === undefined || !c.meld(c.me, card, "score", c.activator)) break;
        if (c.hasIcon(card, "crown")) break;
      }
    },
  ],

  // U095 (purple): draw a 9 per board color with factory -> 5 drawn wins; optional splay yellow/purple up.
  U095: [
    (c: CardCtx) => {
      const n = c.countColorsWithIcon(c.me, "factory");
      const drawn = drawMany(c, c.me, 9, n);
      if (drawn.length >= 5) c.win(c.me);
    },
    (c: CardCtx) => {
      maybeSplay(c, ["yellow", "purple"], "up", { prompt: "splay_yp_up" });
    },
  ],
};
