import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { exportCards, resolveCatalogPath, serialiseExport } from "../scripts/export-cards.ts";
import { CATALOG_PATH, catalogTest } from "./catalog-gate.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const CARDS_JSON = join(ROOT, "packages/base/cards.json");
const UNSEEN_CARDS_JSON = join(ROOT, "packages/unseen/cards.json");
const ECHOES_CARDS_JSON = join(ROOT, "packages/echoes/cards.json");
const CITIES_CARDS_JSON = join(ROOT, "packages/cities/cards.json");
const ARTIFACTS_CARDS_JSON = join(ROOT, "packages/artifacts/cards.json");
const FIGURES_CARDS_JSON = join(ROOT, "packages/figures/cards.json");
/** Tracked files derived from the catalog. None may carry printed names or text. */
const DERIVED_FILES = [
  CARDS_JSON,
  UNSEEN_CARDS_JSON,
  ECHOES_CARDS_JSON,
  CITIES_CARDS_JSON,
  ARTIFACTS_CARDS_JSON,
  FIGURES_CARDS_JSON,
];
/** Every icon id of the base game and its expansions; the catalog test below pins it. */
const ICON_IDS = [
  "bonus", "bulb", "castle", "city", "clock", "crown", "echo", "factory", "flag", "food", "fountain",
  "hex", "junk", "leaf", "person", "plus", "splay_left", "splay_right", "splay_up", "unsplay", "uplift",
];

describe("export-cards catalog path resolution", () => {
  test("prefers explicit arg, then INNOVATION_CATALOG_PATH, then objects/catalog.sqlite", () => {
    expect(resolveCatalogPath("/tmp/explicit.sqlite", { INNOVATION_CATALOG_PATH: "/tmp/env.sqlite" })).toBe(
      resolve("/tmp/explicit.sqlite"),
    );
    expect(resolveCatalogPath("", { INNOVATION_CATALOG_PATH: "/tmp/env.sqlite" })).toBe(resolve("/tmp/env.sqlite"));
    expect(resolveCatalogPath(undefined, { INNOVATION_CATALOG_PATH: "/tmp/env.sqlite" })).toBe(
      resolve("/tmp/env.sqlite"),
    );
    expect(resolveCatalogPath("", {})).toBe(resolve("objects/catalog.sqlite"));
  });
});

describe("packages/base/cards.json", () => {
  const data = JSON.parse(readFileSync(CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH)));
  });

  catalogTest("computes global cross-set alphaRank consistent across base and expansion sets", () => {
    const baseExport = exportCards(CATALOG_PATH, "base");
    const unseenExport = exportCards(CATALOG_PATH, "unseen");
    const echoesExport = exportCards(CATALOG_PATH, "echoes");
    const citiesExport = exportCards(CATALOG_PATH, "cities");
    const artifactsExport = exportCards(CATALOG_PATH, "artifacts");
    const figuresExport = exportCards(CATALOG_PATH, "figures");
    const db = new Database(CATALOG_PATH, { readonly: true });
    try {
      const nameOf = new Map(
        db
          .query<{ id: string; name: string }, []>(
            "SELECT id, name FROM cards WHERE set_id IN ('base', 'unseen', 'echoes', 'cities', 'artifacts', 'figures')",
          )
          .all()
          .map((r) => [r.id, r.name] as const),
      );
      const cmp = (a: string, b: string) => {
        const al = a.toLowerCase();
        const bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : a < b ? -1 : a > b ? 1 : 0;
      };
      // Ranks span the full catalog (well past base's 115 cards).
      const maxBaseRank = Math.max(...baseExport.cards.map((c) => c.alphaRank));
      expect(maxBaseRank).toBeGreaterThan(114);
      // Every pair across all 6 sets' Age 1 cards matches alphabetical order exactly.
      const age1 = [
        ...baseExport.cards,
        ...unseenExport.cards,
        ...echoesExport.cards,
        ...citiesExport.cards,
        ...artifactsExport.cards,
        ...figuresExport.cards,
      ].filter((c) => c.age === 1);
      for (const a of age1) {
        for (const b of age1) {
          const expected = Math.sign(cmp(nameOf.get(a.id)!, nameOf.get(b.id)!));
          expect(Math.sign(a.alphaRank - b.alphaRank)).toBe(expected);
        }
      }
    } finally {
      db.close();
    }
  });

  test("holds structure only: no names, no printed text", () => {
    expect(data.cards).toHaveLength(115);
    const allowed = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    for (const card of data.cards) {
      expect(Object.keys(card).sort()).toEqual([...allowed].sort());
      for (const effect of card.effects) expect(Object.keys(effect).sort()).toEqual(["kind", "ordinal"]);
    }
  });
});

