import { cardOf, COLORS, Z } from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.ts";
import {
  activeSeats,
  canSplayPile,
  figuresCfg,
  isFigureCard,
  opponentsInTurnOrder,
  topCardOf,
  topCardsOf,
} from "../model.ts";
import {
  activeSetList,
  allTopBoardCards,
  cardHasIcon,
  chooseOne,
  chooseTopBoardCard,
  chooseValue,
  decreeKarma,
  drawAndScore,
  effectiveHand,
  passiveKarma,
  scorePileOf,
  splayColor,
} from "./helpers.ts";

export const AGE6_FIGURES: readonly FigureCardSpec[] = [
  // F056: War decree + meld/tuck/score/return -> meld, tuck if red/blue, score top 5 or 6.
  {
    id: "F056",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld", "tuck", "score", "return"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.card !== undefined,
        run: (ctx, owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const melded = ctx.op<boolean>("meld", {
            seat: owner,
            card: ev.card,
            from: ev.from ?? "hand",
            owner: ev.owner ?? owner,
          });
          if (melded && !ctx.finished()) {
            const col = cardOf(ctx, ev.card).color;
            if (col === "red" || col === "blue") {
              ctx.op("tuck", { seat: owner, card: ev.card, from: "board_top", owner });
            }
          }
          if (!ctx.finished()) {
            const targets = allTopBoardCards(ctx, (e) => {
              const v = cardOf(ctx, e.card).value;
              return v === 5 || v === 6;
            });
            const hit = chooseTopBoardCard(ctx, owner, "F056.score_5_or_6", targets);
            if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
          }
          return { cancel: true, result: melded };
        },
      },
    ],
  },

  // F057: Meld -> choose value, return matching top factory card from each board, junk ach.
  {
    id: "F057",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const val = chooseValue(ctx, owner, "F057.pick_value");
          if (val === undefined) return;
          for (const seat of activeSeats(ctx)) {
            if (ctx.finished()) return;
            const matching = topCardsOf(ctx, seat)
              .filter((t) => cardOf(ctx, t.card).value === val && cardHasIcon(ctx, t.card, "factory"))
              .map((t) => t.card);
            const picked = chooseOne(ctx, owner, "F057.return_factory", matching);
            if (picked) ctx.op("return", { seat, card: picked, from: "board_top" });
          }
          if (!ctx.finished()) ctx.op("junkAchievement", { age: val });
        },
      },
    ],
  },

  // F058: Expansion decree + factory tops achievable.
  {
    id: "F058",
    karmas: [decreeKarma(0, "figures-expansion", 2), passiveKarma(1, "factory_tops_achievable")],
  },

  // F059: Demand against -> instead return hand card; opp score -> junk matching ach.
  {
    id: "F059",
    karmas: [
      {
        ordinal: 0,
        kind: "before_demand",
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const picked = chooseOne(ctx, owner, "F059.return_hand", effectiveHand(ctx, owner));
          if (picked) ctx.op("return", { seat: owner, card: picked, from: "hand" });
          return { skip: true };
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor !== owner && ev.card !== undefined,
        run: (ctx, _owner, ev) => {
          if (ev.card) ctx.op("junkAchievement", { age: cardOf(ctx, ev.card).age });
        },
      },
    ],
  },

  // F060: Passive crown bonus; dogma with no sharer -> junk 6 deck else splay right.
  {
    id: "F060",
    karmas: [
      passiveKarma(0, "crown_plus_two"),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => {
          if (ev.seat !== owner || ev.foreseen) return false;
          if (ev.featured === null) return true;
          const iconCount = (seat: string): number => {
            if (!ev.auspice) return ctx.query<number>("base.iconCount", { seat, icon: ev.featured! });
            const person = ctx.query<number>("base.iconCount", { seat, icon: "person" });
            return figuresCfg(ctx).auspice.mode === "add_person"
              ? ctx.query<number>("base.iconCount", { seat, icon: ev.featured! }) + person
              : person;
          };
          const mine = iconCount(owner);
          return opponentsInTurnOrder(ctx, owner).every((opp) => iconCount(opp) < mine);
        },
        run: (ctx, owner) => {
          const junked = ctx.op<number>("junkDeck", { age: 6 });
          if (junked === 0 && !ctx.finished()) {
            const splayable = COLORS.filter((c) => canSplayPile(ctx, owner, c, "right"));
            const col = chooseOne(ctx, owner, "F060.splay_right", splayable);
            if (col) splayColor(ctx, owner, col, "right");
          }
        },
      },
    ],
  },

  // F061: Trade decree + draw action returns hand card to draw from any set of same age.
  {
    id: "F061",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const picked = chooseOne(ctx, owner, "F061.return_hand", effectiveHand(ctx, owner));
          if (!picked) return;
          if (!ctx.op<boolean>("return", { seat: owner, card: picked, from: "hand" }) || ctx.finished()) return;
          const chosenSet = chooseOne(ctx, owner, "F061.pick_set", activeSetList(ctx));
          if (chosenSet) {
            ctx.op("draw", { seat: owner, age: cardOf(ctx, picked).age, set: chosenSet, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F062: Meld -> choose value, meld matching hand & score cards; draw action -> draw 7.
  {
    id: "F062",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner, ev) => {
          const val = chooseValue(ctx, owner, "F062.pick_value");
          if (val === undefined) return;
          const handMatches = effectiveHand(ctx, owner).filter((id) => id !== ev.card && cardOf(ctx, id).age === val);
          for (const id of handMatches) {
            if (ctx.finished()) return;
            ctx.op("meld", { seat: owner, card: id, from: "hand", owner });
          }
          const scoreMatches = scorePileOf(ctx, owner).filter((id) => id !== ev.card && cardOf(ctx, id).age === val);
          for (const id of scoreMatches) {
            if (ctx.finished()) return;
            ctx.op("meld", { seat: owner, card: id, from: "score", owner });
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          ctx.op("draw", { seat: owner, age: 7, purpose: "draw" });
        },
      },
    ],
  },

  // F063: Advancement decree + meld -> steal opp top figure of same color to hand.
  {
    id: "F063",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.card !== undefined,
        run: (ctx, owner, ev) => {
          const color = cardOf(ctx, ev.card!).color;
          const targets = opponentsInTurnOrder(ctx, owner)
            .map((opp) => ({ seat: opp, color, card: topCardOf(ctx, opp, color) }))
            .filter((e): e is { seat: string; color: string; card: CardId } => e.card !== null && isFigureCard(ctx, e.card));
          const hit = chooseTopBoardCard(ctx, owner, "F063.steal_figure", targets);
          if (hit) {
            ctx.op("transfer", { from: hit.seat, to: owner, card: hit.card, source: "board_top", dest: "hand" });
          }
        },
      },
    ],
  },

  // F064: Passive bulb icons; any meld bounces actor's top card of same color to hand.
  {
    id: "F064",
    karmas: [
      passiveKarma(0, "bulb_bonus_icons"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, _owner, ev) => ev.card !== undefined,
        run: (ctx, _owner, ev) => {
          if (!ev.card) return;
          const color = cardOf(ctx, ev.card).color;
          const top = topCardOf(ctx, ev.actor, color);
          if (top !== null) {
            ctx.op("transfer", { from: ev.actor, to: ev.actor, card: top, source: "board_top", dest: "hand" });
          }
        },
      },
    ],
  },

  // F065: Rivalry decree + score -> junk score pile, draw/score four 5s (repeat if all 5s).
  {
    id: "F065",
    karmas: [
      decreeKarma(0, "figures-rivalry", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          for (const id of [...scorePileOf(ctx, owner)]) {
            if (ctx.finished()) return;
            ctx.op("junk", { seat: owner, card: id, from: "score" });
          }
          const batch: CardId[] = [];
          for (let i = 0; i < 4; i++) {
            if (ctx.finished()) return;
            const c = drawAndScore(ctx, owner, 5);
            if (c) batch.push(c);
          }
          if (!ctx.finished() && batch.length === 4 && batch.every((id) => cardOf(ctx, id).age === 5)) {
            for (let i = 0; i < 4; i++) {
              if (ctx.finished()) return;
              drawAndScore(ctx, owner, 5);
            }
          }
        },
      },
    ],
  },
];
