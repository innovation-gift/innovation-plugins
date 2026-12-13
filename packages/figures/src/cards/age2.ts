import { cardOf, COLORS, Z } from "@innovation/card-sdk";
import type { FigureCardSpec } from "../karma.ts";
import { currentDogmaContext, opponentsInTurnOrder, topCardOf, topFiguresOf } from "../model.ts";
import {
  cardHasIcon,
  chooseCards,
  chooseOne,
  decreeKarma,
  drawAndReveal,
  drawAndScore,
  drawAndTuck,
  effectiveHand,
  isFirstAction,
  passiveKarma,
  splayColor,
  trySuperExecute,
} from "./helpers.ts";

export const AGE2_FIGURES: readonly FigureCardSpec[] = [
  // F016: War decree + share draw melds hand cards with dogma featured icon.
  {
    id: "F016",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.purpose === "share",
        run: (ctx, owner) => {
          const featured = currentDogmaContext(ctx)?.featured ?? null;
          if (!featured) return;
          const matching = effectiveHand(ctx, owner).filter((id) => cardHasIcon(ctx, id, featured));
          if (matching.length === 0) return;
          const chosen = chooseCards(ctx, owner, "F016.meld_featured", matching, 0, matching.length, true);
          for (const id of chosen) {
            if (ctx.finished()) return;
            ctx.op("meld", { seat: owner, card: id, from: "hand", owner });
          }
        },
      },
    ],
  },

  // F017: On meld score opp top figures; dogma draws/scores 2 else scores self.
  {
    id: "F017",
    karmas: [
      {
        ordinal: 0,
        kind: "when_meld",
        run: (ctx, owner) => {
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            for (const fig of topFiguresOf(ctx, opp)) {
              if (ctx.finished()) return;
              ctx.op("score", { seat: owner, card: fig, from: "board_top", owner: opp });
            }
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && !ev.foreseen,
        run: (ctx, owner) => {
          const drawn = drawAndScore(ctx, owner, 2);
          if (ctx.finished()) return;
          if (!drawn || cardOf(ctx, drawn).age !== 2) {
            if (topCardOf(ctx, owner, "red") === "F017") {
              ctx.op("score", { seat: owner, card: "F017", from: "board_top", owner });
            }
          }
        },
      },
    ],
  },

  // F018: Expansion decree + before decree junk opponents' hands.
  {
    id: "F018",
    karmas: [
      decreeKarma(0, "figures-expansion", 2),
      {
        ordinal: 1,
        kind: "before_decree",
        matches: (_ctx, owner, ev) => ev.seat === owner,
        run: (ctx, owner) => {
          for (const opp of opponentsInTurnOrder(ctx, owner)) {
            for (const id of [...ctx.pile(Z.hand(opp)).cards]) {
              if (ctx.finished()) return;
              ctx.op("junk", { seat: opp, card: id, from: "hand" });
            }
          }
        },
      },
    ],
  },

  // F019: Any score -> splay all own colors left; unsplayed tops achievable.
  {
    id: "F019",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: () => true,
        run: (ctx, owner) => {
          for (const color of COLORS) {
            if (ctx.finished()) return;
            splayColor(ctx, owner, color, "left");
          }
        },
      },
      passiveKarma(1, "unsplayed_tops_achievable"),
    ],
  },

  // F020: Trade decree + cross-board blue dogma.
  {
    id: "F020",
    karmas: [decreeKarma(0, "figures-trade", 2), passiveKarma(1, "cross_board_blue_dogma")],
  },

  // F021: Castle dogma -> draw/reveal same value; meld if castle/bulb else super-execute.
  {
    id: "F021",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (ctx, _owner, ev) => cardHasIcon(ctx, ev.card, "castle"),
        run: (ctx, owner, ev) => {
          const val = cardOf(ctx, ev.card).value;
          const drawn = drawAndReveal(ctx, owner, val);
          if (ctx.finished()) return { cancel: true };
          if (drawn && (cardHasIcon(ctx, drawn, "castle") || cardHasIcon(ctx, drawn, "bulb"))) {
            ctx.op("meld", { seat: owner, card: drawn, from: "hand", owner });
          } else {
            trySuperExecute(ctx, ev.seat, ev.card);
          }
          return { cancel: true };
        },
      },
    ],
  },

  // F022: Advancement decree + +1 printed values in executed effects.
  {
    id: "F022",
    karmas: [
      decreeKarma(0, "figures-advancement", 2),
      {
        ordinal: 1,
        kind: "before_execute",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: () => ({ valueDelta: 1 }),
      },
    ],
  },

  // F023: Any achieve -> draw/tuck 3 and score cards above it.
  {
    id: "F023",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["achieve"],
        mode: "first",
        matches: () => true,
        run: (ctx, owner) => {
          const drawn = drawAndTuck(ctx, owner, 3);
          if (!drawn || ctx.finished()) return;
          const color = cardOf(ctx, drawn).color;
          for (;;) {
            if (ctx.finished()) return;
            const pile = ctx.pile(Z.board(owner, color)).cards;
            const top = pile[pile.length - 1];
            if (top === undefined || top === drawn) break;
            if (!ctx.op<boolean>("score", { seat: owner, card: top, from: "board_top", owner })) break;
          }
        },
      },
    ],
  },

  // F024: Castle-featured dogma -> score card and junk 2 or 3 deck.
  {
    id: "F024",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "instead",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.featured === "castle",
        run: (ctx, owner, ev) => {
          ctx.op("score", { seat: owner, card: ev.card, from: "board_top", owner: ev.boardOwner });
          if (ctx.finished()) return { cancel: true };
          const picked = chooseOne(ctx, owner, "F024.junk_deck", ["2", "3"] as const);
          if (picked) ctx.op("junkDeck", { age: Number(picked) });
          return { cancel: true };
        },
      },
    ],
  },

  // F025: Rivalry decree + 1st action dogma splays left else junks age-2 achievement.
  {
    id: "F025",
    karmas: [
      decreeKarma(0, "figures-rivalry", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => ev.seat === owner && !ev.foreseen && isFirstAction(ctx, owner),
        run: (ctx, owner, ev) => {
          if (!splayColor(ctx, owner, ev.color, "left")) {
            ctx.op("junkAchievement", { age: 2 });
          }
        },
      },
    ],
  },
];
