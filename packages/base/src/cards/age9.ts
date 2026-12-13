import type { CardEffect } from "../cardctx.js";
import {
  allNonAchievementCards,
  confirm,
  drawAndScoreMany,
  drawMany,
  extremeCards,
  maybeSplay,
  valueOptions,
} from "./helpers.js";

/**
 * Age 9 cards, ported as linear code from the legacy step handlers in
 * `src/cards/base-age7-9.ts`. Comments describe behaviour, not printed text.
 * See packages/base/PORTING.md.
 */
export const age9: Record<string, CardEffect[]> = {
  // Composites, demand: with two or more hand cards, the demanded seat keeps
  // one and gives the rest to the activator's hand. Then it gives a highest
  // score card to the activator's score pile (a decision only on a tie).
  B086: [
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length > 1) {
        const [keep] = c.chooseCards({ prompt: "keep_one", cards: hand, min: 1, max: 1 });
        for (const card of c.hand(c.me)) {
          if (card !== keep && c.transfer({ from: c.me, to: c.activator, card, source: "hand", dest: "hand" })) {
            c.markDemandTransferred();
          }
        }
      }
      const high = extremeCards(c, c.scorePile(c.me), "highest");
      if (high.length === 0) return;
      const [picked] =
        high.length === 1
          ? high
          : c.chooseCards({ prompt: "transfer_highest_score", cards: high, min: 1, max: 1 });
      if (picked === undefined) return;
      if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "score", dest: "score" })) {
        c.markDemandTransferred();
      }
    },
  ],

  B087: [
    // Fission, demand: the demanded seat draws a 10. If it is red, every seat
    // still in the game junks its hand, score pile and board, and the rest of
    // this dogma action is dropped (no share bonus).
    (c) => {
      const drawn = c.draw(c.me, 10);
      if (drawn === null || c.colorOf(drawn) !== "red") return;
      for (const seat of c.activePlayers()) {
        const all = allNonAchievementCards(c, seat);
        for (const card of all.hand) c.junk(seat, card, "hand");
        for (const card of all.score) c.junk(seat, card, "score");
        for (const card of all.board) c.junk(seat, card, "board_any");
      }
      c.abortDogma();
    },
    // Fission: return a top card other than this one from any board (no
    // decision with one candidate), then draw a 10.
    (c) => {
      const candidates: Array<{ id: string; seat: string; card: string }> = [];
      for (const seat of c.activePlayers()) {
        for (const { card } of c.topCards(seat)) {
          if (card !== c.card) candidates.push({ id: `${seat}:${card}`, seat, card });
        }
      }
      if (candidates.length > 0) {
        const [id] =
          candidates.length === 1
            ? [candidates[0]!.id]
            : c.chooseOptions({ prompt: "return_top", options: candidates, min: 1, max: 1 });
        const pick = candidates.find((x) => x.id === id);
        if (pick) c.returnCard(pick.seat, pick.card, "board_top");
      }
      c.draw(c.me, 10);
    },
  ],

  B088: [
    // Ecology: optionally return a hand card. If one returned, score a hand
    // card (no decision with one, nothing with none), then draw two 10s.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = c.chooseCards({ prompt: "return", cards: hand, min: 0, max: 1 });
      if (picked === undefined || !c.returnCard(c.me, picked)) return;
      const rest = c.hand(c.me);
      if (rest.length > 0) {
        const [scored] = rest.length === 1 ? rest : c.chooseCards({ prompt: "score", cards: rest, min: 1, max: 1 });
        if (scored !== undefined) c.score(c.me, scored);
      }
      drawMany(c, c.me, 10, 2);
    },
    // Ecology: answer yes or no to junking the whole 10 deck.
    (c) => {
      if (confirm(c, "junk10")) c.junkDeck(10);
    },
  ],

  B089: [
    // Suburbia: optionally tuck any number of hand cards, in a chosen order;
    // draw and score a 1 per card tucked.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const picked = c.chooseCards({ prompt: "tuck", cards: hand, min: 0, max: hand.length, ordered: true });
      let tucked = 0;
      for (const card of picked) if (c.tuck(c.me, card)) tucked++;
      drawAndScoreMany(c, c.me, 1, tucked);
    },
    // Suburbia: answer yes or no to junking the whole 9 deck.
    (c) => {
      if (confirm(c, "junk9")) c.junkDeck(9);
    },
  ],

  B090: [
    // Collaboration, demand: the demanded seat draws and reveals two 9s; the
    // activator picks one to move onto its own board and the demanded seat
    // melds the other.
    (c) => {
      const drawn = [c.drawAndReveal(c.me, 9), c.drawAndReveal(c.me, 9)].filter((id): id is string => id !== null);
      if (drawn.length === 0) return;
      const [picked] = c.chooseCards({ seat: c.activator, prompt: "choose_card", cards: drawn, min: 1, max: 1 });
      if (picked !== undefined) {
        if (c.transfer({ from: c.me, to: c.activator, card: picked, source: "hand", dest: "board_top" })) {
          c.markDemandTransferred();
        }
      }
      for (const card of drawn) if (card !== picked) c.meld(c.me, card);
    },
    // Collaboration: a seat with ten or more green cards on its board wins.
    (c) => {
      if (c.pile(c.me, "green").cards.length >= 10) c.win(c.me);
    },
  ],

  B091: [
    // Satellites: return the whole hand, then optionally splay purple up.
    (c) => {
      for (const card of c.hand(c.me)) c.returnCard(c.me, card);
      if (!c.canSplay(c.me, "purple", "up")) return;
      const [picked] = c.chooseOptions({ prompt: "splay_purple_up", options: [{ id: "purple" }], min: 0, max: 1 });
      if (picked === "purple") c.splay(c.me, "purple", "up");
    },
    // Satellites: draw three 8s.
    (c) => {
      drawMany(c, c.me, 8, 3);
    },
    // Satellites: meld a hand card (no decision with one), then self-execute it.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] =
        hand.length === 1 ? hand : c.chooseCards({ prompt: "meld_self_exec", cards: hand, min: 1, max: 1 });
      if (picked !== undefined && c.meld(c.me, picked)) c.selfExecute(c.me, picked);
    },
  ],

  B092: [
    // Computers: optionally splay red or green up.
    (c) => {
      maybeSplay(c, ["red", "green"], "up");
    },
    // Computers: the seat draws a 10, melds it and self-executes that card.
    (c) => {
      const drawn = c.drawAndMeld(c.me, 10);
      if (drawn !== null) c.selfExecute(c.me, drawn);
    },
  ],

  // Genetics: draw and meld an 11, then score every card beneath it (bottom
  // first, shown to everyone).
  B093: [
    (c) => {
      const drawn = c.drawAndMeld(c.me, 11);
      if (drawn === null) return;
      const beneath = c.pile(c.me, c.colorOf(drawn)).cards.slice(0, -1);
      for (const card of beneath) c.score(c.me, card, "board_any", c.me, true);
    },
  ],

  // Services, demand: if the demanded seat has a score card, the activator
  // names a value and the demanded seat moves its score cards of that value to
  // the activator's hand. If any moved, the demanded seat takes one of the
  // activator's top cards without a leaf into its hand (no decision with one).
  B094: [
    (c) => {
      if (c.scorePile(c.me).length === 0) return;
      const [value] = c.chooseOptions({
        seat: c.activator,
        prompt: "value",
        options: valueOptions(0, c.maxAge()),
        min: 1,
        max: 1,
      });
      if (value === undefined) return;
      let transferred = 0;
      for (const card of c.scorePile(c.me).filter((id) => c.value(id) === Number(value))) {
        if (c.transfer({ from: c.me, to: c.activator, card, source: "score", dest: "hand" })) {
          c.markDemandTransferred();
          transferred++;
        }
      }
      if (transferred === 0) return;
      const eligible = c
        .topCards(c.activator)
        .filter(({ card }) => !c.hasIcon(card, "leaf"))
        .map(({ card }) => card);
      if (eligible.length === 0) return;
      const [picked] =
        eligible.length === 1 ? eligible : c.chooseCards({ prompt: "take_top", cards: eligible, min: 1, max: 1 });
      if (picked !== undefined) {
        c.transfer({ from: c.activator, to: c.me, card: picked, source: "board_top", dest: "hand" });
      }
    },
  ],

  B095: [
    // Specialization: reveal a hand card (no decision with one), then take the
    // top card of its colour from each opponent's board into this hand.
    (c) => {
      const hand = c.hand(c.me);
      if (hand.length === 0) return;
      const [picked] = hand.length === 1 ? hand : c.chooseCards({ prompt: "reveal", cards: hand, min: 1, max: 1 });
      if (picked === undefined) return;
      c.reveal(c.me, picked);
      const color = c.colorOf(picked);
      for (const seat of c.opponents(c.me)) c.transferTopCard(seat, c.me, color, "hand");
    },
    // Specialization: optionally splay yellow or blue up.
    (c) => {
      maybeSplay(c, ["yellow", "blue"], "up");
    },
  ],
};
