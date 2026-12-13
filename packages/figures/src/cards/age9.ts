import { cardOf, COLORS, Z } from "@innovation/card-sdk";
import type { FigureCardSpec } from "../karma.ts";
import { activeSeats, canSplayPile, highestTopOf, topCardOf } from "../model.ts";
import {
  allTopBoardCards,
  availableStandardAges,
  chooseOne,
  chooseTopBoardCard,
  decreeKarma,
  drawAndAchieve,
  drawAndReveal,
  drawAndScore,
  effectiveHand,
  isSecondAction,
  passiveKarma,
  scorePileOf,
  splayColor,
  trySelfExecute,
  trySuperExecute,
  winByCardEffect,
} from "./helpers.ts";

export const AGE9_FIGURES: readonly FigureCardSpec[] = [
  // F086: 2nd action dogma -> super-execute; passive 2-person achievement.
  {
    id: "F086",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isSecondAction(ctx, owner),
        run: (ctx, owner, ev) => {
          trySuperExecute(ctx, owner, ev.card);
          return { cancel: true };
        },
      },
      passiveKarma(1, "two_person_achievement"),
    ],
  },

  // F087: Opp meld -> score or self-execute an opp top red card.
  {
    id: "F087",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor !== owner,
        run: (ctx, owner) => {
          const reds = allTopBoardCards(ctx, (e) => e.seat !== owner && e.color === "red");
          const hit = chooseTopBoardCard(ctx, owner, "F087.pick_red", reds);
          if (!hit || ctx.finished()) return;
          const mode = chooseOne(ctx, owner, "F087.pick_mode", ["score", "self_execute"] as const);
          if (mode === "score") {
            ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
          } else if (mode === "self_execute") {
            trySelfExecute(ctx, owner, hit.card);
          }
        },
      },
    ],
  },

  // F088: Meld -> meld all other cards of color from all hands, draw/achieve 9 per card.
  {
    id: "F088",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.card !== undefined,
        run: (ctx, owner, ev) => {
          const color = cardOf(ctx, ev.card!).color;
          let count = 0;
          for (const seat of activeSeats(ctx)) {
            const matching = ctx
              .pile(Z.hand(seat))
              .cards.filter((id) => id !== ev.card && cardOf(ctx, id).color === color);
            for (const id of matching) {
              if (ctx.finished()) return;
              if (ctx.op<boolean>("meld", { seat: owner, card: id, from: "hand", owner: seat })) count++;
            }
          }
          for (let i = 0; i < count; i++) {
            if (ctx.finished()) return;
            drawAndAchieve(ctx, owner, 9);
          }
        },
      },
    ],
  },

  // F089: Meld -> draw/score 9; if yellow, junk all score piles and available achievements.
  {
    id: "F089",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const drawn = drawAndScore(ctx, owner, 9);
          if (!drawn || ctx.finished() || cardOf(ctx, drawn).color !== "yellow") return;
          for (const seat of activeSeats(ctx)) {
            for (const id of [...scorePileOf(ctx, seat)]) {
              if (ctx.finished()) return;
              ctx.op("junk", { seat, card: id, from: "score" });
            }
          }
          for (const age of availableStandardAges(ctx)) {
            if (ctx.finished()) return;
            ctx.op("junkAchievement", { age });
          }
          for (const sp of [...ctx.store<string[]>("specialPool")]) {
            if (ctx.finished()) return;
            ctx.op("junkSpecial", { id: sp });
          }
        },
      },
    ],
  },

  // F090: Passive special achievement reduction; achieve -> splay a color up.
  {
    id: "F090",
    karmas: [
      passiveKarma(0, "special_achievement_delta"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const splayable = COLORS.filter((c) => canSplayPile(ctx, owner, c, "up"));
          const col = chooseOne(ctx, owner, "F090.splay_up", splayable);
          if (col) splayColor(ctx, owner, col, "up");
        },
      },
    ],
  },

  // F091: Dogma -> optionally achieve matching featured-icon hand card else draw 11.
  {
    id: "F091",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner,
        run: (ctx, owner, ev) => {
          let achieved = false;
          if (ev.featured !== null) {
            const matching = effectiveHand(ctx, owner).filter(
              (id) => cardOf(ctx, id).featuredIcon === ev.featured,
            );
            const picked = chooseOne(ctx, owner, "F091.achieve_hand", matching, true);
            if (picked) {
              achieved = ctx.op<boolean>("achieveCard", { seat: owner, card: picked, from: "hand", owner });
            }
          }
          if (!achieved && !ctx.finished()) {
            ctx.op("draw", { seat: owner, age: 11, purpose: "draw" });
          }
        },
      },
    ],
  },

  // F092: Opp no-share after dogma -> draw/reveal 10; if blue, win.
  {
    id: "F092",
    karmas: [
      {
        ordinal: 0,
        kind: "after_dogma_no_share",
        matches: (_ctx, owner, ev) => ev.activator !== owner,
        run: (ctx, owner) => {
          const drawn = drawAndReveal(ctx, owner, 10);
          if (drawn && !ctx.finished() && cardOf(ctx, drawn).color === "blue") {
            winByCardEffect(ctx, owner);
          }
        },
      },
    ],
  },

  // F093: Any figure draw -> junk 9 or 10 deck; passive junk-as-score.
  {
    id: "F093",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, _owner, ev) => ev.isFigureDraw === true,
        run: (ctx, owner) => {
          const picked = chooseOne(ctx, owner, "F093.junk_deck", ["9", "10"] as const);
          if (picked) ctx.op("junkDeck", { age: Number(picked) });
        },
      },
      passiveKarma(1, "junk_as_score"),
    ],
  },

  // F094: Rivalry decree + score -> win if both top yellow and green are highest tops.
  {
    id: "F094",
    karmas: [
      decreeKarma(0, "figures-rivalry", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const y = topCardOf(ctx, owner, "yellow");
          const g = topCardOf(ctx, owner, "green");
          const hi = highestTopOf(ctx, owner);
          if (y && g && hi > 0 && cardOf(ctx, y).value === hi && cardOf(ctx, g).value === hi) {
            winByCardEffect(ctx, owner);
          }
        },
      },
    ],
  },

  // F095: Any move/draw of value < 4 eliminates that player.
  {
    id: "F095",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["transfer", "return", "draw", "score", "meld", "tuck", "junk"],
        mode: "instead",
        matches: (ctx, _owner, ev) => {
          if (ev.op === "draw") return (ev.age ?? 4) < 4;
          if (!ev.card) return false;
          const isBoard =
            ev.from === "board_top" || ev.from === "board_bottom" || ev.from === "board_any";
          const val = isBoard ? cardOf(ctx, ev.card).value : cardOf(ctx, ev.card).age;
          return val < 4;
        },
        run: (ctx, _owner, ev) => {
          ctx.op("eliminate", { seat: ev.actor });
          return { cancel: true, result: ev.op === "draw" ? null : false };
        },
      },
    ],
  },
];
