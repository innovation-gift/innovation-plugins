import { cardOf, COLORS, Z } from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.js";
import { activeSeats, boardPile, topCardOf } from "../model.js";
import {
  allTopBoardCards,
  cardHasIcon,
  chooseOne,
  chooseTopBoardCard,
  claimAvailableAchievement,
  decreeKarma,
  drawAndReveal,
  effectiveHand,
  isFirstAction,
  passiveKarma,
  splayColor,
} from "./helpers.js";

export const AGE5_FIGURES: readonly FigureCardSpec[] = [
  // F046: Opp achieve -> claim another if eligible; yellow dogma -> purple board to pool.
  {
    id: "F046",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor !== owner,
        run: (ctx, owner, ev) => {
          claimAvailableAchievement(ctx, owner, "F046.claim_other", {
            excludeAge: ev.age,
            requireEligible: true,
          });
        },
      },
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.color === "yellow",
        run: (ctx, owner) => {
          const cards = [...ctx.pile(Z.board(owner, "purple")).cards];
          for (const card of cards) {
            if (ctx.finished()) return;
            ctx.op("transfer", {
              from: owner,
              to: owner,
              card,
              source: "board_any",
              dest: Z.pool(cardOf(ctx, card).age),
            });
          }
        },
      },
    ],
  },

  // F047: War decree + return -> score bottom green; if crown, achieve new bottom green if eligible.
  {
    id: "F047",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["return"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const green = ctx.pile(Z.board(owner, "green")).cards;
          const bottom = green[0];
          if (!bottom) return;
          const scored = ctx.op<boolean>("score", { seat: owner, card: bottom, from: "board_bottom", owner });
          if (!scored || ctx.finished() || !cardHasIcon(ctx, bottom, "crown")) return;
          const nextBottom = ctx.pile(Z.board(owner, "green")).cards[0];
          if (!nextBottom) return;
          const age = cardOf(ctx, nextBottom).age;
          const maxAge = ctx.query<number>("base.achieveMaxAge", { seat: owner });
          const req = ctx.slot<number>("achieve.cost", { seat: owner, age });
          const score = ctx.query<number>("base.scoreTotal", { seat: owner });
          if (maxAge >= age && score >= req) {
            ctx.op("achieveCard", { seat: owner, card: nextBottom, from: "board_bottom", owner });
          }
        },
      },
    ],
  },

  // F048: Passive hand achieve discount; draw -> optionally return 5 to draw 6.
  {
    id: "F048",
    karmas: [
      passiveKarma(0, "hand_achieve_cost_discount"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && effectiveHand(ctx, owner).some((id) => cardOf(ctx, id).age === 5),
        run: (ctx, owner) => {
          const fives = effectiveHand(ctx, owner).filter((id) => cardOf(ctx, id).age === 5);
          const picked = chooseOne(ctx, owner, "F048.return_five", fives, true);
          if (picked && ctx.op<boolean>("return", { seat: owner, card: picked, from: "hand" })) {
            if (!ctx.finished()) ctx.op("draw", { seat: owner, age: 6, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F049: Expansion decree + factory*achievements score.
  {
    id: "F049",
    karmas: [decreeKarma(0, "figures-expansion", 2), passiveKarma(1, "factory_per_achievement_score")],
  },

  // F050: 5th hand card draw -> free ach <= age; 1st hand card draw -> draw 6.
  {
    id: "F050",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && ev.to === undefined && ctx.pile(Z.hand(owner)).cards.length === 4,
        run: (ctx, owner, ev) => {
          claimAvailableAchievement(ctx, owner, "F050.claim_le", { maxAge: ev.age ?? 1 });
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && ev.to === undefined && ctx.pile(Z.hand(owner)).cards.length === 0,
        run: (ctx, owner) => {
          ctx.op("draw", { seat: owner, age: 6, purpose: "draw" });
        },
      },
    ],
  },

  // F051: Draw action -> instead score crown top; any draw -> free matching-age achievement.
  {
    id: "F051",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const crowns = allTopBoardCards(ctx, (e) => cardHasIcon(ctx, e.card, "crown"));
          const hit = chooseTopBoardCard(ctx, owner, "F051.score_crown", crowns);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
          return { cancel: true, result: null };
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.age !== undefined,
        run: (ctx, owner, ev) => {
          claimAvailableAchievement(ctx, owner, "F051.claim_match", { exactAge: ev.age! });
        },
      },
    ],
  },

  // F052: Draw action -> draw 1 & transfer to any board; dogma -> splay right matching top values.
  {
    id: "F052",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const drawn = ctx.op<CardId | null>("draw", { seat: owner, age: 1, purpose: "draw" });
          if (!drawn || ctx.finished()) return;
          const target = chooseOne(ctx, owner, "F052.pick_player", activeSeats(ctx));
          if (target) {
            ctx.op("transfer", { from: owner, to: target, card: drawn, source: "hand", dest: "board_top" });
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner,
        run: (ctx, owner, ev) => {
          const val = cardOf(ctx, ev.card).value;
          for (const color of COLORS) {
            if (ctx.finished()) return;
            const top = topCardOf(ctx, owner, color);
            if (top !== null && cardOf(ctx, top).value === val) {
              splayColor(ctx, owner, color, "right");
            }
          }
        },
      },
    ],
  },

  // F053: 1st action dogma -> junk 6 deck, draw/reveal 1x7 / 2x8 / 3x9, return if clocks exceed board.
  {
    id: "F053",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isFirstAction(ctx, owner),
        run: (ctx, owner) => {
          ctx.op("junkDeck", { age: 6 });
          if (ctx.finished()) return { cancel: true };
          const mode = chooseOne(ctx, owner, "F053.pick_draw", ["1x7", "2x8", "3x9"] as const);
          const count = mode === "3x9" ? 3 : mode === "2x8" ? 2 : 1;
          const age = mode === "3x9" ? 9 : mode === "2x8" ? 8 : 7;
          const drawn: CardId[] = [];
          for (let i = 0; i < count; i++) {
            if (ctx.finished()) return { cancel: true };
            const id = drawAndReveal(ctx, owner, age);
            if (id) drawn.push(id);
          }
          if (ctx.finished() || drawn.length === 0) return { cancel: true };
          let drawnClocks = 0;
          for (const id of drawn) {
            for (const ic of Object.values(cardOf(ctx, id).slots)) {
              if (ic === "clock") drawnClocks++;
            }
          }
          const boardClocks = ctx.query<number>("base.iconCount", { seat: owner, icon: "clock" });
          if (drawnClocks > boardClocks) {
            for (const id of drawn) {
              if (ctx.finished()) return { cancel: true };
              ctx.op("return", { seat: owner, card: id, from: "hand" });
            }
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F054: Meld 5th visible card of a color -> free achievement.
  {
    id: "F054",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (ctx, owner, ev) => {
          if (ev.actor !== owner || !ev.card) return false;
          const pile = boardPile(ctx, owner, cardOf(ctx, ev.card).color);
          return pile.splay !== "none" && pile.cards.length === 4;
        },
        run: (ctx, owner) => {
          claimAvailableAchievement(ctx, owner, "F054.claim_any", { includeSpecials: true });
        },
      },
    ],
  },

  // F055: Standard achieve -> free +1 achievement; meld -> score all cards of a board color.
  {
    id: "F055",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && Boolean(ev.isStandardAchieve) && ev.age !== undefined,
        run: (ctx, owner, ev) => {
          claimAvailableAchievement(ctx, owner, "F055.claim_plus1", { exactAge: ev.age! + 1 });
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const nonEmpty = COLORS.filter((c) => ctx.pile(Z.board(owner, c)).cards.length > 0);
          const color = chooseOne(ctx, owner, "F055.score_color", nonEmpty);
          if (!color) return;
          for (;;) {
            if (ctx.finished()) return;
            const pile = ctx.pile(Z.board(owner, color)).cards;
            const top = pile[pile.length - 1];
            if (!top) break;
            if (!ctx.op<boolean>("score", { seat: owner, card: top, from: "board_top", owner })) break;
          }
        },
      },
    ],
  },
];
