import { cardOf, Z } from "@innovation/card-sdk";
import type { CardId } from "@innovation/engine";
import type { FigureCardSpec } from "../karma.ts";
import { boardPile, isFigureCard, opponentsInTurnOrder, topCardOf, topCardsOf } from "../model.ts";
import {
  allTopBoardCards,
  availableStandardAges,
  cardHasIcon,
  chooseOne,
  chooseTopBoardCard,
  decreeKarma,
  drawAndReveal,
  drawAndTuck,
  effectiveHand,
  isSecondAction,
  passiveKarma,
  splayColor,
  winByCardEffect,
} from "./helpers.ts";

export const AGE4_FIGURES: readonly FigureCardSpec[] = [
  // F036: 2nd action dogma -> score figure from opponent hand; castle tops achievable.
  {
    id: "F036",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isSecondAction(ctx, owner),
        run: (ctx, owner) => {
          const figs: Array<{ id: string; opp: string; card: CardId }> = [];
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            const hand = ctx.pile(Z.hand(opp)).cards;
            for (let i = 0; i < hand.length; i++) {
              const card = hand[i]!;
              if (isFigureCard(ctx, card)) {
                figs.push({ id: `${opp}:${i}:age_${cardOf(ctx, card).age}`, opp, card });
              }
            }
          }
          const picked = chooseOne(ctx, owner, "F036.score_opp_figure", figs.map((f) => f.id));
          const hit = figs.find((f) => f.id === picked);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "hand", owner: hit.opp });
        },
      },
      passiveKarma(1, "castle_tops_achievable"),
    ],
  },

  // F037: Transfer or exchange -> instead tuck those cards, draw/tuck 4, score top castle card.
  {
    id: "F037",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["transfer", "exchange"],
        mode: "instead",
        matches: () => true,
        run: (ctx, owner, ev) => {
          if (ev.op === "transfer" && ev.card && ev.transferFrom && ev.transferTo) {
            ctx.op("tuck", {
              seat: ev.transferTo,
              card: ev.card,
              from: ev.from ?? "hand",
              owner: ev.transferFrom,
            });
          } else if (ev.op === "exchange" && ev.exchangeArgs) {
            const ex = ev.exchangeArgs;
            for (const c of ex.cardsA) {
              if (ctx.finished()) return { cancel: true, result: true };
              ctx.op("tuck", { seat: ex.b, card: c, from: ex.zoneA, owner: ex.a });
            }
            for (const c of ex.cardsB) {
              if (ctx.finished()) return { cancel: true, result: true };
              ctx.op("tuck", { seat: ex.a, card: c, from: ex.zoneB, owner: ex.b });
            }
          }
          if (ctx.finished()) return { cancel: true, result: true };
          drawAndTuck(ctx, owner, 4);
          if (ctx.finished()) return { cancel: true, result: true };
          const castles = allTopBoardCards(ctx, (e) => cardHasIcon(ctx, e.card, "castle"));
          const hit = chooseTopBoardCard(ctx, owner, "F037.score_castle", castles);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
          return { cancel: true, result: true };
        },
      },
    ],
  },

  // F038: Meld -> first meld another hand card; if purple, draw three 4s & score top figure.
  {
    id: "F038",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner, ev) => {
          const others = effectiveHand(ctx, owner).filter((id) => id !== ev.card);
          const picked = chooseOne(ctx, owner, "F038.meld_other", others);
          if (!picked) return;
          if (!ctx.op<boolean>("meld", { seat: owner, card: picked, from: "hand", owner })) return;
          if (ctx.finished() || cardOf(ctx, picked).color !== "purple") return;
          for (let i = 0; i < 3; i++) {
            if (ctx.finished()) return;
            ctx.op("draw", { seat: owner, age: 4, purpose: "draw" });
          }
          if (ctx.finished()) return;
          const figs = allTopBoardCards(ctx, (e) => isFigureCard(ctx, e.card));
          const hit = chooseTopBoardCard(ctx, owner, "F038.score_figure", figs);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
        },
      },
    ],
  },

  // F039: Passive hand cards count as score pile.
  {
    id: "F039",
    karmas: [passiveKarma(0, "hand_as_score")],
  },

  // F040: Draw -> junk 4 or 5 deck; meld -> junk achievement 3/4/5.
  {
    id: "F040",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const picked = chooseOne(ctx, owner, "F040.junk_deck", ["4", "5"] as const);
          if (picked) ctx.op("junkDeck", { age: Number(picked) });
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const avail = availableStandardAges(ctx).filter((a) => a >= 3 && a <= 5).map(String);
          const picked = chooseOne(ctx, owner, "F040.junk_ach", avail);
          if (picked) ctx.op("junkAchievement", { age: Number(picked) });
        },
      },
    ],
  },

  // F041: Trade decree + dogma 1 -> claim World else win if B024 top.
  {
    id: "F041",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, owner, ev) => ev.seat === owner && cardOf(ctx, ev.card).value === 1,
        run: (ctx, owner) => {
          const claimed = ctx.op<boolean>("claimSpecial", { seat: owner, id: "world" });
          if (!claimed && !ctx.finished() && topCardOf(ctx, owner, "purple") === "B024") {
            winByCardEffect(ctx, owner);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F042: Advancement decree + draw action -> draw/reveal 5, splay right, meld if bulb.
  {
    id: "F042",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw_action"],
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const drawn = drawAndReveal(ctx, owner, 5);
          if (!drawn || ctx.finished()) return { cancel: true, result: drawn };
          splayColor(ctx, owner, cardOf(ctx, drawn).color, "right");
          if (!ctx.finished() && cardHasIcon(ctx, drawn, "bulb")) {
            ctx.op("meld", { seat: owner, card: drawn, from: "hand", owner });
          }
          return { cancel: true, result: drawn };
        },
      },
    ],
  },

  // F043: Dogma action -> increase values by distinct top card values > 3.
  {
    id: "F043",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && !ev.foreseen,
        run: (ctx, owner) => {
          const vals = new Set<number>();
          for (const { card } of topCardsOf(ctx, owner)) {
            const v = cardOf(ctx, card).value;
            if (v > 3) vals.add(v);
          }
          return { valueDelta: vals.size };
        },
      },
    ],
  },

  // F044: Unique splay-right achievement; splay unsplays opp's same color.
  {
    id: "F044",
    karmas: [
      passiveKarma(0, "unique_splay_right_ach"),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["splay"],
        mode: "first",
        matches: (_ctx, owner, ev) =>
          ev.actor === owner && ev.owner === owner && ev.splayDirection !== "none" && ev.splayColor !== undefined,
        run: (ctx, owner, ev) => {
          const color = ev.splayColor!;
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            if (ctx.finished()) return;
            if (boardPile(ctx, opp, color).splay !== "none") {
              ctx.op("splay", { seat: opp, color, direction: "none", actor: owner });
            }
          }
        },
      },
    ],
  },

  // F045: 1-figure Rivalry decree; 3-figure any decree.
  {
    id: "F045",
    karmas: [decreeKarma(0, "figures-rivalry", 1), decreeKarma(1, "any", 3)],
  },
];