describe("packages/unseen/cards.json", () => {
  const unseenData = JSON.parse(readFileSync(UNSEEN_CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(UNSEEN_CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH, "unseen")));
  });

  test("holds structure only: 115 cards, no names, no printed text", () => {
    expect(unseenData.cards).toHaveLength(115);
    const allowed = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    for (const card of unseenData.cards) {
      expect(card.set).toBe("unseen");
      expect(Object.keys(card).sort()).toEqual([...allowed].sort());
      for (const effect of card.effects) expect(Object.keys(effect).sort()).toEqual(["kind", "ordinal"]);
    }
  });
});

describe("packages/echoes/cards.json", () => {
  const echoesData = JSON.parse(readFileSync(ECHOES_CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(ECHOES_CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH, "echoes")));
  });

  test("holds structure only: 115 cards, 69 with bonusValue, no names, no printed text", () => {
    expect(echoesData.cards).toHaveLength(115);
    const required = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    const optional = new Set(["bonusValue", "slotBonusOverrides"]);
    let withBonus = 0;
    for (const card of echoesData.cards) {
      expect(card.set).toBe("echoes");
      const keys = Object.keys(card);
      for (const k of required) expect(keys).toContain(k);
      for (const k of keys) expect(required.includes(k) || optional.has(k)).toBe(true);
      if (card.bonusValue !== undefined) {
        expect(Number.isInteger(card.bonusValue)).toBe(true);
        withBonus++;
      }
      for (const effect of card.effects) expect(Object.keys(effect).sort()).toEqual(["kind", "ordinal"]);
    }
    expect(withBonus).toBe(69);
  });
});

describe("packages/cities/cards.json", () => {
  const citiesData = JSON.parse(readFileSync(CITIES_CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(CITIES_CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH, "cities")));
  });

  test("holds structure only: 115 zero-effect cards, 47 with bonusValue, 19 with slotSearchIcons", () => {
    expect(citiesData.cards).toHaveLength(115);
    const required = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    const optional = new Set(["bonusValue", "slotBonusOverrides", "slotSearchIcons"]);
    let withBonus = 0;
    let withSearch = 0;
    for (const card of citiesData.cards) {
      expect(card.set).toBe("cities");
      expect(card.featuredIcon).toBeNull();
      expect(card.effects).toEqual([]);
      const keys = Object.keys(card);
      for (const k of required) expect(keys).toContain(k);
      for (const k of keys) expect(required.includes(k) || optional.has(k)).toBe(true);
      if (card.bonusValue !== undefined) {
        expect(Number.isInteger(card.bonusValue)).toBe(true);
        withBonus++;
      }
      if (card.slotSearchIcons !== undefined) {
        expect(Object.keys(card.slotSearchIcons).length).toBeGreaterThan(0);
        withSearch++;
      }
    }
    expect(withBonus).toBe(47);
    expect(withSearch).toBe(19);
  });
});

describe("packages/artifacts/cards.json", () => {
  const artifactsData = JSON.parse(readFileSync(ARTIFACTS_CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(ARTIFACTS_CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH, "artifacts")));
  });

  test("holds structure only: 115 cards, 32 compel, 113 non_demand, A077 age 8 / value 11", () => {
    expect(artifactsData.cards).toHaveLength(115);
    const allowed = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    let compelCount = 0;
    let nonDemandCount = 0;
    let yamato: (typeof artifactsData.cards)[number] | undefined;
    for (const card of artifactsData.cards) {
      expect(card.set).toBe("artifacts");
      expect(Object.keys(card).sort()).toEqual([...allowed].sort());
      for (const effect of card.effects) {
        expect(Object.keys(effect).sort()).toEqual(["kind", "ordinal"]);
        if (effect.kind === "compel") compelCount++;
        else if (effect.kind === "non_demand") nonDemandCount++;
      }
      if (card.id === "A077") yamato = card;
    }
    expect(compelCount).toBe(32);
    expect(nonDemandCount).toBe(113);
    expect(yamato).toBeDefined();
    expect(yamato.age).toBe(8);
    expect(yamato.value).toBe(11);
    expect(yamato.featuredIcon).toBeNull();
    expect(yamato.effects).toEqual([]);
  });
});

