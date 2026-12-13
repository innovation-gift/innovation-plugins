import {
  uniqueLeader,
  type CardEffect,
} from "@innovation/card-sdk";
import {
  boardValue,
  claimAvailableAchievement,
  findCardOnBoardsOrDisplay,
  junkAvailableAchievement,
  pickCard,
  pickSeat,
  pickSet,
  scorePileValue,
} from "./helpers.ts";

export const age2: Record<string, CardEffect[]> = {
  // A016
  A016: [
    (c) => {
      const players = c.activePlayers();
      const leastCastle = uniqueLeader(
        players.map((id) => ({ id, value: c.iconCount(id, "castle") })),
        "min",
      );
      const leastCrown = uniqueLeader(
        players.map((id) => ({ id, value: c.iconCount(id, "crown") })),
        "min",
      );
      if (leastCastle === c.me || leastCrown === c.me) c.draw(c.me, 3);
    },
    (c) => {
      const leastBulb = uniqueLeader(
        c.activePlayers().map((id) => ({ id, value: c.iconCount(id, "bulb") })),
        "min",
      );
      if (leastBulb === c.me) c.draw(c.me, 4);
    },
  ],

  // A017
  A017: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .filter((t) => t.color !== "red" && c.hasIcon(t.card, "castle"))
        .map((t) => t.card);
      const picked = pickCard(c, eligible, { prompt: "transfer_castle" });
      if (picked !== null && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
    (c) => {
      c.drawAndScore(c.me, 3);
    },
  ],

  // A018
  A018: [
    (c) => {
      const picked = pickCard(c, c.hand(c.me), { prompt: "return_hand" });
      if (picked === null) return;
      const val = scorePileValue(c, picked);
      if (!c.returnCard(c.me, picked, "hand")) return;
      claimAvailableAchievement(c, { ages: [val], prompt: "claim_matching" });
    },
  ],

  // A019
  A019: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => !c.hasIcon(id, "castle"));
      const picked = pickCard(c, eligible, { prompt: "return_no_castle" });
      if (picked !== null && c.returnCard(c.me, picked, "board_top")) {
        c.markDemandReturned();
      }
    },
    (c) => {
      const eligible = c.hand(c.me).filter((id) => !c.hasIcon(id, "castle"));
      const picked = pickCard(c, eligible, { prompt: "score_no_castle" });
      if (picked !== null && c.score(c.me, picked, "hand")) {
        c.junkDeck(scorePileValue(c, picked));
        return;
      }
      const loc = findCardOnBoardsOrDisplay(c, "A019");
      if (loc !== null) {
        c.tuck(c.me, "A019", loc.from, loc.owner);
      }
    },
  ],

  // A020
  A020: [
    (c) => {
      const eligible = c
        .topCards(c.me)
        .map((t) => t.card)
        .filter((id) => c.setOf(id) === "artifacts");
      const picked = pickCard(c, eligible, { prompt: "transfer_artifact" });
      if (picked !== null && c.transfer({ from: c.me, to: c.activator, card: picked, source: "board_top", dest: "board_top" })) {
        c.markDemandTransferred();
      }
    },
    (c) => {
      if (c.topCard(c.me, c.colorOf("A020")) === "A020") c.win(c.me);
    },
  ],

  // A021
  A021: [
    (c) => {
      const melded = pickCard(c, c.hand(c.me), { prompt: "meld_hand" });
      const didMeld = melded !== null && c.meld(c.me, melded, "hand");
      const scored = pickCard(c, c.hand(c.me), { prompt: "score_hand" });
      const didScore = scored !== null && c.score(c.me, scored, "hand");
      if (didMeld && didScore) {
        const v1 = boardValue(c, melded!);
        const v2 = scorePileValue(c, scored!);
        if (v1 !== v2) {
          c.junkDeck(v1);
          c.junkDeck(v2);
        }
      }
    },
  ],

  // A022
  A022: [
    (c) => {
      const drawn = c.drawAndMeld(c.me, 3);
      if (drawn === null) return;
      const pile = c.pile(c.me, c.colorOf(drawn)).cards;
      const bottom = pile[0];
      if (bottom === undefined) return;
      if (pile.length > 1) {
        c.meld(c.me, bottom, "board_bottom");
      }
      c.selfExecute(c.me, bottom);
    },
  ],

  // A023
  A023: [
    (c) => {
      const chosenSet = pickSet(c, "choose_set");
      const d1 = c.draw(c.me, 2, { set: chosenSet });
      const d2 = c.draw(c.me, 2, { set: chosenSet });
      const drawn = [d1, d2].filter((id): id is string => id !== null);
      if (drawn.length === 0) return;
      const toMeld = pickCard(c, drawn, { prompt: "meld_one" });
      if (toMeld !== null) c.meld(c.me, toMeld, "hand");
      const other = drawn.find((id) => id !== toMeld);
      if (other !== undefined && c.hand(c.me).includes(other)) {
        const opp = pickSeat(c, c.opponents(c.me), { prompt: "transfer_target" });
        if (opp !== null) {
          c.transfer({ from: c.me, to: opp, card: other, source: "hand", dest: "board_top" });
        }
      }
    },
  ],

  // A024
  A024: [
    (c) => {
      const h = c.highestTop(c.me);
      c.draw(c.me, Math.max(1, h), { set: "artifacts" });
      if (h > 0) c.junkDeck(h, "artifacts");
    },
    (c) => {
      const target = pickSeat(c, c.activePlayers(), { prompt: "choose_player" });
      if (target === null) return;
      const h = c.highestTop(target);
      if (h > 0) junkAvailableAchievement(c, [h], false, "junk_ach");
    },
  ],

  // A025
  A025: [
    (c) => {
      const opts: Array<{ id: string; seat: string; color: string }> = [];
      const players = c.activePlayers();
      for (let i = 0; i < players.length; i++) {
        const seat = players[i]!;
        for (const color of c.colors()) {
          if (c.canSplay(seat, color, "left")) {
            opts.push({ id: `${i}:${color}`, seat, color });
          }
        }
      }
      if (opts.length === 0) return;
      const picked =
        opts.length === 1
          ? opts[0]!.id
          : c.chooseOptions({
              prompt: "splay_left_any",
              options: opts.map((o) => ({ id: o.id })),
              min: 1,
              max: 1,
            })[0];
      const match = opts.find((o) => o.id === picked);
      if (match) c.splay(match.seat, match.color, "left");
    },
    (c) => {
      const candidates: string[] = [];
      for (const seat of c.activePlayers()) {
        const top = c.topCard(seat, "purple");
        if (top !== null && top !== "A025" && c.hasEffects(top)) candidates.push(top);
      }
      const picked = pickCard(c, candidates, { prompt: "self_exec_purple" });
      if (picked !== null) c.selfExecute(c.me, picked);
    },
  ],
};
