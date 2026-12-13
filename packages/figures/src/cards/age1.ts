import { cardOf } from "@innovation/card-sdk";
import type { FigureCardSpec } from "../karma.ts";
import { activeSeats, isFigureCard, topCardOf } from "../model.ts";
import {
  cardHasIcon,
  chooseOne,
  decreeKarma,
  drawAndAchieve,
  drawAndMeld,
  drawAndScore,
  drawAndTuck,
  effectiveHand,
  isFirstAction,
  isSecondAction,
  isSourceOwnerHand,
  passiveKarma,
  splayColor,
  trySelfExecute,
  trySuperExecute,
} from "./helpers.ts";

export const AGE1_FIGURES: readonly FigureCardSpec[] = [
  // F001: Counter-demand on activator.
  {
    id: "F001",
    karmas: [
      {
        ordinal: 0,
        kind: "before_demand",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.activator !== owner,
        run: (ctx, owner, ev) => {
          ctx.invoke("base", "runCardEffect", {
            seat: ev.activator,
            activator: owner,
            card: ev.card,
            ordinal: ev.ordinal,
            demand: true,
            sharing: false,
          });
        },
      },
    ],
  },

  // F002: Passive castle icons & opponent score penalty.
  {
    id: "F002",
    karmas: [passiveKarma(0, "castle_bonus_icons"), passiveKarma(1, "opp_castle_score_penalty")],
  },

  // F003: War decree + hand score points.
  {
    id: "F003",
    karmas: [decreeKarma(0, "figures-war", 2), passiveKarma(1, "hand_score_plus_one")],
  },

  // F004: Self-execute melded non-figure; 6th tuck/score draws and achieves 1.
  {
    id: "F004",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && Boolean(ev.fromAction) && ev.card !== undefined && !isFigureCard(ctx, ev.card),
        run: (ctx, owner, ev) => {
          if (ev.card) trySelfExecute(ctx, owner, ev.card);
          return { cancel: true, result: false };
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["tuck", "score"],
        mode: "first",
        matches: (ctx, owner, ev) => {
          if (ev.actor !== owner) return false;
          if (ev.op === "tuck") return ctx.store<number>("tuckedThisTurn", owner) === 5;
          if (ev.op === "score") return ctx.store<number>("scoredThisTurn", owner) === 5;
          return false;
        },
        run: (ctx, owner) => {
          drawAndAchieve(ctx, owner, 1);
        },
      },
    ],
  },

  // F005: Draw 1 on first action -> draw and score count of 1s in hand.
  {
    id: "F005",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) => ev.actor === owner && isFirstAction(ctx, owner) && ev.age === 1,
        run: (ctx, owner) => {
          const ones = effectiveHand(ctx, owner).filter((id) => cardOf(ctx, id).age === 1).length;
          drawAndScore(ctx, owner, ones);
        },
      },
    ],
  },

  // F006: Expansion decree + draw/tuck 2 on meld (return if no castle).
  {
    id: "F006",
    karmas: [
      decreeKarma(0, "figures-expansion", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const drawn = drawAndTuck(ctx, owner, 2);
          if (drawn && !ctx.finished() && !cardHasIcon(ctx, drawn, "castle")) {
            ctx.op("return", { seat: owner, card: drawn, from: "board_any" });
          }
        },
      },
    ],
  },

  // F007: Drawing >1 with a 1 in hand returns hand and draws same value per card.
  {
    id: "F007",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner &&
          (ev.age ?? 0) > 1 &&
          effectiveHand(ctx, owner).some((id) => cardOf(ctx, id).age === 1),
        run: (ctx, owner, ev) => {
          const hand = [...effectiveHand(ctx, owner)];
          let returned = 0;
          for (const id of hand) {
            if (ctx.finished()) return;
            if (ctx.op<boolean>("return", { seat: owner, card: id, from: "hand" })) returned++;
          }
          const age = ev.age ?? 2;
          for (let i = 0; i < returned; i++) {
            if (ctx.finished()) return;
            ctx.op("draw", { seat: owner, age, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F008: Trade decree + draw/score 2 on first action draw.
  {
    id: "F008",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) => ev.actor === owner && isFirstAction(ctx, owner),
        run: (ctx, owner) => {
          drawAndScore(ctx, owner, 2);
        },
      },
    ],
  },

  // F009: Force sharing eligibility and junk age-1 achievement.
  {
    id: "F009",
    karmas: [
      {
        ordinal: 0,
        kind: "before_sharing",
        matches: (_ctx, owner, ev) =>
          owner !== ev.seat &&
          ev.featured !== null &&
          ev.opponents.some((o) => o.seat === owner && !o.forceShare && o.icons < ev.mine),
        run: (ctx, owner, ev) => {
          const entry = ev.opponents.find((o) => o.seat === owner);
          if (entry) entry.forceShare = true;
          ctx.op("junkAchievement", { age: 1 });
        },
      },
    ],
  },

  // F010: Passive unsplayed colors raise achieve max age.
  {
    id: "F010",
    karmas: [passiveKarma(0, "unsplayed_achieve_max_age")],
  },

  // F011: Dogma 1 on 2nd action -> draw/meld 2, splay left, return tops if age 2.
  {
    id: "F011",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.seat === owner && !ev.foreseen && isSecondAction(ctx, owner) && cardOf(ctx, ev.card).value === 1,
        run: (ctx, owner) => {
          const drawn = drawAndMeld(ctx, owner, 2);
          if (!drawn || ctx.finished()) return;
          const color = cardOf(ctx, drawn).color;
          const splayed = splayColor(ctx, owner, color, "left");
          if (splayed && cardOf(ctx, drawn).age === 2 && !ctx.finished()) {
            for (const seat of activeSeats(ctx)) {
              if (ctx.finished()) return;
              const top = topCardOf(ctx, seat, color);
              if (top !== null) ctx.op("return", { seat, card: top, from: "board_top" });
            }
          }
        },
      },
    ],
  },

  // F012: Advancement decree + draw 2 on leaf dogma.
  {
    id: "F012",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.featured === "leaf",
        run: (ctx, owner) => {
          ctx.op("draw", { seat: owner, age: 2, purpose: "draw" });
        },
      },
    ],
  },

  // F013: Dogma on 2nd action -> instead score hand card and super-execute it.
  {
    id: "F013",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isSecondAction(ctx, owner),
        run: (ctx, owner) => {
          const hand = effectiveHand(ctx, owner);
          const picked = chooseOne(ctx, owner, "F013.score_hand", hand);
          if (picked && ctx.op<boolean>("score", { seat: owner, card: picked, from: "hand", owner })) {
            trySuperExecute(ctx, owner, picked);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F014: Rivalry decree + castle score bonus.
  {
    id: "F014",
    karmas: [decreeKarma(0, "figures-rivalry", 2), passiveKarma(1, "castle_score_plus_one")],
  },

  // F015: Dogma -> draw/tuck 2 & return diff color top; hand figure junk/return -> tuck.
  {
    id: "F015",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner,
        run: (ctx, owner, ev) => {
          const drawn = drawAndTuck(ctx, owner, 2);
          if (!drawn || ctx.finished()) return;
          const drawnColor = cardOf(ctx, drawn).color;
          if (drawnColor !== ev.color) {
            const top = topCardOf(ctx, owner, drawnColor);
            if (top !== null) ctx.op("return", { seat: owner, card: top, from: "board_top" });
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["junk", "return"],
        mode: "instead",
        matches: (ctx, owner, ev) =>
          ev.actor === owner &&
          ev.card !== undefined &&
          isFigureCard(ctx, ev.card) &&
          isSourceOwnerHand(ev.from, ev.owner, owner),
        run: (ctx, owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const ok = ctx.op<boolean>("tuck", {
            seat: owner,
            card: ev.card,
            from: ev.from ?? "hand",
            owner: ev.owner ?? owner,
          });
          return { cancel: true, result: ok };
        },
      },
    ],
  },
];
