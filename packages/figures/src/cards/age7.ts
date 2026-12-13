import { cardOf, Z } from "@innovation/card-sdk";
import type { FigureCardSpec } from "../karma.ts";
import { activeSeats, boardPile, isFigureCard, opponentsInTurnOrder, topCardsOf } from "../model.ts";
import {
  allTopBoardCards,
  cardHasIcon,
  chooseCards,
  chooseFromAnyScorePile,
  chooseOne,
  chooseTopBoardCard,
  decreeKarma,
  drawAndTuck,
  effectiveHand,
  isSourceOwnerScore,
  passiveKarma,
  splayColor,
  winByCardEffect,
} from "./helpers.ts";

export const AGE7_FIGURES: readonly FigureCardSpec[] = [
  // F066: Demand dogma -> transfer top leaf of another color to any board; 7 leaf = ach.
  {
    id: "F066",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, _owner, ev) =>
          cardOf(ctx, ev.card).effects.some((e) => e.kind === "demand" || e.kind === "compel"),
        run: (ctx, owner, ev) => {
          const targets = allTopBoardCards(ctx, (e) => e.color !== ev.color && cardHasIcon(ctx, e.card, "leaf"));
          const hit = chooseTopBoardCard(ctx, owner, "F066.pick_leaf", targets);
          if (!hit || ctx.finished()) return;
          const destSeat = chooseOne(ctx, owner, "F066.pick_player", activeSeats(ctx));
          if (destSeat) {
            ctx.op("transfer", { from: hit.seat, to: destSeat, card: hit.card, source: "board_top", dest: "board_top" });
          }
        },
      },
      passiveKarma(1, "seven_leaf_achievement"),
    ],
  },

  // F067: Dogma color opp splayed right -> unsplay it; opp draw -> draw/tuck 7.
  {
    id: "F067",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.seat === owner &&
          opponentsInTurnOrder(ctx, owner).some((opp) => boardPile(ctx, opp, ev.color).splay === "right"),
        run: (ctx, owner, ev) => {
          const opps = opponentsInTurnOrder(ctx, owner).filter((opp) => boardPile(ctx, opp, ev.color).splay === "right");
          const target = chooseOne(ctx, owner, "F067.unsplay_opp", opps);
          if (target) ctx.op("splay", { seat: target, color: ev.color, direction: "none", actor: owner });
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor !== owner,
        run: (ctx, owner) => {
          drawAndTuck(ctx, owner, 7);
        },
      },
    ],
  },

  // F068: Achieve -> return 3 hand cards, if so achieve rest of hand.
  {
    id: "F068",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const hand = effectiveHand(ctx, owner);
          if (hand.length === 0) return;
          const toReturn = chooseCards(ctx, owner, "F068.return_three", hand, 3, 3);
          let returned = 0;
          for (const id of toReturn) {
            if (ctx.finished()) return;
            if (ctx.op<boolean>("return", { seat: owner, card: id, from: "hand" })) returned++;
          }
          if (returned === 3 && !ctx.finished()) {
            for (const id of [...effectiveHand(ctx, owner)]) {
              if (ctx.finished()) return;
              ctx.op("achieveCard", { seat: owner, card: id, from: "hand", owner });
            }
          }
        },
      },
    ],
  },

  // F069: Expansion decree + pure-cancel protection for own score pile.
  {
    id: "F069",
    karmas: [
      decreeKarma(0, "figures-expansion", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["transfer", "return", "score", "meld", "junk"],
        mode: "instead",
        skipGuard: true,
        matches: (_ctx, owner, ev) => isSourceOwnerScore(ev.from, ev.owner, owner),
        run: () => ({ cancel: true, result: false }),
      },
    ],
  },

  // F070: Dogma right-splayed color -> splay up; achieve -> bottom yellow cards to pool.
  {
    id: "F070",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => ev.seat === owner && boardPile(ctx, owner, ev.color).splay === "right",
        run: (ctx, owner, ev) => {
          splayColor(ctx, owner, ev.color, "up");
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          for (const seat of activeSeats(ctx)) {
            if (ctx.finished()) return;
            const bottom = ctx.pile(Z.board(seat, "yellow")).cards[0];
            if (bottom) {
              ctx.op("transfer", {
                from: seat,
                to: seat,
                card: bottom,
                source: "board_bottom",
                dest: Z.pool(cardOf(ctx, bottom).age),
              });
            }
          }
        },
      },
    ],
  },

  // F071: Passive 2x standard icon achievements; any transfer junks 7 deck.
  {
    id: "F071",
    karmas: [
      passiveKarma(0, "double_icon_achievements"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["transfer"],
        mode: "first",
        matches: () => true,
        run: (ctx) => {
          ctx.op("junkDeck", { age: 7 });
        },
      },
    ],
  },

  // F072: Advancement decree + achieve -> win if tied/most achievements else draw 8.
  {
    id: "F072",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const mine = ctx.query<number>("base.achievementCount", { seat: owner });
          const oppHasMore = opponentsInTurnOrder(ctx, owner).some(
            (opp) => ctx.query<number>("base.achievementCount", { seat: opp }) > mine,
          );
          if (!oppHasMore) {
            winByCardEffect(ctx, owner);
          } else {
            ctx.op("draw", { seat: owner, age: 8, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F073: Passive hand standard icons; any return <8 -> draw 8.
  {
    id: "F073",
    karmas: [
      passiveKarma(0, "hand_standard_icons"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["return"],
        mode: "first",
        matches: (ctx, _owner, ev) => ev.card !== undefined && cardOf(ctx, ev.card).age < 8,
        run: (ctx, owner) => {
          ctx.op("draw", { seat: owner, age: 8, purpose: "draw" });
        },
      },
    ],
  },

  // F074: Meld 10 with 5 unique top values -> win; shared opponent hands before 2nd action.
  {
    id: "F074",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (ctx, owner, ev) => {
          if (ev.actor !== owner || !ev.card || cardOf(ctx, ev.card).value !== 10) return false;
          const uniqueTops = new Set(topCardsOf(ctx, owner).map((t) => cardOf(ctx, t.card).value));
          return uniqueTops.size >= 5;
        },
        run: (ctx, owner) => {
          winByCardEffect(ctx, owner);
          return { cancel: true, result: false };
        },
      },
      passiveKarma(1, "shared_opponent_hands"),
    ],
  },

  // F075: Rivalry decree + score -> score or move to pool a figure from any score pile.
  {
    id: "F075",
    karmas: [
      decreeKarma(0, "figures-rivalry", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const hit = chooseFromAnyScorePile(ctx, owner, "F075.pick_figure", (id) => isFigureCard(ctx, id));
          if (!hit || ctx.finished()) return;
          const mode = chooseOne(ctx, owner, "F075.pick_dest", ["score", "available_achievements"] as const);
          if (mode === "score") {
            ctx.op("score", { seat: owner, card: hit.card, from: "score", owner: hit.owner });
          } else if (mode === "available_achievements") {
            ctx.op("transfer", {
              from: hit.owner,
              to: hit.owner,
              card: hit.card,
              source: "score",
              dest: Z.pool(cardOf(ctx, hit.card).age),
            });
          }
        },
      },
    ],
  },
];
