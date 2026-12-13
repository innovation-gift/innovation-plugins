import { cardOf, countVisibleSlotIcon, Z } from "@innovation/card-sdk";
import type { FigureCardSpec } from "../karma.js";
import {
  activeSeats,
  ALL_FIGURE_IDS,
  baseCfg,
  currentDogmaContext,
  FZ,
  isFigureCard,
  opponentsInTurnOrder,
  topCardOf,
} from "../model.js";
import {
  allTopBoardCards,
  cardHasIcon,
  chooseOne,
  chooseTopBoardCard,
  chooseValue,
  claimAvailableAchievement,
  confirmChoice,
  decreeKarma,
  drawAndTuck,
  effectiveHand,
  passiveKarma,
  splayColor,
  trySelfExecute,
  winByCardEffect,
} from "./helpers.js";

export const AGE10_FIGURES: readonly FigureCardSpec[] = [
  // F096: Opp win -> score all other top figures, steal win if sole score leader; draw -> score hand figure.
  {
    id: "F096",
    karmas: [
      {
        ordinal: 0,
        kind: "victory_check",
        run: (ctx, owner, verdict) => {
          if (verdict.cancel) return verdict;
          const oppWouldWin = verdict.winners.some((w) => w !== owner);
          if (!oppWouldWin) return verdict;
          const otherFigs = allTopBoardCards(ctx, (e) => e.card !== "F096" && isFigureCard(ctx, e.card));
          for (const entry of otherFigs) {
            ctx.op("score", { seat: owner, card: entry.card, from: "board_top", owner: entry.seat });
          }
          const myScore = ctx.query<number>("base.scoreTotal", { seat: owner });
          const opps = opponentsInTurnOrder(ctx, owner);
          const soleLeader =
            opps.length > 0 &&
            opps.every((opp) => myScore > ctx.query<number>("base.scoreTotal", { seat: opp }));
          if (soleLeader) {
            return { ...verdict, winners: [owner], reason: "card_effect" };
          }
          return verdict;
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner,
        run: (ctx, owner) => {
          const figs = effectiveHand(ctx, owner).filter((id) => isFigureCard(ctx, id));
          const picked = chooseOne(ctx, owner, "F096.score_figure", figs);
          if (picked) ctx.op("score", { seat: owner, card: picked, from: "hand", owner });
        },
      },
    ],
  },

  // F097: War decree; dogma scores crown/factory top.
  {
    id: "F097",
    karmas: [
      decreeKarma(0, "figures-war", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && !ev.foreseen,
        run: (ctx, owner) => {
          const targets = allTopBoardCards(
            ctx,
            (e) => cardHasIcon(ctx, e.card, "crown") || cardHasIcon(ctx, e.card, "factory"),
          );
          const hit = chooseTopBoardCard(ctx, owner, "F097.score_crown_factory", targets);
          if (hit) ctx.op("score", { seat: owner, card: hit.card, from: "board_top", owner: hit.seat });
        },
      },
    ],
  },

  // F098: Draw with no figures in hand -> name any figure ID, search chosen figures deck, shuffle.
  {
    id: "F098",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner && !effectiveHand(ctx, owner).some((id) => isFigureCard(ctx, id)),
        run: (ctx, owner) => {
          const named = chooseOne(ctx, owner, "F098.name_figure", ALL_FIGURE_IDS);
          if (!named) return;
          const age = chooseValue(ctx, owner, "F098.pick_deck_age", 1, baseCfg(ctx).ages.max);
          if (age === undefined) return;
          const deckRef = FZ.deck(age);
          if (ctx.pile(deckRef).cards.includes(named)) {
            ctx.op("transfer", { from: owner, to: owner, card: named, source: deckRef, dest: "hand" });
          }
          if (!ctx.finished()) ctx.op("figuresShuffleDeck", { age });
        },
      },
    ],
  },

  // F099: Clock-featured dogma -> win if exactly 1, 3, or 6 clocks.
  {
    id: "F099",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.featured === "clock",
        run: (ctx, owner) => {
          const clocks = ctx.query<number>("base.iconCount", { seat: owner, icon: "clock" });
          if (clocks === 1 || clocks === 3 || clocks === 6) {
            winByCardEffect(ctx, owner);
          }
        },
      },
    ],
  },

  // F100: Trade decree + dogma -> optionally return bottom green for sole majority.
  {
    id: "F100",
    karmas: [
      decreeKarma(0, "figures-trade", 2),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (ctx, owner, ev) => !ev.foreseen && ctx.pile(Z.board(owner, "green")).cards.length > 0,
        run: (ctx, owner) => {
          const bottom = ctx.pile(Z.board(owner, "green")).cards[0];
          if (!bottom) return;
          if (!confirmChoice(ctx, owner, "F100.return_bottom_green")) return;
          if (ctx.op<boolean>("return", { seat: owner, card: bottom, from: "board_bottom" })) {
            return { soleMajoritySeat: owner };
          }
          return;
        },
      },
    ],
  },

  // F101: All cross-board dogma; cross-board dogma splays color up on own board.
  {
    id: "F101",
    karmas: [
      passiveKarma(0, "cross_board_all_dogma"),
      {
        ordinal: 1,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner && ev.boardOwner !== owner,
        run: (ctx, owner, ev) => {
          splayColor(ctx, owner, ev.color, "up");
        },
      },
    ],
  },

  // F102: Opp no-share OR own share draw -> self-execute dogma card.
  {
    id: "F102",
    karmas: [
      {
        ordinal: 0,
        kind: "after_dogma_no_share",
        matches: (_ctx, owner, ev) => ev.activator !== owner,
        run: (ctx, owner, ev) => {
          trySelfExecute(ctx, owner, ev.card);
        },
      },
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (ctx, owner, ev) =>
          ev.actor === owner &&
          ev.purpose === "share" &&
          currentDogmaContext(ctx) !== null,
        run: (ctx, owner) => {
          const card = currentDogmaContext(ctx)?.card ?? null;
          if (card) trySelfExecute(ctx, owner, card);
        },
      },
    ],
  },

  // F103: Dogma -> score bottom of color per hex in color; draw -> draw/tuck same age.
  {
    id: "F103",
    karmas: [
      {
        ordinal: 0,
        kind: "would_dogma",
        mode: "first",
        matches: (_ctx, owner, ev) => ev.seat === owner,
        run: (ctx, owner, ev) => {
          const hexes = countVisibleSlotIcon(ctx, owner, ev.color, "hex");
          for (let i = 0; i < hexes; i++) {
            if (ctx.finished()) return;
            const bottom = ctx.pile(Z.board(owner, ev.color)).cards[0];
            if (!bottom) break;
            if (!ctx.op<boolean>("score", { seat: owner, card: bottom, from: "board_bottom", owner })) break;
          }
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["draw"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.age !== undefined,
        run: (ctx, owner, ev) => {
          drawAndTuck(ctx, owner, ev.age!);
        },
      },
    ],
  },

  // F104: Meld figure -> instead tuck it and claim free achievement.
  {
    id: "F104",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (ctx, owner, ev) => ev.actor === owner && ev.card !== undefined && isFigureCard(ctx, ev.card),
        run: (ctx, owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const ok = ctx.op<boolean>("tuck", {
            seat: owner,
            card: ev.card,
            from: ev.from ?? "hand",
            owner: ev.owner ?? owner,
          });
          if (!ctx.finished()) {
            claimAvailableAchievement(ctx, owner, "F104.claim_any", { includeSpecials: true });
          }
          return { cancel: true, result: ok };
        },
      },
    ],
  },

  // F105: Score -> win if own top of color has castle; any meld -> return top 3 of color from all boards & tuck.
  {
    id: "F105",
    karmas: [
      {
        ordinal: 0,
        kind: "would_op",
        ops: ["score"],
        mode: "first",
        matches: (_ctx, owner, ev) => ev.actor === owner && ev.card !== undefined,
        run: (ctx, owner, ev) => {
          const top = topCardOf(ctx, owner, cardOf(ctx, ev.card!).color);
          if (top && cardHasIcon(ctx, top, "castle")) winByCardEffect(ctx, owner);
        },
      },
      {
        ordinal: 1,
        kind: "would_op",
        ops: ["meld"],
        mode: "instead",
        matches: (_ctx, _owner, ev) => ev.card !== undefined,
        run: (ctx, _owner, ev) => {
          if (!ev.card) return { cancel: true, result: false };
          const color = cardOf(ctx, ev.card).color;
          for (const seat of activeSeats(ctx)) {
            for (let i = 0; i < 3; i++) {
              if (ctx.finished()) return { cancel: true, result: false };
              const top = topCardOf(ctx, seat, color);
              if (!top) break;
              ctx.op("return", { seat, card: top, from: "board_top" });
            }
          }
          if (ctx.finished()) return { cancel: true, result: false };
          const ok = ctx.op<boolean>("tuck", {
            seat: ev.actor,
            card: ev.card,
            from: ev.from ?? "hand",
            owner: ev.owner ?? ev.actor,
          });
          return { cancel: true, result: ok };
        },
      },
    ],
  },
];
