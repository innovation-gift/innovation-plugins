import { cardOf, COLORS, Z } from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.ts";
import {
  activeSeats,
  boardPile,
  canSplayPile,
  isFigureCard,
  topCardOf,
  topFiguresOf,
} from "../model.ts";
import {
  allTopBoardCards,
  cardHasIcon,
  chooseFromAnyScorePile,
  chooseOne,
  chooseTopBoardCard,
  decreeKarma,
  effectiveHand,
  passiveKarma,
  scorePileOf,
  splayColor,
  trySelfExecute,
  trySuperExecute,
  winByCardEffect,
} from "./helpers.ts";

export const AGE8_FIGURES: readonly FigureCardSpec[] = [
  // F076: War decree + score non-figure -> score top of color from all boards & score any score card.
  {
    id: "F076",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "instead",
        matches: (ctx, owner, ev) => ev.actor === owner && ev.card !== undefined && !isFigureCard(ctx, ev.card),
        run: (ctx, owner, ev) => {
          const color = cardOf(ctx, ev.card!).color;
          for (const seat of activeSeats(ctx)) {
            if (ctx.finished()) return { cancel: true, result: true };
            const top = topCardOf(ctx, seat, color);
            if (top !== null) ctx.op("score", { seat: owner, card: top, from: "board_top", owner: seat });
          }
          if (!ctx.finished()) {
            const hit = chooseFromAnyScorePile(ctx, owner, "F076.score_any");
            if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "score", owner: hit.owner });
          }
          return { cancel: true, result: true };
        },
      },
    ],
  },

  // F077: Draw 8 -> junk 8 deck; meld -> meld & self-execute.
  {
    id: "F077",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.age === 8,
        run: (ctx) => {
          ctx.op("junkDeck", { age: 8 });
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.card !== undefined,
        run: (ctx, owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const ok = ctx.op<boolean>("meld", {
            seat: owner,
            card: ev.card,
            from: ev.from ?? "hand",
            owner: ev.owner ?? owner,
            fromAction: ev.fromAction,
          });
          if (ok && !ctx.finished()) trySelfExecute(ctx, owner, ev.card);
          return { cancel: true, result: ok };
        },
      },
    ],
  },

  // F078: Dogma color not splayed left on own board -> splay it left on any board, draw two 2s, 5th left wins.
  {
    id: "F078",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => boardPile(ctx, owner, ev.color).splay !== "left",
        run: (ctx, owner, ev) => {
          const candidates = activeSeats(ctx).filter((s) => canSplayPile(ctx, s, ev.color, "left"));
          const target = chooseOne(ctx, owner, "F078.splay_left", candidates);
          let splayedOwn = false;
          if (target) {
            const ok = ctx.op<boolean>("splay", { seat: target, color: ev.color, direction: "left", actor: owner });
            if (ok && target === owner) splayedOwn = true;
          }
          for (let i = 0; i < 2; i++) {
            if (ctx.finished()) return;
            ctx.op("draw", { seat: owner, age: 2, purpose: "draw" });
          }
          if (!ctx.finished() && splayedOwn && COLORS.every((c) => boardPile(ctx, owner, c).splay === "left")) {
            winByCardEffect(ctx, owner);
          }
        },
      },
    ],
  },

  // F079: Expansion decree + meld -> score opp top without bulb/clock; if highest in score, draw 9.
  {
    id: "F079",
    karmas: [
      decreeKarma(0, "figures-expansion", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const targets = allTopBoardCards(
            ctx,
            (e) => e.seat !== owner && !cardHasIcon(ctx, e.card, "bulb") && !cardHasIcon(ctx, e.card, "clock"),
          );
          const hit = chooseTopBoardCard(ctx, owner, "F079.score_opp", targets);
          if (!hit) return;
          if (!ctx.op<boolean>("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat })) return;
          if (ctx.finished()) return;
          const scoredAge = cardOf(ctx, hit.card).age;
          const maxScoreAge = scorePileOf(ctx, owner).reduce((m, id) => Math.max(m, cardOf(ctx, id).age), 0);
          if (scoredAge >= maxScoreAge) {
            ctx.op("draw", { seat: owner, age: 9, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F080: Trade decree + any dogma splays color up on own board.
  {
    id: "F080",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: () => true,
        run: (ctx, owner, ev) => {
          splayColor(ctx, owner, ev.color, "up");
        },
      },
    ],
  },

  // F081: Passive clock^2 score; any score junks a card from actor's score pile.
  {
    id: "F081",
    karmas: [
      passiveKarma(0, "clock_squared_score"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: () => true,
        run: (ctx, owner, ev) => {
          const sp = scorePileOf(ctx, ev.actor);
          if (sp.length === 0) return;
          const options = sp.map((id, i) => ({
            id: ev.actor === owner ? id : `${i}:age_${cardOf(ctx, id).age}`,
            card: id,
          }));
          const picked = chooseOne(ctx, owner, "F081.junk_score", options.map((o) => o.id));
          const hit = options.find((o) => o.id === picked);
          if (hit) ctx.op("junk", { seat: ev.actor, card: hit.card, from: "score" });
        },
      },
    ],
  },

  // F082: Passive score values >6 = ach; draw value absent from hand -> draw 9.
  {
    id: "F082",
    karmas: [
      passiveKarma(0, "high_score_values_ach"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner &&
          ev.age !== undefined &&
          !effectiveHand(ctx, owner).some((id) => cardOf(ctx, id).age === ev.age),
        run: (ctx, owner) => {
          ctx.op("draw", { seat: owner, age: 9, purpose: "draw" });
        },
      },
    ],
  },

  // F083: Advancement decree + draw action melds all bulb/clock cards from every hand.
  {
    id: "F083",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          for (const seat of activeSeats(ctx)) {
            const matching = ctx
              .pile(Z.hand(seat))
              .cards.filter((id) => cardHasIcon(ctx, id, "bulb") || cardHasIcon(ctx, id, "clock"));
            for (const id of matching) {
              if (ctx.finished()) return;
              ctx.op("meld", { seat: owner, card: id, from: "hand", owner: seat });
            }
          }
        },
      },
    ],
  },

  // F084: Bulb-featured dogma -> draw/junk 10 and super-execute it.
  {
    id: "F084",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.featured === "bulb",
        run: (ctx, owner) => {
          const drawn = ctx.op<CardId | null>("draw", { seat: owner, age: 10, purpose: "draw" });
          if (drawn && !ctx.finished()) {
            ctx.op("junk", { seat: owner, card: drawn, from: "hand" });
            if (!ctx.finished()) trySuperExecute(ctx, owner, drawn);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F085: Prevent fade + melding 5th top figure wins.
  {
    id: "F085",
    karmas: [
      passiveKarma(0, "prevent_fade"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (ctx, owner, ev) =>
          ev.actor === owner &&
          ev.card !== undefined &&
          isFigureCard(ctx, ev.card) &&
          topFiguresOf(ctx, owner).length >= 4,
        run: (ctx, owner) => {
          winByCardEffect(ctx, owner);
          return { cancel: true, result: false };
        },
      },
    ],
  },
];
