/**
 * The owner-safe core of apply-catalogue.ts: content/store-values/catalogue.json -> products.
 *
 * Additive. It never deletes a product, and it leaves what the owner does in admin alone:
 *
 *   - a product in the catalogue that does not exist yet is created (variant, stock through the
 *     ledger, vibe, images) and appended to its vibe's home_featured set while that has room;
 *   - a product that exists is not touched UNLESS its catalogue entry (or one of its image files)
 *     changed since the last apply. Each applied entry is recorded in `store_values_applied`
 *     (key `catalogue-product:<slug>`, with the content that was applied), so a changed entry is
 *     compared field by field with the previous one and only the differences are written: price,
 *     weight, vibe, name / description, and the images under /products/ (photos the owner uploaded
 *     in admin are kept). Stock, GST and the featured sets are never re-applied, status only when its catalogue value changes;
 *   - a product that exists with no record yet (a database set up before records were kept) is
 *     taken as applied: the record is made and the product is not modified;
 *   - products not in the catalogue (added in admin) are left alone. `prune: true` (local use
 *     only) ARCHIVES them instead.
 *
 * Everything is checked before the first write (entries well-formed, vibes known, every image file
 * present and readable) and the whole apply runs in one transaction, so a failure leaves the
 * database exactly as it was.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { and, asc, eq, inArray, like, notInArray } from "drizzle-orm";
import { z } from "zod";

import { DIY_CHAIN_PRODUCT_SLUG } from "@/lib/diy";
import {
  featuredSlots,
  productImages,
  productTypes,
  productVibes,
  products,
  variants,
  vibes,
} from "@/server/db/schema";
import { FEATURED_MAX } from "@/server/services/admin/featured";
import { createProduct, type AdminActor } from "@/server/services/admin/products";
import { writeAudit } from "@/server/services/audit";
import type { DbClient } from "@/server/services/queries/shared";

import { hashJson, readApplied, recordApplied, sha256 } from "./applied";

const TYPE_SLUG = "charms";
const KEY_PREFIX = "catalogue-product:";
/** Catalogue images are site paths under this prefix; everything else on a product is the owner's. */
const IMAGE_URL_PREFIX = "/products/";
const VIEWS = ["themed", "plain background", "back", "side", "top", "on a string", "in hand"];

const entrySchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be lowercase letters, digits and dashes"),
    name: z.string().trim().min(1),
    descriptionMd: z.string().trim().min(1),
    vibe: z.string().min(1),
    sku: z.string().trim().min(1),
    price: z.number().int().min(0, "whole rupees, not negative"),
    stock: z.number().int().min(0),
    weightG: z.number().int().min(0),
    /** Set when the product is created (e.g. "draft" while its price is unconfirmed) and re-applied only when this value changes; admin owns it otherwise. */
    status: z.enum(["draft", "active"]).optional(),
  })
  .strict();
export type ProductEntry = z.infer<typeof entrySchema>;

export interface CatalogueOptions {
  actor: AdminActor;
  /** Folder with <slug>-cutout.png and <slug>-v3-1..7.jpg. Default: public/products. */
  imagesDir?: string;
  /** Archive (never delete) products that are not in the catalogue. Local use only. */
  prune?: boolean;
  log?: (message: string) => void;
}

export interface CatalogueResult {
  created: string[];
  /** Existing products whose entry changed and had something to write. */
  updated: string[];
  /** Existing products recorded as applied without being modified. */
  recorded: string[];
  unchanged: number;
  featured: { appended: number; skippedFull: number };
  archived: string[];
}

interface PlannedImage {
  kind: "photo" | "cutout";
  file: string;
  alt: string;
  position: number;
  /** sha256 of the file, so a replaced picture counts as a change. */
  sha: string;
}

/** What gets recorded as "applied" for a product (its hash is the hash of this). */
interface AppliedEntry extends ProductEntry {
  images: PlannedImage[];
}

