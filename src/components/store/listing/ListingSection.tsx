import Link from "next/link";
import { connection } from "next/server";

import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { SearchTracker } from "@/features/analytics";
import { WishlistHeart } from "@/features/wishlist/WishlistHeart";
import { getDb } from "@/server/db";
import { getCollections, listProducts } from "@/server/cache/catalog";
import { searchProducts } from "@/server/services/search";
import { sanitizeSearchQuery } from "@/server/services/queries/shared";
import type { Facets, ProductCard as ProductCardData } from "@/server/services/queries/types";

import { ProductCard } from "../ProductCard";
import { ProductGrid, ProductGridItem } from "../ProductGrid";

import { COMING_SOON_TYPES, ComingSoon } from "./ComingSoon";
import { FilterDrawer } from "./FilterDrawer";
import { ListingFilters, type ListingFacets } from "./ListingFilters";
import { NoResults } from "./NoResults";
import { SortSelect } from "./SortSelect";
import {
  LISTING_SORTS,
  activeFilterCount,
  buildListingHref,
  parseListingQuery,
  toListProductsParams,
  type FixedFilters,
  type KnownValues,
  type ListingQuery,
  type RawSearchParams,
  type SearchSortValue,
} from "./params";

const GRID_SIZES = "(min-width: 1280px) 20vw, (min-width: 1024px) 24vw, (min-width: 768px) 33vw, 50vw";

interface ListingSectionProps {
  basePath: string;
  searchParams: Promise<RawSearchParams>;
  fixed?: FixedFilters;
  mode?: "catalog" | "search";
  /** DIY page: cards add the charm to the pack tray ("Add to kit") instead of the bag. */
  kit?: boolean;
}

/** Slugs and countries that exist (cached): the whitelist URL params are normalised against. */
async function getKnownValues(): Promise<KnownValues> {
  const [collections, base] = await Promise.all([getCollections(), listProducts({ pageSize: 1 })]);
  return {
    vibes: collections.vibes.map((v) => v.slug),
    types: collections.types.map((t) => t.slug),
    madeIn: base.facets.madeIn.map((m) => m.country),
  };
}

function toFacets(facets: Facets): ListingFacets {
  return {
    vibes: facets.vibes.map((f) => ({ value: f.slug, label: f.name, count: f.count })),
    types: facets.types.map((f) => ({ value: f.slug, label: f.name, count: f.count })),
    madeIn: facets.madeIn.map((f) => ({ value: f.country, label: f.country, count: f.count })),
    priceRange: facets.priceRange,
  };
}

interface Loaded {
  items: ProductCardData[];
  total: number;
  hasMore: boolean;
  facets: Facets;
}

/**
 * Loads pages 1..n (cumulative "Load more"). The catalogue reads one cached entry per page, so `?page=3` is three
 * cached reads, not a new query shape. Search is uncached (full-text + trigram + index load), so it runs ONCE with
 * `cumulative` and returns the same slice, never once per page.
 */
async function load(
  query: ListingQuery,
  fixed: FixedFilters,
  search: { q: string } | null,
): Promise<Loaded> {
  if (search) {
    const params = toListProductsParams(query, fixed, query.page);
    const result = await searchProducts(getDb(), {
      ...params,
      q: search.q,
      sort: query.sort,
      cumulative: true,
    });
    return { items: result.items, total: result.total, hasMore: result.hasMore, facets: result.facets };
  }
  const pages = Array.from({ length: query.page }, (_, i) => i + 1);
  const results = await Promise.all(
    pages.map((page) => listProducts(toListProductsParams(query, fixed, page))),
  );
  const first = results[0]!;
  const last = results[results.length - 1]!;
  const seen = new Set<string>();
  const items = results
    .flatMap((r) => r.items)
    .filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
  return { items, total: first.total, hasMore: last.hasMore, facets: first.facets };
}

