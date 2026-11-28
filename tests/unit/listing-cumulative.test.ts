import { describe, expect, it } from "vitest";

import type { CatalogIndex, IndexedProduct } from "@/server/services/queries/catalog-index";
import { runListing } from "@/server/services/queries/listing";

function product(i: number): IndexedProduct {
  const id = `p${String(i).padStart(3, "0")}`;
  return {
    id,
    slug: id,
    name: `Charm ${String(i).padStart(3, "0")}`,
    typeSlug: "charms",
    typeName: "Charms",
    vibeSlugs: ["cute"],
    primaryVibe: "cute",
    priceFromPaise: 10000 + i,
    mrpFromPaise: null,
    hasPriceRange: false,
    inStock: true,
    lowStock: false,
    quickAddVariantId: null,
    image: null,
    cutout: null,
    createdAt: new Date(2026, 0, 1 + i),
    vibeRanks: new Map(),
    countryOfOrigin: null,
  } as unknown as IndexedProduct;
}

const index: CatalogIndex = {
  products: Array.from({ length: 70 }, (_, i) => product(i)),
  vibes: [{ id: "v1", slug: "cute", name: "Cute", sort: 1 }],
  types: [{ id: "t1", slug: "charms", name: "Charms", sort: 1 }],
};
const relevance = new Map(index.products.map((p, i) => [p.id, 100 - i]));

describe("runListing cumulative", () => {
  it("returns pages 1..n as one slice identical to concatenating the pages", () => {
    const base = { sort: "relevance" as const, pageSize: 24 };
    const pages = [1, 2, 3].map((page) => runListing(index, { ...base, page }, { relevance }));
    const cumulative = runListing(index, { ...base, page: 3 }, { relevance, cumulative: true });
    expect(cumulative.items.map((i) => i.id)).toEqual(pages.flatMap((p) => p.items.map((i) => i.id)));
    expect(cumulative.items).toHaveLength(70);
    expect(cumulative.total).toBe(pages[0]!.total);
    expect(cumulative.hasMore).toBe(pages[2]!.hasMore);
    expect(cumulative.facets).toEqual(pages[0]!.facets);
  });

  it("keeps hasMore true while rows remain beyond the last requested page", () => {
    const r = runListing(index, { sort: "relevance", pageSize: 24, page: 2 }, { relevance, cumulative: true });
    expect(r.items).toHaveLength(48);
    expect(r.hasMore).toBe(true);
  });

  it("is not limited by the per-page size cap", () => {
    const r = runListing(index, { sort: "relevance", pageSize: 60, page: 1 }, { relevance, cumulative: true });
    expect(r.items).toHaveLength(60);
    const r2 = runListing(index, { sort: "relevance", pageSize: 60, page: 2 }, { relevance, cumulative: true });
    expect(r2.items).toHaveLength(70);
    expect(r2.hasMore).toBe(false);
  });

  it("without the flag still returns just the requested page", () => {
    const r = runListing(index, { sort: "relevance", pageSize: 24, page: 2 }, { relevance });
    expect(r.items).toHaveLength(24);
    expect(r.items[0]!.id).toBe("p024");
  });
});
