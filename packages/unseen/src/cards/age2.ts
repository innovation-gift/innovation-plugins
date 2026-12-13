import {
  chooseColor,
  drawMany,
  maybeSplay,
  returnAllInChosenOrder,
  Z,
  type CardCtx,
  type CardEffect,
} from "@innovation/card-sdk";
import { UZ } from "../model.js";
import {
  chooseSafeIndex,
  safeCards,
  safeguard,
  safeguardAchievement,
} from "./helpers.js";

export const age2: Record<string, CardEffect[]> = {
  // U016 (red): demand move one secret to achievement pool; if none transferred, score up to 3 distinct-value hand cards.
  U016: [
    (c: CardCtx) => {
      const idx = chooseSafeIndex(c, c.me, "choose_secret_to_pool");
      if (idx === null) return;
      const secret = safeCards(c, c.me)[idx];
      if (secret === undefined) return;
      if (
        c.transfer({
          from: c.me,
          to: c.me,
          card: secret,
          source: UZ.safe(c.me),
          dest: Z.pool(c.age(secret)),
        })
      ) {
        c.markDemandTransferred();
      }
    },
    (c: CardCtx) => {
      if (c.demandTransferred()) return;
      const usedValues = new Set<number>();
      for (let i = 0; i < 3; i++) {
        const eligible = c.hand(c.me).filter((id) => !usedValues.has(c.value(id)));
        if (eligible.length === 0) break;
        const [picked] = c.chooseCards({ prompt: `score_distinct_${i}`, cards: eligible, min: 0, max: 1 });
        if (picked === undefined) break;
        const val = c.value(picked);
        if (c.score(c.me, picked, "hand")) usedValues.add(val);
      }
    },
  ],

  // U017 (red): draw+reveal 2; optional safeguard same-color hand card -> score drawn, else return rest of hand.
  U017: [
    (c: CardCtx) => {
      const drawn = c.drawAndReveal(c.me, 2);
      if (drawn === null) return;
      const color = c.colorOf(drawn);
      const others = c.hand(c.me).filter((id) => id !== drawn && c.colorOf(id) === color);
      let safeguarded = false;
      if (others.length > 0) {
        const [picked] = c.chooseCards({ prompt: "safeguard_same_color", cards: others, min: 0, max: 1 });
        if (picked !== undefined) safeguarded = safeguard(c, c.me, picked, "hand");
      }
      if (safeguarded) {
        c.score(c.me, drawn, "hand");
      } else {
        const rest = c.hand(c.me).filter((id) => id !== drawn);
        returnAllInChosenOrder(c, c.me, rest, "hand", { prompt: "return_other_hand" });
      }
    },
  ],

  // U018 (yellow): demand return top non-leaf card + matching score cards; if exactly 1 returned, return U018 & draw 3.
  U018: [
    (c: CardCtx) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "leaf"));
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1
          ? eligible
          : c.chooseCards({ prompt: "return_non_leaf_top", cards: eligible, min: 1, max: 1 });
      if (picked === undefined) return;
      const val = c.value(picked);
      let returnedCount = 0;
      if (c.returnCard(c.me, picked, "board_top")) {
        returnedCount++;
        c.markDemandReturned();
      }
      const scoreMatches = c.scorePile(c.me).filter((id) => c.value(id) === val);
      const returnedScore = returnAllInChosenOrder(c, c.me, scoreMatches, "score", {
        prompt: "return_matching_score",
      });
      if (returnedScore.length > 0) {
        returnedCount += returnedScore.length;
        c.markDemandReturned();
      }
      c.setScopeData("U018_returned", (c.scopeData<number>("U018_returned") ?? 0) + returnedCount);
    },
    (c: CardCtx) => {
      if ((c.scopeData<number>("U018_returned") ?? 0) !== 1) return;
      for (const seat of c.activePlayers()) {
        if (c.topCard(seat, "yellow") === "U018") {
          c.returnCard(seat, "U018", "board_top");
          break;
        }
      }
      c.draw(c.me, 3);
    },
  ],

  // U019 (yellow): optional splay red/yellow left; safeguard achievement = splayed color count & transfer hand card of that value.
  U019: [
    (c: CardCtx) => {
      maybeSplay(c, ["red", "yellow"], "left", { prompt: "splay_ry_left" });
    },
    (c: CardCtx) => {
      const splayedCount = c.colors().filter((col) => c.pile(c.me, col).splay !== "none").length;
      if (splayedCount <= 0) return;
      safeguardAchievement(c, c.me, splayedCount);
      const matching = c.hand(c.me).filter((id) => c.value(id) === splayedCount);
      if (matching.length === 0) return;
      const [card] =
        matching.length === 1
          ? matching
          : c.chooseCards({ prompt: "transfer_to_board", cards: matching, min: 1, max: 1 });
      if (card === undefined) return;
      const seats = c.activePlayers();
      const [target] =
        seats.length === 1
          ? seats
          : c.chooseOptions({
              prompt: "choose_target_board",
              options: seats.map((s) => ({ id: s })),
              min: 1,
              max: 1,
            });
      if (target !== undefined) {
        c.transfer({ from: c.me, to: target, card, source: "hand", dest: "board_top" });
      }
    },
  ],

  // U020 (green): return hand; if >= 2 returned draw (highest + 1); draw 2 & optional splay blue left.
  U020: [
    (c: CardCtx) => {
      const returned = returnAllInChosenOrder(c, c.me, c.hand(c.me), "hand", { prompt: "return_hand" });
      if (returned.length >= 2) {
        const highest = Math.max(...returned.map((id) => c.value(id)));
        c.draw(c.me, highest + 1);
      }
    },
    (c: CardCtx) => {
      c.draw(c.me, 2);
      maybeSplay(c, ["blue"], "left", { prompt: "splay_blue_left" });
    },
  ],

  // U021 (green): repeatedly score a top board card whose value is absent from score pile; optional splay green/purple left.
  U021: [
    (c: CardCtx) => {
      for (let round = 0; round < 16; round++) {
        const scoreVals = new Set(c.scorePile(c.me).map((id) => c.value(id)));
        const eligible = c
          .topCards(c.me)
          .map((t) => t.card)
          .filter((id) => !scoreVals.has(c.value(id)));
        if (eligible.length === 0) break;
        const [picked] =
          eligible.length === 1
            ? eligible
            : c.chooseCards({ prompt: "score_unique_top", cards: eligible, min: 1, max: 1 });
        if (picked === undefined || !c.score(c.me, picked, "board_top")) break;
      }
    },
    (c: CardCtx) => {
      maybeSplay(c, ["green", "purple"], "left", { prompt: "splay_gp_left" });
    },
  ],

  // U022 (blue): optional splay left largest pile; draw+meld = visible purple count, tuck if no crown.
  U022: [
    (c: CardCtx) => {
      const sizes = c.colors().map((col) => ({ col, len: c.pile(c.me, col).cards.length }));
      const maxLen = Math.max(...sizes.map((s) => s.len));
      if (maxLen < 2) return;
      const largest = sizes.filter((s) => s.len === maxLen).map((s) => s.col);
      maybeSplay(c, largest, "left", { prompt: "splay_largest_left" });
    },
    (c: CardCtx) => {
      const visPurple = c.visibleCardCount(c.me, "purple");
      const melded = c.drawAndMeld(c.me, Math.max(1, visPurple));
      if (melded !== null && !c.hasIcon(melded, "crown")) {
        c.tuck(c.me, melded, "board_top");
      }
    },
  ],

  // U023 (blue): draw+reveal 3 (leaf->score, crown->return+draw two 3s, else tuck); claim Zen if 0 castles.
  U023: [
    (c: CardCtx) => {
      const drawn = c.drawAndReveal(c.me, 3);
      if (drawn === null) return;
      if (c.hasIcon(drawn, "leaf")) {
        c.score(c.me, drawn, "hand");
      } else if (c.hasIcon(drawn, "crown")) {
        c.returnCard(c.me, drawn, "hand");
        drawMany(c, c.me, 3, 2);
      } else {
        c.tuck(c.me, drawn, "hand");
      }
    },
    (c: CardCtx) => {
      if (c.iconCount(c.me, "castle") === 0) c.claimSpecial(c.me, "unseen-zen");
    },
  ],

  // U024 (purple): demand meld card of activator-chosen color & transfer card beneath to activator; meld hand card.
  U024: [
    (c: CardCtx) => {
      const color = chooseColor(c, c.colors(), { seat: c.activator, prompt: "choose_meld_color" });
      if (color === null) return;
      const matching = c.hand(c.me).filter((id) => c.colorOf(id) === color);
      if (matching.length === 0) {
        if (c.hand(c.me).length > 0) c.revealZone(c.me, "hand");
        return;
      }
      const [picked] =
        matching.length === 1
          ? matching
          : c.chooseCards({ prompt: `meld_${color}`, cards: matching, min: 1, max: 1 });
      if (picked === undefined) return;
      if (!c.meld(c.me, picked, "hand")) return;
      const pile = c.pile(c.me, color).cards;
      if (pile.length >= 2) {
        const beneath = pile[pile.length - 2]!;
        if (c.transfer({ from: c.me, to: c.activator, card: beneath, source: "board_any", dest: "board_top" })) {
          c.markDemandTransferred();
        }
      }
    },
    (c: CardCtx) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1
          ? hand
          : c.chooseCards({ prompt: "meld_hand", cards: hand, min: 1, max: 1 });
      if (picked !== undefined) c.meld(c.me, picked, "hand");
    },
  ],

  // U025 (purple): optional splay left a bulb color -> safeguard achievement = pile size; else draw+tuck 3.
  U025: [
    (c: CardCtx) => {
      const bulbColors = c.colors().filter((col) => c.countVisibleSlotIcon(c.me, col, "bulb") > 0);
      const splayed = maybeSplay(c, bulbColors, "left", { prompt: "splay_bulb_left" });
      if (splayed !== null) {
        safeguardAchievement(c, c.me, c.pile(c.me, splayed).cards.length);
      } else {
        c.drawAndTuck(c.me, 3);
      }
    },
  ],
};