function FilterChips({
  query,
  fixed,
  basePath,
  search,
  q,
  names,
}: {
  query: ListingQuery;
  fixed: FixedFilters;
  basePath: string;
  search: boolean;
  q?: string;
  names: Map<string, string>;
}) {
  const chips: { label: string; href: string }[] = [];
  const without = (patch: Partial<ListingQuery>) =>
    buildListingHref(basePath, { ...query, ...patch, page: 1 }, { search, q });
  if (!fixed.vibe) {
    for (const v of query.vibes) {
      chips.push({ label: names.get(v) ?? v, href: without({ vibes: query.vibes.filter((x) => x !== v) }) });
    }
  }
  if (!fixed.type) {
    for (const t of query.types) {
      chips.push({ label: names.get(t) ?? t, href: without({ types: query.types.filter((x) => x !== t) }) });
    }
  }
  if (query.minRupees !== null || query.maxRupees !== null) {
    const label =
      query.minRupees !== null && query.maxRupees !== null
        ? `₹${query.minRupees} to ₹${query.maxRupees}`
        : query.minRupees !== null
          ? `From ₹${query.minRupees}`
          : `Up to ₹${query.maxRupees}`;
    chips.push({ label, href: without({ minRupees: null, maxRupees: null }) });
  }
  if (query.inStock) chips.push({ label: "In stock", href: without({ inStock: false }) });
  for (const m of query.madeIn) {
    chips.push({ label: `Made in ${m}`, href: without({ madeIn: query.madeIn.filter((x) => x !== m) }) });
  }
  if (chips.length === 0) return null;

  const clearAll = buildListingHref(
    basePath,
    { sort: query.sort },
    { search, q },
  );
  return (
    <ul aria-label="Active filters" className="mb-5 flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <li key={chip.label}>
          <Link
            href={chip.href}
            scroll={false}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-button bg-surface-2 px-4 text-sm font-semibold text-ink"
            aria-label={`Remove filter: ${chip.label}`}
          >
            {chip.label}
            <Icon name="close" className="size-4" />
          </Link>
        </li>
      ))}
      <li>
        <Link
          href={clearAll}
          scroll={false}
          className="inline-flex min-h-11 items-center px-2 text-sm font-semibold text-link underline underline-offset-4"
        >
          Clear all
        </Link>
      </li>
    </ul>
  );
}

/**
 * The filterable product listing shared by /shop, /vibes/[vibe], /types/[type] and /search.
 * Reads `searchParams`, so render it inside `<Suspense>`: the page shell around it stays static.
 */