/** Whole sentences of the description, as many as fit in 155 characters (always at least the first). */
function seoDescription(description: string): string {
  const sentences = description.split(/(?<=[.!?])\s+/);
  let out = sentences[0]!;
  for (const s of sentences.slice(1)) {
    if (`${out} ${s}`.length > 155) break;
    out = `${out} ${s}`;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Validation (no database)
// ---------------------------------------------------------------------------------------------
export function parseCatalogue(raw: unknown): ProductEntry[] {
  const list = (raw as { products?: unknown } | null)?.products;
  if (!Array.isArray(list)) throw new Error('catalogue.json: expected { "products": [...] }');
  const problems: string[] = [];
  const entries: ProductEntry[] = [];
  list.forEach((item, i) => {
    const parsed = entrySchema.safeParse(item);
    const slug = (item as { slug?: unknown } | null)?.slug;
    if (parsed.success) entries.push(parsed.data);
    else
      for (const issue of parsed.error.issues)
        problems.push(
          `products[${i}]${typeof slug === "string" ? ` (${slug})` : ""}.${issue.path.join(".") || "(entry)"}: ${issue.message}`,
        );
  });
  for (const field of ["slug", "sku"] as const) {
    const seen = new Set<string>();
    for (const e of entries) {
      if (seen.has(e[field])) problems.push(`${field} "${e[field]}" is used by two products`);
      seen.add(e[field]);
    }
  }
  if (problems.length) throw new Error(`catalogue.json is not valid:\n  ${problems.join("\n  ")}`);
  return entries;
}

/**
 * The image files of one entry: the cutout (required) and the photo views that exist. Reads every
 * file to hash it. Returns the missing files instead of throwing so all can be reported at once.
 */
function planImages(
  entry: ProductEntry,
  imagesDir: string,
): { images: PlannedImage[]; missing: string[] } {
  const missing: string[] = [];
  const images: PlannedImage[] = [];
  const add = (file: string, image: Omit<PlannedImage, "file" | "sha">, required: boolean) => {
    const full = path.join(imagesDir, file);
    if (!existsSync(full)) {
      if (required) missing.push(file);
      return false;
    }
    images.push({ ...image, file, sha: sha256(readFileSync(full)) });
    return true;
  };
  let position = 0;
  for (const [i, view] of VIEWS.entries()) {
    if (
      add(
        `${entry.slug}-v3-${i + 1}.jpg`,
        { kind: "photo", alt: `${entry.name} charm, ${view} view`, position },
        false,
      )
    )
      position++;
  }
  add(
    `${entry.slug}-cutout.png`,
    { kind: "cutout", alt: `${entry.name} charm on a transparent background`, position: 99 },
    true,
  );
  return { images, missing };
}

const appliedEntry = (entry: ProductEntry, images: PlannedImage[]): AppliedEntry => ({
  ...entry,
  images,
});

// ---------------------------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------------------------
export async function applyCatalogue(
  db: DbClient,
  catalogueJson: unknown,
  opts: CatalogueOptions,
): Promise<CatalogueResult> {
  const log = opts.log ?? (() => {});
  const imagesDir = opts.imagesDir ?? path.join(process.cwd(), "public/products");
  const { actor } = opts;

  // ---- 1. validate everything before touching the database --------------------------------------
  const entries = parseCatalogue(catalogueJson);
  const planned = new Map<string, AppliedEntry>();
  const missing: string[] = [];
  for (const e of entries) {
    const plan = planImages(e, imagesDir);
    missing.push(...plan.missing);
    planned.set(e.slug, appliedEntry(e, plan.images));
  }
  if (missing.length)
    throw new Error(
      `Image file(s) missing in ${imagesDir}, nothing was written:\n  ${missing.join("\n  ")}`,
    );

  const [type] = await db.select().from(productTypes).where(eq(productTypes.slug, TYPE_SLUG));
  if (!type) throw new Error(`Product type "${TYPE_SLUG}" not found`);
  const vibeRows = await db.select().from(vibes).orderBy(asc(vibes.sort));
  const vibeId = new Map(vibeRows.map((v) => [v.slug, v.id]));
  for (const e of entries)
    if (!vibeId.has(e.vibe)) throw new Error(`${e.slug}: unknown vibe "${e.vibe}"`);

  const existing = new Map(
    (
      await db
        .select({ id: products.id, slug: products.slug })
        .from(products)
        .where(
          inArray(
            products.slug,
            entries.map((e) => e.slug),
          ),
        )
    ).map((p) => [p.slug, p.id]),
  );
  const records = await readApplied(db, KEY_PREFIX);

  // ---- 2. decide what each entry needs ------------------------------------------------------------
  type Action =
    | { kind: "create"; entry: AppliedEntry }
    | { kind: "update"; entry: AppliedEntry; prev: AppliedEntry; id: string }
    | { kind: "record"; entry: AppliedEntry };
  const actions: Action[] = [];
  let unchanged = 0;
  for (const e of entries) {
    const next = planned.get(e.slug)!;
    const id = existing.get(e.slug);
    const record = records.get(`${KEY_PREFIX}${e.slug}`);
    if (!id) actions.push({ kind: "create", entry: next });
    else if (!record || !record.data) actions.push({ kind: "record", entry: next });
    else if (record.hash === hashJson(next)) unchanged++;
    else actions.push({ kind: "update", entry: next, prev: record.data as AppliedEntry, id });
  }

  // Image dimensions, read now so a corrupt file also fails before the first write.
  const sharp = (await import("sharp")).default;
  const dimensions = new Map<string, { width: number | null; height: number | null }>();
  for (const a of actions) {
    if (a.kind === "record") continue;
    if (a.kind === "update" && hashJson(a.entry.images) === hashJson(a.prev.images)) continue;
    for (const img of a.entry.images) {
      const meta = await sharp(path.join(imagesDir, img.file)).metadata();
      dimensions.set(img.file, { width: meta.width ?? null, height: meta.height ?? null });
    }
  }
  const imageRows = (productId: string, images: PlannedImage[]) =>
    images.map((img) => ({
      productId,
      kind: img.kind,
      path: `${IMAGE_URL_PREFIX}${img.file}`,
      alt: img.alt,
      width: dimensions.get(img.file)?.width ?? null,
      height: dimensions.get(img.file)?.height ?? null,
      position: img.position,
      isPlaceholder: false,
    }));
  const rankInVibe = (e: ProductEntry) =>
    entries.filter((o) => o.vibe === e.vibe).findIndex((o) => o.slug === e.slug);

  /** Writes only the fields that differ between the previous applied entry and the new one. */
  async function applyChanges(
    tx: DbClient,
    productId: string,
    prev: AppliedEntry,
    next: AppliedEntry,
    actor: AdminActor,
  ): Promise<string[]> {
    const changed: string[] = [];
    const skuMatch = and(
      eq(variants.productId, productId),
      inArray(variants.sku, [prev.sku, next.sku]),
    );

    if (prev.price !== next.price) {
      const done = await tx
        .update(variants)
        .set({ pricePaise: next.price * 100, mrpPaise: next.price * 100 })
        .where(skuMatch)
        .returning({ id: variants.id });
      if (done.length) changed.push("price");
      else log(`${next.slug}: price changed but no variant has SKU ${next.sku}; not applied`);
    }
    if (prev.weightG !== next.weightG) {
      const done = await tx
        .update(variants)
        .set({ weightG: next.weightG })
        .where(skuMatch)
        .returning({ id: variants.id });
      if (done.length) changed.push("weightG");
    }
    // Status is the owner's, except when the catalogue entry's own status changes (e.g. a draft is published).
    if ((prev.status ?? "active") !== (next.status ?? "active")) {
      await tx
        .update(products)
        .set({ status: next.status ?? "active" })
        .where(eq(products.id, productId));
      changed.push("status");
    }
    if (prev.name !== next.name || prev.descriptionMd !== next.descriptionMd) {
      await tx
        .update(products)
        .set({
          name: next.name,
          descriptionMd: next.descriptionMd,
          seoTitle: next.name,
          seoDesc: seoDescription(next.descriptionMd),
        })
        .where(eq(products.id, productId));
      changed.push("name/description");
    }
    if (prev.vibe !== next.vibe) {
      const oldVibe = vibeId.get(prev.vibe);
      if (oldVibe)
        await tx
          .delete(productVibes)
          .where(and(eq(productVibes.productId, productId), eq(productVibes.vibeId, oldVibe)));
      await tx
        .insert(productVibes)
        .values({
          productId,
          vibeId: vibeId.get(next.vibe)!,
          featuredRank: rankInVibe(next),
        })
        .onConflictDoNothing();
      changed.push("vibe");
    }
    if (hashJson(prev.images) !== hashJson(next.images)) {
      // Only the rows the catalogue put there; photos uploaded in admin are kept.
      await tx
        .delete(productImages)
        .where(
          and(eq(productImages.productId, productId), like(productImages.path, `${IMAGE_URL_PREFIX}%`)),
        );
      if (next.images.length) await tx.insert(productImages).values(imageRows(productId, next.images));
      changed.push("images");
    }
    if (prev.stock !== next.stock)
      log(`${next.slug}: stock changed in catalogue.json; stock is only set when a product is created, adjust it in admin`);
    if (prev.sku !== next.sku)
      log(`${next.slug}: SKU changed in catalogue.json; not applied, change it in admin`);

    if (changed.length) {
      await writeAudit(tx, {
        actorId: actor.id,
        action: "product.update",
        entity: "product",
        entityId: productId,
        diff: { source: "catalogue.json", fields: changed },
        ip: actor.ip,
      });
      log(`${next.slug}: updated ${changed.join(", ")}`);
    }
    return changed;
  }

  /** A product that moved to another vibe leaves the old vibe's featured row; if it was featured there, it is appended to the new one. */
  async function moveFeatured(tx: DbClient, productId: string, from: string, to: string) {
    const fromId = vibeId.get(from);
    const toId = vibeId.get(to);
    if (!fromId || !toId) return;
    const removed = await tx
      .delete(featuredSlots)
      .where(
        and(
          eq(featuredSlots.vibeId, fromId),
          eq(featuredSlots.placement, "home_featured"),
          eq(featuredSlots.productId, productId),
        ),
      )
      .returning({ id: featuredSlots.id });
    if (!removed.length) return;
    const appended = await appendFeatured(tx, toId, [productId], actor);
    if (!appended) log(`home_featured of "${to}" is full: ${productId} not added to it`);
  }

  // ---- 3. write, all or nothing -----------------------------------------------------------------
  return db.transaction(async (tx) => {
    const result: CatalogueResult = {
      created: [],
      updated: [],
      recorded: [],
      unchanged,
      featured: { appended: 0, skippedFull: 0 },
      archived: [],
    };
    /** Products to append to a vibe's home_featured set, by vibe id, in catalogue order. */
    const toFeature = new Map<string, string[]>();
    const feature = (vId: string, productId: string) =>
      toFeature.set(vId, [...(toFeature.get(vId) ?? []), productId]);

    for (const a of actions) {
      const e = a.entry;
      const key = `${KEY_PREFIX}${e.slug}`;

      if (a.kind === "record") {
        // Applied before records were kept: what is in the database is the applied state.
        result.recorded.push(e.slug);
      } else if (a.kind === "create") {
        const res = await createProduct(
          tx,
          {
            name: e.name,
            slug: e.slug,
            descriptionMd: e.descriptionMd,
            typeId: type.id,
            status: e.status ?? "active",
            isKit: false,
            seoTitle: e.name,
            seoDesc: seoDescription(e.descriptionMd),
            hsnCode: "7117",
            gstRateBp: 0,
            countryOfOrigin: "India",
            netQuantity: "1 piece",
            dimensions: null,
            manufacturerOverride: null,
            vibes: [{ vibeId: vibeId.get(e.vibe)!, featuredRank: rankInVibe(e) }],
            options: [],
            variants: [
              {
                sku: e.sku,
                title: "Default",
                optionValues: [],
                pricePaise: e.price * 100,
                mrpPaise: e.price * 100,
                weightG: e.weightG,
                lowStockThreshold: null,
                active: true,
                initialStock: e.stock,
              },
            ],
          },
          actor,
        );
        if (e.images.length) await tx.insert(productImages).values(imageRows(res.id, e.images));
        if ((e.status ?? "active") === "active") feature(vibeId.get(e.vibe)!, res.id);
        result.created.push(e.slug);
      } else {
        const changed = await applyChanges(tx, a.id, a.prev, e, actor);
        if (changed.length) result.updated.push(e.slug);
        else result.recorded.push(e.slug);
        if (changed.includes("vibe")) await moveFeatured(tx, a.id, a.prev.vibe, e.vibe);
        if (changed.includes("status") && (e.status ?? "active") === "active")
          feature(vibeId.get(e.vibe)!, a.id);
      }
      await recordApplied(tx, key, hashJson(e), e);
    }

    // Featured: append, never reorder or reset. A full set (FEATURED_MAX) is left as it is.
    for (const v of vibeRows) {
      const ids = toFeature.get(v.id) ?? [];
      if (!ids.length) continue;
      const appended = await appendFeatured(tx, v.id, ids, actor);
      result.featured.appended += appended;
      result.featured.skippedFull += ids.length - appended;
      if (appended < ids.length)
        log(
          `home_featured of "${v.slug}" is full (${FEATURED_MAX}): ${ids.length - appended} new product(s) not added to it`,
        );
    }

    if (opts.prune) result.archived = await archiveOthers(tx, entries, actor);
    return result;
  });
}

/** Adds products after the last one of a vibe's home_featured set while it has room; returns how many fit. */
async function appendFeatured(
  tx: DbClient,
  vibeId: string,
  productIds: string[],
  actor: AdminActor,
): Promise<number> {
  const set = await tx
    .select({ productId: featuredSlots.productId, rank: featuredSlots.rank })
    .from(featuredSlots)
    .where(and(eq(featuredSlots.vibeId, vibeId), eq(featuredSlots.placement, "home_featured")))
    .orderBy(asc(featuredSlots.rank), asc(featuredSlots.createdAt), asc(featuredSlots.id));
  const have = new Set(set.map((s) => s.productId));
  const add = productIds.filter((id) => !have.has(id)).slice(0, Math.max(0, FEATURED_MAX - set.length));
  if (!add.length) return 0;
  const nextRank = set.reduce((m, s) => Math.max(m, s.rank), -1) + 1;
  await tx
    .insert(featuredSlots)
    .values(
      add.map((productId, i) => ({
        vibeId,
        placement: "home_featured" as const,
        productId,
        rank: nextRank + i,
      })),
    );
  await writeAudit(tx, {
    actorId: actor.id,
    action: "featured.set",
    entity: "vibe",
    entityId: vibeId,
    diff: {
      source: "catalogue.json",
      placement: "home_featured",
      from: set.map((s) => s.productId),
      to: [...set.map((s) => s.productId), ...add],
    },
    ip: actor.ip,
  });
  return add.length;
}

/** `--prune`: archive (never delete) every product that is not in the catalogue. Also drops it from the featured sets. */
async function archiveOthers(
  tx: DbClient,
  entries: ProductEntry[],
  actor: AdminActor,
): Promise<string[]> {
  const others = await tx
    .select({ id: products.id, slug: products.slug, status: products.status })
    .from(products)
    .where(
      notInArray(products.slug, [...entries.map((e) => e.slug), DIY_CHAIN_PRODUCT_SLUG]),
    );
  const live = others.filter((p) => p.status !== "archived");
  for (const p of live) {
    await tx.update(products).set({ status: "archived" }).where(eq(products.id, p.id));
    await tx.delete(featuredSlots).where(eq(featuredSlots.productId, p.id));
    await writeAudit(tx, {
      actorId: actor.id,
      action: "product.archive",
      entity: "product",
      entityId: p.id,
      diff: { source: "catalogue.json --prune", status: { from: p.status, to: "archived" } },
      ip: actor.ip,
    });
  }
  return live.map((p) => p.slug);
}
