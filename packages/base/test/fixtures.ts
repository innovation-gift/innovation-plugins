import {
  loadRuleset,
  pileKey,
  startMatch,
  type KernelState,
  type MatchRecord,
  type PileRef,
  type PluginBundle,
  type Ruleset,
} from "@innovation/engine";
import { basePlugin, CARD_DATA, Z, type TurnState } from "../src/index.ts";

export function baseRuleset(bundle: PluginBundle = basePlugin()): Ruleset {
  return loadRuleset([bundle]);
}

/** Test-only fixture surgery on a committed state: moves a card from wherever it is. */
export function place(state: KernelState, card: string, ref: PileRef, at: "top" | "bottom" = "top"): void {
  for (const pile of Object.values(state.piles)) {
    const index = pile.cards.indexOf(card);
    if (index !== -1) pile.cards.splice(index, 1);
  }
  const key = pileKey(ref);
  const pile = (state.piles[key] ??= {
    ref,
    cards: [],
    attrs: ref.zone === "board" ? { splay: "none" } : {},
  });
  if (at === "top") pile.cards.push(card);
  else pile.cards.unshift(card);
}

/** Returns every card of a seat's hand to the bottom of its deck. */
export function emptyHand(state: KernelState, seat: string): void {
  const hand = state.piles[pileKey(Z.hand(seat))];
  for (const card of [...(hand?.cards ?? [])]) {
    place(state, card, Z.deck(CARD_DATA.cards.find((c) => c.id === card)!.age), "bottom");
  }
}

export function setTurn(state: KernelState, turn: Partial<TurnState>): void {
  state.store.turn = { ...(state.store.turn as unknown as TurnState), ...turn } as never;
}

/** A fresh two-seat match whose committed state the test may rearrange. */
export function freshMatch(ruleset: Ruleset, seed = "fixture"): MatchRecord {
  return startMatch(ruleset, { matchId: "fixture", seats: ["alice", "bob"], seed }).match;
}

export function pileCards(state: KernelState, ref: PileRef): string[] {
  return state.piles[pileKey(ref)]?.cards ?? [];
}
