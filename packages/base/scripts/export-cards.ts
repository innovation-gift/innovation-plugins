/**
 * Build-time export of the base set's structural card data from the catalog.
 *
 *   bun run packages/base/scripts/export-cards.ts [catalog.sqlite] [out.json] [setId]
 *
 * Exports structure only: id, set, age, value, colour, featured icon, icon
 * slots, effect ordinals and kinds, manifest order, plus an alphabetical rank
 * (used by the "first player" rule) instead of the card name; and the core
 * icon ids. Printed effect
 * text, names and artwork stay out of tracked files.
 */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

const SET_ID = "base";

export interface ExportedCard {
  id: string;
  set: string;
  age: number;
  value: number;
  color: string;
  featuredIcon: string | null;
  slots: Record<string, string | null>;
  slotSearchIcons?: Record<string, string>;
  bonusValue?: number;
  slotBonusOverrides?: Record<string, number>;
  effects: Array<{ ordinal: number; kind: string }>;
  order: number;
  alphaRank: number;
}

export interface ExportedCards {
  source: { schemaVersion: string; sourceCommit: string };
  colors: string[];
  slots: string[];
  /** Core icons in the legacy catalog's order (by id): the icons a card may ask a player to name. */
  coreIcons: string[];
  /** Slots of a covered card that stay visible under each splay direction. */
  splayVisibleSlots: Record<string, string[]>;
  cards: ExportedCard[];
}

/** Same ordering as the legacy engine's `compareStringsDeterministic`. */
function compareNames(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al < bl) return -1;
  if (al > bl) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function exportCards(dbPath: string, setId = SET_ID): ExportedCards {
  const db = new Database(dbPath, { readonly: true });
  try {
    const meta = new Map(
      db
        .query<{ key: string; value: string }, []>("SELECT key, value FROM metadata")
        .all()
        .map((r) => [r.key, r.value] as const),
    );
    const colors = db
      .query<{ id: string }, []>("SELECT id FROM colors ORDER BY ordinal")
      .all()
      .map((r) => r.id);
    const slots = db
      .query<{ id: string }, []>("SELECT id FROM icon_slots ORDER BY ordinal")
      .all()
      .map((r) => r.id);

    const coreIcons = db
      .query<{ id: string }, []>("SELECT id FROM icons WHERE kind = 'core' ORDER BY id")
      .all()
      .map((r) => r.id);

    const splayVisibleSlots: Record<string, string[]> = {};
    for (const row of db
      .query<{ id: string }, []>("SELECT id FROM splay_directions ORDER BY rank")
      .all()) {
      splayVisibleSlots[row.id] = [];
    }
    for (const row of db
      .query<{ direction: string; slot: string }, []>(
        `SELECT cs.direction, cs.slot FROM covered_slots cs
         JOIN icon_slots s ON s.id = cs.slot ORDER BY cs.direction, s.ordinal`,
      )
      .all()) {
      splayVisibleSlots[row.direction]!.push(row.slot);
    }

    const rows = db
      .query<
        {
          id: string;
          deck_age: number;
          name: string;
          color: string;
          featured_icon: string | null;
          printed_value_override: number | null;
          bonus_value: number | null;
          manifest_order: number;
        },
        [string]
      >(
        `SELECT id, deck_age, name, color, featured_icon, printed_value_override, bonus_value, manifest_order
         FROM cards WHERE set_id = ? ORDER BY manifest_order, id`,
      )
      .all(setId);

    const slotRows = db
      .query<
        { card_id: string; slot: string; icon: string | null; search_icon: string | null; bonus_override: number | null },
        [string]
      >(
        `SELECT cs.card_id, cs.slot, cs.icon, cs.search_icon, cs.bonus_override FROM card_slots cs
         JOIN cards c ON c.id = cs.card_id JOIN icon_slots s ON s.id = cs.slot
         WHERE c.set_id = ? ORDER BY cs.card_id, s.ordinal`,
      )
      .all(setId);
    const effectRows = db
      .query<{ card_id: string; ordinal: number; kind: string }, [string]>(
        `SELECT e.card_id, e.ordinal, e.kind FROM card_effects e
         JOIN cards c ON c.id = e.card_id WHERE c.set_id = ? ORDER BY e.card_id, e.ordinal`,
      )
      .all(setId);

    // Global cross-set dense rank across every card name in the catalog so
    // alphabetical first-player order stays consistent across any set combination.
    const allNames = db
      .query<{ name: string }, []>("SELECT DISTINCT name FROM cards")
      .all()
      .map((r) => r.name);
    const sortedNames = [...new Set(allNames)].sort(compareNames);
    const rankOf = new Map(sortedNames.map((name, i) => [name, i]));

    const cards: ExportedCard[] = rows.map((row) => {
      const cardSlots = slotRows.filter((s) => s.card_id === row.id);
      const searchIcons = cardSlots
        .filter((s): s is typeof s & { search_icon: string } => s.search_icon !== null)
        .map((s) => [s.slot, s.search_icon] as const);
      const bonusOverrides = cardSlots
        .filter((s): s is typeof s & { bonus_override: number } => s.bonus_override !== null)
        .map((s) => [s.slot, s.bonus_override] as const);
      return {
        id: row.id,
        set: setId,
        age: row.deck_age,
        value: row.printed_value_override ?? row.deck_age,
        color: row.color,
        featuredIcon: row.featured_icon,
        slots: Object.fromEntries(cardSlots.map((s) => [s.slot, s.icon])),
        ...(searchIcons.length > 0 ? { slotSearchIcons: Object.fromEntries(searchIcons) } : {}),
        ...(row.bonus_value !== null ? { bonusValue: row.bonus_value } : {}),
        ...(bonusOverrides.length > 0 ? { slotBonusOverrides: Object.fromEntries(bonusOverrides) } : {}),
        effects: effectRows
          .filter((e) => e.card_id === row.id)
          .map((e) => ({ ordinal: e.ordinal, kind: e.kind })),
        order: row.manifest_order,
        alphaRank: rankOf.get(row.name)!,
      };
    });

    return {
      source: {
        schemaVersion: meta.get("schema_version") ?? "unknown",
        sourceCommit: meta.get("source_commit") ?? "unknown",
      },
      colors,
      slots,
      coreIcons,
      splayVisibleSlots,
      cards,
    };
  } finally {
    db.close();
  }
}

export function serialiseExport(data: ExportedCards): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function resolveCatalogPath(
  arg?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const trimmed = arg?.trim();
  if (trimmed && trimmed.length > 0) return resolve(trimmed);
  const fromEnv = env.INNOVATION_CATALOG_PATH?.trim();
  if (fromEnv && fromEnv.length > 0) return resolve(fromEnv);
  return resolve("objects/catalog.sqlite");
}

if (import.meta.main) {
  const dbPath = resolveCatalogPath(process.argv[2]);
  const outPath = resolve(process.argv[3] ?? "packages/base/cards.json");
  const setId = process.argv[4];
  const data = exportCards(dbPath, setId);
  await Bun.write(outPath, serialiseExport(data));
  console.log(`wrote ${data.cards.length} cards to ${outPath}`);
}
