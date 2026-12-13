import { test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * A few tests compare tracked files with the untracked `objects/catalog.sqlite`
 * (export freshness, absence of printed names and text). Without the catalog
 * they cannot run, and they must never pass silently:
 *
 * - catalog present: the test runs;
 * - catalog missing: the test fails, naming the missing file;
 * - catalog missing and CATALOG_OPTIONAL=1: the test is skipped, and its name
 *   says why, so the skip is visible in the report.
 */
export const CATALOG_PATH = process.env.INNOVATION_CATALOG_PATH
  ? resolve(process.env.INNOVATION_CATALOG_PATH)
  : resolve(import.meta.dir, "../../../objects/catalog.sqlite");
export const hasCatalog = existsSync(CATALOG_PATH);

export function catalogTest(name: string, fn: () => void | Promise<void>, timeout?: number): void {
  if (hasCatalog) {
    test(name, fn, timeout);
  } else if (process.env.CATALOG_OPTIONAL === "1") {
    test.skip(`${name} [skipped: needs objects/catalog.sqlite, CATALOG_OPTIONAL=1]`, fn);
  } else {
    test(name, () => {
      throw new Error(
        `Missing ${CATALOG_PATH}. This test checks tracked files against the untracked catalog. ` +
          "Restore the catalog, or set CATALOG_OPTIONAL=1 to skip catalog-only tests explicitly.",
      );
    });
  }
}