describe("packages/figures/cards.json", () => {
  const figuresData = JSON.parse(readFileSync(FIGURES_CARDS_JSON, "utf8"));

  catalogTest("is exactly what the export script produces from the catalog", () => {
    expect(readFileSync(FIGURES_CARDS_JSON, "utf8")).toBe(serialiseExport(exportCards(CATALOG_PATH, "figures")));
  });

  test("holds structure only: 130 cards (15 Age 0 + 115 Figures), 189 karma, 45 bonusValue, 120 person slots, 14 food slots", () => {
    expect(figuresData.cards).toHaveLength(130);
    const required = ["id", "set", "age", "value", "color", "featuredIcon", "slots", "effects", "order", "alphaRank"];
    const optional = new Set(["bonusValue"]);
    let zCount = 0;
    let fCount = 0;
    let zDemand = 0;
    let zNonDemand = 0;
    let foodSlots = 0;
    let karmaCount = 0;
    let withBonus = 0;
    let personSlots = 0;
    for (const card of figuresData.cards) {
      expect(card.set).toBe("figures");
      const keys = Object.keys(card);
      for (const k of required) expect(keys).toContain(k);
      for (const k of keys) expect(required.includes(k) || optional.has(k)).toBe(true);
      for (const effect of card.effects) expect(Object.keys(effect).sort()).toEqual(["kind", "ordinal"]);
      if (card.id.startsWith("Z")) {
        zCount++;
        expect(card.age).toBe(0);
        for (const e of card.effects) {
          if (e.kind === "demand") zDemand++;
          else if (e.kind === "non_demand") zNonDemand++;
        }
        for (const v of Object.values(card.slots)) if (v === "food") foodSlots++;
      } else {
        fCount++;
        expect(card.age).toBeGreaterThanOrEqual(1);
        expect(card.featuredIcon).toBeNull();
        for (const e of card.effects) {
          expect(e.kind).toBe("karma");
          karmaCount++;
        }
        if (card.bonusValue !== undefined) {
          expect(Number.isInteger(card.bonusValue)).toBe(true);
          withBonus++;
        }
        for (const v of Object.values(card.slots)) if (v === "person") personSlots++;
      }
    }
    expect(zCount).toBe(15);
    expect(fCount).toBe(115);
    expect(zDemand).toBe(5);
    expect(zNonDemand).toBe(15);
    expect(foodSlots).toBe(14);
    expect(karmaCount).toBe(189);
    expect(withBonus).toBe(45);
    expect(personSlots).toBe(120);
  });
});

describe("tracked files derived from the catalog", () => {
  catalogTest("contain no card name, effect text or achievement description from the catalog", () => {
    const db = new Database(CATALOG_PATH, { readonly: true });
    try {
      const names = db.query<{ name: string }, []>("SELECT name FROM cards").all().map((r) => r.name);
      const texts = db
        .query<{ text: string }, []>("SELECT text FROM card_effects")
        .all()
        .map((r) => r.text.slice(0, 24));
      const descriptions = db
        .query<{ description: string }, []>("SELECT description FROM special_achievements")
        .all()
        .map((r) => r.description.slice(0, 24));
      for (const file of DERIVED_FILES) {
        const raw = readFileSync(file, "utf8");
        const hits = [
          ...names.filter((name) => raw.includes(`"${name}"`)),
          ...texts.filter((text) => raw.includes(text)),
          ...descriptions.filter((text) => raw.includes(text)),
        ];
        expect({ file, hits }).toEqual({ file, hits: [] });
      }
    } finally {
      db.close();
    }
  });
});

/** Word runs this long shared with printed effect text count as copied text. */
const COPIED_RUN = 8;

/** Lower-case words of a text, keeping hyphenated and apostrophe forms whole. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:[-'][a-z0-9]+)*/g) ?? [];
}

describe("plugin source comments", () => {
  catalogTest(`share no run of ${COPIED_RUN} words with printed effect text`, () => {
    const db = new Database(CATALOG_PATH, { readonly: true });
    const runs = new Set<string>();
    try {
      for (const { text } of db.query<{ text: string }, []>("SELECT text FROM card_effects").all()) {
        const w = words(text);
        for (let i = 0; i + COPIED_RUN <= w.length; i++) runs.add(w.slice(i, i + COPIED_RUN).join(" "));
      }
    } finally {
      db.close();
    }
    expect(runs.size).toBeGreaterThan(1000);
    const srcDirs = [
      join(ROOT, "packages/base/src"),
      join(ROOT, "packages/unseen/src"),
      join(ROOT, "packages/echoes/src"),
      join(ROOT, "packages/cities/src"),
      join(ROOT, "packages/artifacts/src"),
      join(ROOT, "packages/figures/src"),
    ];
    let totalFiles = 0;
    const hits: string[] = [];
    for (const srcDir of srcDirs) {
      const files = readdirSync(srcDir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
      totalFiles += files.length;
      for (const file of files) {
        const text = readFileSync(join(srcDir, file), "utf8");
        const comments = [...text.matchAll(/\/\/(.*)|\/\*([\s\S]*?)\*\//g)].map((m) => m[1] ?? m[2] ?? "").join(" ");
        const w = words(comments);
        for (let i = 0; i + COPIED_RUN <= w.length; i++) {
          const run = w.slice(i, i + COPIED_RUN).join(" ");
          if (runs.has(run)) hits.push(`${srcDir}/${file}: "${run}"`);
        }
      }
    }
    expect(totalFiles).toBeGreaterThan(15);
    expect(hits).toEqual([]);
  });
});

describe("catalog icon vocabulary", () => {
  catalogTest("ICON_IDS matches the catalog's icon ids", () => {
    const db = new Database(CATALOG_PATH, { readonly: true });
    try {
      const ids = db.query<{ id: string }, []>("SELECT id FROM icons").all().map((r) => r.id);
      expect([...ICON_IDS].sort()).toEqual(ids.sort());
    } finally {
      db.close();
    }
  });
});
