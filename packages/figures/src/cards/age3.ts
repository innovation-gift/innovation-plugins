import { cardOf, COLORS, countVisibleSlotIcon, Z } from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.ts";
import { baseCfg, isFigureCard, opponentsInTurnOrder, topCardOf } from "../model.ts";
import {
  allTopBoardCards,
  availableStandardAges,
  cardHasIcon,
  chooseOne,
  chooseTopBoardCard,
  decreeKarma,
  drawAndMeld,
  effectiveHand,
  isFirstAction,
  passiveKarma,
  scorePileOf,
  splayColor,
  trySuperExecute,
} from "./helpers.ts";

export const AGE3_FIGURES: readonly FigureCardSpec[] = [
  // F026: Draw 3 -> score top red <4; passive 2-castle icon boost.
  {
    id: "F026",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.age === 3,
        run: (ctx, owner) => {
          const targets = allTopBoardCards(ctx, (e) => e.color === "red" && cardOf(ctx, e.card).value < 4);
          const hit = chooseTopBoardCard(ctx, owner, "F026.score_red", targets);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
        },
      },
      passiveKarma(1, "castle_pair_other_icons"),
    ],
  },

  // F027: War decree + demand dogma scores opp castle tops.
  {
    id: "F027",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) =>
          ev.seat === owner &&
          cardOf(ctx, ev.card).effects.some((e) => e.kind === "demand" || e.kind === "compel"),
        run: (ctx, owner) => {
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            for (const color of COLORS) {
              if (ctx.finished()) return { cancel: true };
              const top = topCardOf(ctx, opp, color);
              if (top !== null && cardHasIcon(ctx, top, "castle")) {
                ctx.op("score", { seat: owner, card: top, from: "board_top", owner: opp });
              }
            }
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F028: Expansion decree + 1st action dogma junks lowest achievement & super-executes it.
  {
    id: "F028",
    karmas: [
      decreeKarma(0, "figures-expansion", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isFirstAction(ctx, owner),
        run: (ctx, owner) => {
          const ages = availableStandardAges(ctx);
          if (ages.length === 0) return { cancel: true };
          const lowest = ages[0]!;
          const poolCards = ctx.pile(Z.pool(lowest)).cards;
          const target = poolCards[poolCards.length - 1];
          if (target && ctx.op<boolean>("junkAchievement", { age: lowest })) {
            trySuperExecute(ctx, owner, target);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F029: Draw -> tuck same-value card from own hand or opp score pile.
  {
    id: "F029",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.age !== undefined,
        run: (ctx, owner, ev) => {
          const age = ev.age!;
          const options: Array<{ id: string; seat: string; card: CardId; from: "hand" | "score" }> = [];
          for (const id of effectiveHand(ctx, owner)) {
            if (cardOf(ctx, id).age === age) {
              options.push({ id: `hand:${id}`, seat: owner, card: id, from: "hand" });
            }
          }
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            const sp = scorePileOf(ctx, opp);
            for (let i = 0; i < sp.length; i++) {
              const card = sp[i]!;
              if (cardOf(ctx, card).age === age) {
                options.push({ id: `score:${opp}:${i}:age_${age}`, seat: opp, card, from: "score" });
              }
            }
          }
          const picked = chooseOne(ctx, owner, "F029.tuck_match", options.map((o) => o.id));
          const hit = options.find((o) => o.id === picked);
          if (hit) ctx.op("tuck", { seat: owner, card: hit.card, from: hit.from, owner: hit.seat });
        },
      },
    ],
  },

  // F030: Score non-figure or splay left -> instead splay color right; passive visible board score.
  {
    id: "F030",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["score", "splay"],
        mode: "instead",
        matches: (ctx, owner, ev) => {
          if (ev.actor !== owner) return false;
          if (ev.op === "score") return ev.card !== undefined && !isFigureCard(ctx, ev.card);
          if (ev.op === "splay") return ev.owner === owner && ev.splayDirection === "left";
          return false;
        },
        run: (ctx, owner, ev) => {
          const color = ev.op === "score" ? cardOf(ctx, ev.card!).color : ev.splayColor!;
          const ok = splayColor(ctx, owner, color, "right");
          return { cancel: true, result: ok };
        },
      },
      passiveKarma(1, "visible_board_score"),
    ],
  },

  // F031: Trade decree + meld draws/melds 3 (return if no leaf).
  {
    id: "F031",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const drawn = drawAndMeld(ctx, owner, 3);
          if (drawn && !ctx.finished() && !cardHasIcon(ctx, drawn, "leaf")) {
            ctx.op("return", { seat: owner, card: drawn, from: "board_any" });
          }
        },
      },
    ],
  },

  // F032: Draw action -> tuck top castle card anywhere, draw count of castle/bulb in a board color.
  {
    id: "F032",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const castles = allTopBoardCards(ctx, (e) => cardHasIcon(ctx, e.card, "castle"));
          const hit = chooseTopBoardCard(ctx, owner, "F032.tuck_castle", castles);
          if (hit) ctx.op("tuck", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
          if (ctx.finished()) return { cancel: true, result: null };
          const boardColors = COLORS.filter((c) => ctx.pile(Z.board(owner, c)).cards.length > 0);
          const chosenColor = chooseOne(ctx, owner, "F032.pick_color", boardColors.length > 0 ? boardColors : COLORS);
          if (!chosenColor) return { cancel: true, result: null };
          const count =
            countVisibleSlotIcon(ctx, owner, chosenColor, "castle") +
            countVisibleSlotIcon(ctx, owner, chosenColor, "bulb");
          const drawn = ctx.op<CardId | null>("draw", { seat: owner, age: count, purpose: "draw" });
          return { cancel: true, result: drawn };
        },
      },
    ],
  },

  // F033: Advancement decree + melding card matching top red value returns it and draws/melds +1.
  {
    id: "F033",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (ctx, owner, ev) => {
          if (ev.actor !== owner || !ev.card) return false;
          const topRed = topCardOf(ctx, owner, "red");
          if (topRed === null) return false;
          const cardVal = ev.from === "board_top" || ev.from === "board_bottom" || ev.from === "board_any"
            ? cardOf(ctx, ev.card).value
            : cardOf(ctx, ev.card).age;
          return cardVal === cardOf(ctx, topRed).value;
        },
        run: (ctx, owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const nextAge = cardOf(ctx, ev.card).age + 1;
          ctx.op("return", { seat: ev.owner ?? owner, card: ev.card, from: ev.from ?? "hand" });
          if (ctx.finished()) return { cancel: true, result: false };
          const drawn = drawAndMeld(ctx, owner, nextAge);
          return { cancel: true, result: drawn !== null };
        },
      },
    ],
  },

  // F034: Rivalry decree + standard achieve optionally achieves dual-eligible score card first.
  {
    id: "F034",
    karmas: [
      decreeKarma(0, "figures-rivalry", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && Boolean(ev.isStandardAchieve) && ev.age !== undefined,
        run: (ctx, owner, ev) => {
          const targetAge = ev.age!;
          const maxAchAge = ctx.query<number>("base.achieveMaxAge", { seat: owner });
          if (maxAchAge < targetAge) return;
          const totalScore = ctx.query<number>("base.scoreTotal", { seat: owner });
          const costMult = baseCfg(ctx).achievements.costMultiplier;
          const targetCost = ctx.slot<number>("achieve.cost", { seat: owner, age: targetAge });
          const eligible = scorePileOf(ctx, owner).filter((id) => {
            const age = cardOf(ctx, id).age;
            if (age > maxAchAge) return false;
            const remainingScore = totalScore - age;
            const cardCost = ctx.slot<number>("achieve.cost", { seat: owner, age });
            const targetCostAfter = targetCost + (age === targetAge ? targetAge * costMult : 0);
            return remainingScore >= cardCost && remainingScore >= targetCostAfter;
          });
          const picked = chooseOne(ctx, owner, "F034.achieve_score", eligible, true);
          if (picked) ctx.op("achieveCard", { seat: owner, card: picked, from: "score", owner });
        },
      },
    ],
  },

  // F035: Own share draw draws 2 more; other's share draw scores own hand card.
  {
    id: "F035",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.purpose === "share",
        run: (ctx, owner, ev) => {
          const age = ev.age ?? 1;
          for (let i = 0; i < 2; i++) {
            if (ctx.finished()) return;
            ctx.op("draw", { seat: owner, age, purpose: "draw" });
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor !== owner && ev.purpose === "share",
        run: (ctx, owner) => {
          const picked = chooseOne(ctx, owner, "F035.score_hand", effectiveHand(ctx, owner));
          if (picked) ctx.op("score", { seat: owner, card: picked, from: "hand", owner });
        },
      },
    ],
  },
];