export async function ListingSection({
  basePath,
  searchParams,
  fixed = {},
  mode = "catalog",
  kit = false,
}: ListingSectionProps) {
  const raw = await searchParams;
  const search = mode === "search";
  const known = await getKnownValues();
  const query = parseListingQuery(raw, known, { search });
  const rawQ = Array.isArray(raw.q) ? raw.q[0] : raw.q;
  const q = search ? sanitizeSearchQuery(rawQ) : undefined;

  if (search && !q) {
    return <NoResults variant="prompt" />;
  }
  // Search is never cached: mark the rest as request-time (it reads the clock and the database).
  if (search) await connection();

  const { items, total, hasMore, facets } = await load(query, fixed, search ? { q: q! } : null);
  const listingFacets = toFacets(facets);
  const filterCount = activeFilterCount(query, fixed);
  const names = new Map<string, string>([
    ...listingFacets.vibes.map((o) => [o.value, o.label] as const),
    ...listingFacets.types.map((o) => [o.value, o.label] as const),
  ]);

  // The unfiltered catalogue is empty (nothing in this collection yet), as opposed to "filters match nothing".
  const noFilters = filterCount === 0;
  const sorts: SearchSortValue[] = search ? ["relevance", ...LISTING_SORTS] : [...LISTING_SORTS];
  const sortHrefs = Object.fromEntries(
    sorts.map((sort) => [sort, buildListingHref(basePath, { ...query, sort, page: 1 }, { search, q })]),
  ) as Partial<Record<SearchSortValue, string>>;
  // A search whose query alone matches nothing has nothing to filter: no sidebar, Filters button or sort. When
  // filters cause the empty result they stay, so the visitor can clear them.
  if (search && items.length === 0 && noFilters) {
    return (
      <>
        <SearchTracker query={q!} results={total} />
        <NoResults variant="none" q={q!} />
      </>
    );
  }
  // An announced collection with nothing in it yet (3D stickers) says so, instead of an empty listing with filters.
  if (!search && items.length === 0 && noFilters && fixed.type && COMING_SOON_TYPES.includes(fixed.type)) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 pt-6 pb-4 sm:px-6">
        <ComingSoon />
      </div>
    );
  }
  const filterProps = { basePath, q, search, fixed, query, facets: listingFacets };

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-4 sm:px-6">
      {search ? <SearchTracker query={q!} results={total} /> : null}
      {/* One row, stable order (count, Filters, Sort). Below `sm` it wraps predictably: count and Filters share
          row one, Sort takes row two at full width. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3 border-b border-hairline py-4">
        <p
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1 text-base font-semibold"
          data-testid="result-count"
        >
          {total} {total === 1 ? "product" : "products"}
        </p>
        <FilterDrawer {...filterProps} activeCount={filterCount} total={total} />
        {total > 1 ? <SortSelect value={query.sort} hrefs={sortHrefs} /> : null}
      </div>

      <div className="grid gap-8 pt-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside aria-label="Filters" className="max-lg:hidden">
          <div className="sticky top-24">
            <ListingFilters {...filterProps} />
          </div>
        </aside>

        <div className="min-w-0">
          <FilterChips
            query={query}
            fixed={fixed}
            basePath={basePath}
            search={search}
            q={q}
            names={names}
          />

          {items.length > 0 ? (
            <>
              {/* Product names are h3: this keeps the outline h1 > h2 > h3 without a visible heading. */}
              <h2 className="sr-only">Products</h2>
              <ProductGrid data-testid="product-grid">
                {items.map((product, i) => (
                  <ProductGridItem key={product.id}>
                    <ProductCard
                      product={product}
                      eager={i < 4}
                      // Two columns on a phone: the first row is the LCP candidate.
                      priority={i < 2}
                      sizes={GRID_SIZES}
                      kit={kit}
                      wishlist={<WishlistHeart productId={product.id} productName={product.name} />}
                    />
                  </ProductGridItem>
                ))}
              </ProductGrid>
              <div className="mt-10 flex flex-col items-center gap-3">
                {hasMore ? (
                  <p className="text-sm text-ink-muted">
                    Showing {items.length} of {total}
                  </p>
                ) : null}
                {hasMore ? (
                  <Button asChild variant="secondary" size="lg">
                    <Link
                      href={buildListingHref(basePath, { ...query, page: query.page + 1 }, { search, q })}
                      scroll={false}
                      rel="next"
                    >
                      Load more
                    </Link>
                  </Button>
                ) : null}
              </div>
            </>
          ) : search ? (
            <NoResults variant="none" q={q!} embedded />
          ) : (
            <EmptyState
              icon={noFilters ? "package" : "filter"}
              title={noFilters ? "Nothing here yet" : "No products match these filters"}
              action={
                noFilters ? (
                  <Button asChild variant="secondary">
                    <Link href="/shop">Browse everything</Link>
                  </Button>
                ) : (
                  <Button asChild variant="secondary">
                    <Link href={buildListingHref(basePath, { sort: query.sort }, {})} scroll={false}>
                      Clear all filters
                    </Link>
                  </Button>
                )
              }
            >
              {noFilters
                ? "New things land here soon."
                : "Try removing a filter or widening the price range."}
            </EmptyState>
          )}
        </div>
      </div>
    </div>
  );
}
