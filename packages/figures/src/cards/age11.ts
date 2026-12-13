import { cardOf, COLORS } from "@innovation/card-sdk";
import type { CardId, PileRef } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.ts";
import { activeSeats, baseCfg, boardPile, canSplayPile, COLOR_TO_DECREE, topCardOf } from "../model.ts";
import {
  activeSetList,
  allTopBoardCards,
  cardHasIcon,
  chooseCards,
  chooseOne,
  chooseTopBoardCard,
  chooseValue,
  drawAndReveal,
  drawAndScore,
  effectiveHand,
  isSecondAction,
  junkAllNonDeckNonAchievementCards,
  scorePileOf,
  splayColor,
  trySuperExecute,
  winByCardEffect,
} from "./helpers.ts";

export const AGE11_FIGURES: readonly FigureCardSpec[] = [
  // F106: Execute dogma effect -> return hand cards for extra repeats + draw 11.
  {
    id: "F106",
    karmas: [
      {
        ordinal: 0,
        kind: "before_execute",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && !ev.repeatCopy && !ev.resumed && effectiveHand(ctx, owner).length > 0,
        run: (ctx, owner, ev) => {
          const hand = effectiveHand(ctx, owner);
          const toReturn = chooseCards(ctx, owner, "F106.return_hand", hand, 0, hand.length);
          let returned = 0;
          for (const id of toReturn) {
            if (ctx.finished()) return;
            if (ctx.op<boolean>("return", { seat: owner, card: id, from: "hand" })) returned++;
          }
          if (returned > 0 && !ctx.finished()) {
            ctx.op("figuresPushF106Draw", { seat: owner, card: ev.card, ordinal: ev.ordinal });
            return { extraRepeats: returned };
          }
          return;
        },
      },
    ],
  },

  // F107: Dogma with featured icon -> optionally return hand card with icon to issue free decree.
  {
    id: "F107",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.seat === owner &&
          ev.featured !== null &&
          effectiveHand(ctx, owner).some((id) => cardHasIcon(ctx, id, ev.featured!)),
        run: (ctx, owner, ev) => {
          if (!ev.featured) return;
          const matching = effectiveHand(ctx, owner).filter((id) => cardHasIcon(ctx, id, ev.featured!));
          const picked = chooseOne(ctx, owner, "F107.return_hand", matching, true);
          if (!picked) return;
          if (!ctx.op<boolean>("return", { seat: owner, card: picked, from: "hand" }) || ctx.finished()) return;
          const decreeId = COLOR_TO_DECREE[cardOf(ctx, picked).color];
          if (decreeId) ctx.op("issueDecree", { seat: owner, decreeId, junkHand: false });
        },
      },
    ],
  },

  // F108: Any dogma -> junk another factory top; if none left anywhere, win.
  {
    id: "F108",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: () => true,
        run: (ctx, owner, ev) => {
          const targets = allTopBoardCards(
            ctx,
            (e) => e.card !== ev.card && cardHasIcon(ctx, e.card, "factory"),
          );
          const hit = chooseTopBoardCard(ctx, owner, "F108.junk_factory", targets);
          if (hit) ctx.op("junk", { seat: hit.seat, card: hit.card, from: "board_top" });
          if (ctx.finished()) return;
          const remaining = allTopBoardCards(ctx, (e) => cardHasIcon(ctx, e.card, "factory"));
          if (remaining.length === 0) winByCardEffect(ctx, owner);
        },
      },
    ],
  },

  // F109: Opp dogma action -> opp draws/reveals/returns any age, super-executes top of revealed color.
  {
    id: "F109",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.seat !== owner && !ev.foreseen,
        run: (ctx, _owner, ev) => {
          const minAge = ctx.store<boolean>("age0Introduced") ? 0 : 1;
          const age = chooseValue(ctx, ev.seat, "F109.pick_value", minAge, baseCfg(ctx).ages.max);
          if (age === undefined) return { cancel: true };
          const drawn = drawAndReveal(ctx, ev.seat, age);
          if (!drawn || ctx.finished()) return { cancel: true };
          const color = cardOf(ctx, drawn).color;
          ctx.op("return", { seat: ev.seat, card: drawn, from: "hand" });
          if (ctx.finished()) return { cancel: true };
          const top = topCardOf(ctx, ev.seat, color);
          if (top !== null) trySuperExecute(ctx, ev.seat, top);
          return { cancel: true };
        },
      },
    ],
  },

  // F110: On meld -> junk all non-deck/non-ach cards, introduce Age 0 deck, draw 0.
  {
    id: "F110",
    karmas: [
      {
        ordinal: 0,
        kind: "when_meld",
        run: (ctx, owner) => {
          junkAllNonDeckNonAchievementCards(ctx);
          if (ctx.finished()) return;
          ctx.op("introduceAge0Deck", {});
          if (ctx.finished()) return;
          ctx.op("draw", { seat: owner, age: 0, purpose: "draw" });
        },
      },
    ],
  },

  // F111: Draw -> choose value, return matching from all score piles; if exactly 1, achieve it.
  {
    id: "F111",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const minAge = ctx.store<boolean>("age0Introduced") ? 0 : 1;
          const val = chooseValue(ctx, owner, "F111.pick_value", minAge, baseCfg(ctx).ages.max);
          if (val === undefined) return;
          const returned: CardId[] = [];
          for (const seat of activeSeats(ctx)) {
            const matching = scorePileOf(ctx, seat).filter((id) => cardOf(ctx, id).age === val);
            for (const id of matching) {
              if (ctx.finished()) return;
              if (ctx.op<boolean>("return", { seat, card: id, from: "score" })) returned.push(id);
            }
          }
          if (returned.length === 1 && !ctx.finished()) {
            const card = returned[0]!;
            const data = cardOf(ctx, card);
            const deckRef = ctx.query<PileRef>("base.deckForCard", { set: data.set, age: data.age });
            ctx.op("achieveCard", { seat: owner, card, from: deckRef, owner });
          }
        },
      },
    ],
  },

  // F112: Execute dogma effect -> draw and score a 9.
  {
    id: "F112",
    karmas: [
      {
        ordinal: 0,
        kind: "before_execute",
        matches: (_ctx, owner, ev) => ev.actor === owner && !ev.repeatCopy && !ev.resumed,
        run: (ctx, owner) => {
          drawAndScore(ctx, owner, 9);
        },
      },
    ],
  },

  // F113: 2nd action dogma -> super-execute each top card in canonical color order.
  {
    id: "F113",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isSecondAction(ctx, owner),
        run: (ctx, owner) => {
          for (const color of COLORS) {
            if (ctx.finished()) return { cancel: true };
            const top = topCardOf(ctx, owner, color);
            if (top !== null) trySuperExecute(ctx, owner, top);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F114: On meld unsplay all boards; any meld returns actor's top 6 of color else actor scores all of color.
  {
    id: "F114",
    karmas: [
      {
        ordinal: 0,
        kind: "when_meld",
        run: (ctx, owner) => {
          for (const seat of activeSeats(ctx)) {
            for (const color of COLORS) {
              if (ctx.finished()) return;
              if (boardPile(ctx, seat, color).splay !== "none") {
                ctx.op("splay", { seat, color, direction: "none", actor: owner });
              }
            }
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, _owner, ev) => ev.card !== undefined,
        run: (ctx, _owner, ev) => {
          if (!ev.card) return;
          const color = cardOf(ctx, ev.card).color;
          let returned = 0;
          for (let i = 0; i < 6; i++) {
            if (ctx.finished()) return;
            const top = topCardOf(ctx, ev.actor, color);
            if (!top) break;
            if (ctx.op<boolean>("return", { seat: ev.actor, card: top, from: "board_top" })) returned++;
          }
          if (returned < 6 && !ctx.finished()) {
            for (const seat of activeSeats(ctx)) {
              for (;;) {
                if (ctx.finished()) return;
                const top = topCardOf(ctx, seat, color);
                if (!top) break;
                if (!ctx.op<boolean>("score", { seat: ev.actor, card: top, from: "board_top", owner: seat })) break;
              }
            }
          }
        },
      },
    ],
  },

  // F115: Draw action -> reveal top of 5 decks; 5 colors wins else take 1 & splay aslant.
  {
    id: "F115",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const maxAge = baseCfg(ctx).ages.max;
          const minAge = ctx.store<boolean>("age0Introduced") ? 0 : 1;
          const sets = activeSetList(ctx);
          const revealed: Array<{ key: string; card: CardId; deck: PileRef; color: string }> = [];
          const usedKeys = new Set<string>();

          for (let step = 0; step < 5; step++) {
            if (ctx.finished()) return { cancel: true, result: null };
            const avail: Array<{ key: string; deck: PileRef; top: CardId }> = [];
            for (const set of sets) {
              for (let age = minAge; age <= maxAge; age++) {
                const decks = ctx.query<PileRef[]>("base.decksForAge", { age, set });
                for (const deck of decks) {
                  const key = `${set}:${age}:${deck.zone}`;
                  if (usedKeys.has(key)) continue;
                  const cards = ctx.pile(deck).cards;
                  const top = cards[cards.length - 1];
                  if (top !== undefined) avail.push({ key, deck, top });
                }
              }
            }
            if (avail.length === 0) break;
            const pickedKey = chooseOne(
              ctx,
              owner,
              "F115.pick_deck",
              avail.map((a) => a.key),
            );
            const hit = avail.find((a) => a.key === pickedKey);
            if (!hit) break;
            usedKeys.add(hit.key);
            ctx.op("reveal", { card: hit.top, from: hit.deck });
            revealed.push({ key: hit.key, card: hit.top, deck: hit.deck, color: cardOf(ctx, hit.top).color });
          }

          if (ctx.finished() || revealed.length === 0) return { cancel: true, result: null };
          const uniqueColors = new Set(revealed.map((r) => r.color));
          if (revealed.length === 5 && uniqueColors.size === 5) {
            winByCardEffect(ctx, owner);
            return { cancel: true, result: null };
          }
          const takeCard = chooseOne(
            ctx,
            owner,
            "F115.pick_revealed",
            revealed.map((r) => r.card),
          );
          const entry = revealed.find((r) => r.card === takeCard);
          let drawn: CardId | null = null;
          if (entry && ctx.op<boolean>("transfer", { from: owner, to: owner, card: entry.card, source: entry.deck, dest: "hand" })) {
            drawn = entry.card;
          }
          if (!ctx.finished()) {
            const splayable = COLORS.filter((c) => canSplayPile(ctx, owner, c, "aslant"));
            const col = chooseOne(ctx, owner, "F115.splay_aslant", splayable);
            if (col) splayColor(ctx, owner, col, "aslant");
          }
          return { cancel: true, result: drawn };
        },
      },
    ],
  },
];
