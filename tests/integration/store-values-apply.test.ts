import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { and, asc, eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyCatalogue, type ProductEntry } from "../../scripts/store-values/catalogue-core";
import {
  applyCollectionCopy,
  applySettingValues,
} from "../../scripts/store-values/settings-core";
import { getDb } from "@/server/db";
import {
  adminAuditLog,
  featuredSlots,
  orderItems,
  productImages,
  productTypes,
  productVibes,
  products,
  settings,
  user,
  variants,
  vibes,
} from "@/server/db/schema";
import { FEATURED_MAX } from "@/server/services/admin/featured";
import { updateSettingAdmin } from "@/server/services/admin/settings";
import { seedMissingSettings } from "@/server/services/settings";

import { makeOrder } from "./catalog-fixture";
import { createSql } from "./helpers/db";

const sql = createSql();
afterAll(() => sql.end());

const actor = { id: "owner-1", role: "owner", ip: null };
const db = () => getDb();

// ---- images: tiny real files in a temp folder -----------------------------------------------------
let imagesDir: string;
beforeAll(() => {
  imagesDir = mkdtempSync(path.join(tmpdir(), "ifonli-catalogue-"));
});
afterAll(() => rmSync(imagesDir, { recursive: true, force: true }));

const png = (color: string) =>
  sharp({ create: { width: 4, height: 3, channels: 3, background: color } })
    .png()
    .toBuffer();
const jpg = (color: string) =>
  sharp({ create: { width: 4, height: 3, channels: 3, background: color } })
    .jpeg()
    .toBuffer();

/** cutout + the photo views given (default: views 1 and 2). */
async function writeImages(slug: string, views: number[] = [1, 2], color = "#ff0000") {
  writeFileSync(path.join(imagesDir, `${slug}-cutout.png`), await png(color));
  for (const v of views) writeFileSync(path.join(imagesDir, `${slug}-v3-${v}.jpg`), await jpg(color));
}

const entry = (n: number, over: Partial<ProductEntry> = {}): ProductEntry => ({
  slug: `charm-${n}`,
  name: `Charm ${n}`,
  descriptionMd: `Charm number ${n}. A second sentence.`,
  vibe: "cute",
  sku: `IFO-CH-${n}`,
  price: 49,
  stock: 10,
  weightG: 10,
  ...over,
});

async function world(entries: ProductEntry[]) {
  await db()
    .insert(user)
    .values({ id: "owner-1", name: "Owner", email: "owner@example.com", role: "owner" });
  await db()
    .insert(vibes)
    .values([
      { slug: "cute", name: "Mochi", sort: 1 },
      { slug: "funky", name: "Chaos Cabinet", sort: 2 },
      { slug: "bold", name: "Unapologetic", sort: 3 },
      { slug: "gothic", name: "After the Dark", sort: 4 },
    ]);
  await db().insert(productTypes).values({ slug: "charms", name: "Charms" });
  for (const e of entries) await writeImages(e.slug);
}

const run = (entries: ProductEntry[], over: { prune?: boolean } = {}) =>
  applyCatalogue(db(), { products: entries }, { actor, imagesDir, ...over });

const bySlug = async (slug: string) => {
  const [p] = await db().select().from(products).where(eq(products.slug, slug));
  return p;
};
const variantOf = async (slug: string) => {
  const p = (await bySlug(slug))!;
  const [v] = await db().select().from(variants).where(eq(variants.productId, p.id));
  return v!;
};
const featuredOf = async (vibeSlug: string) => {
  const rows = await db()
    .select({ slug: products.slug })
    .from(featuredSlots)
    .innerJoin(vibes, eq(featuredSlots.vibeId, vibes.id))
    .innerJoin(products, eq(featuredSlots.productId, products.id))
    .where(and(eq(vibes.slug, vibeSlug), eq(featuredSlots.placement, "home_featured")))
    .orderBy(asc(featuredSlots.rank));
  return rows.map((r) => r.slug);
};
const imagesOf = async (slug: string) => {
  const p = (await bySlug(slug))!;
  return db().select().from(productImages).where(eq(productImages.productId, p.id));
};
const auditCount = async () => (await db().select().from(adminAuditLog)).length;

describe("catalogue apply", () => {
  it("creates every product with stock, images and a featured slot, then a second run changes nothing", async () => {
    const entries = [1, 2, 3].map((n) => entry(n));
    await world(entries);

    const first = await run(entries);
    expect(first.created).toEqual(["charm-1", "charm-2", "charm-3"]);
    expect(first.featured.appended).toBe(3);
    const v = await variantOf("charm-1");
    expect(v).toMatchObject({ pricePaise: 4900, mrpPaise: 4900, stockOnHand: 10, weightG: 10 });
    const imgs = await imagesOf("charm-1");
    expect(imgs.map((i) => [i.kind, i.path, i.position]).sort()).toEqual([
      ["cutout", "/products/charm-1-cutout.png", 99],
      ["photo", "/products/charm-1-v3-1.jpg", 0],
      ["photo", "/products/charm-1-v3-2.jpg", 1],
    ]);
    expect(imgs[0]).toMatchObject({ width: 4, height: 3, isPlaceholder: false });
    expect(await featuredOf("cute")).toEqual(["charm-1", "charm-2", "charm-3"]);

    const audits = await auditCount();
    const second = await run(entries);
    expect(second).toMatchObject({ created: [], updated: [], recorded: [], unchanged: 3 });
    expect(await auditCount()).toBe(audits);
    expect(await featuredOf("cute")).toEqual(["charm-1", "charm-2", "charm-3"]);
  });

  it("keeps a product the owner added in admin (never deletes, never archives)", async () => {
    const entries = [entry(1)];
    await world(entries);
    await run(entries);
    const [type] = await db().select().from(productTypes);
    const [added] = await db()
      .insert(products)
      .values({ slug: "owner-made", name: "Owner made", typeId: type!.id, status: "active" })
      .returning();
    await db().insert(variants).values({ productId: added!.id, sku: "OWN-1", pricePaise: 100, mrpPaise: 100, stockOnHand: 3 });

    await run([entry(1, { price: 59 })]);

    const after = await bySlug("owner-made");
    expect(after?.status).toBe("active");
    expect((await variantOf("owner-made")).stockOnHand).toBe(3);
  });

  it("does not apply an unrelated catalogue edit over the owner's price, GST, stock, vibes, images and featured set", async () => {
    const entries = [entry(1), entry(2)];
    await world(entries);
    await run(entries);

    // The owner edits charm-1 in admin.
    const p1 = (await bySlug("charm-1"))!;
    await db().update(variants).set({ pricePaise: 3000, mrpPaise: 5000, stockOnHand: 77 }).where(eq(variants.productId, p1.id));
    await db().update(products).set({ gstRateBp: 300, name: "Renamed in admin" }).where(eq(products.id, p1.id));
    await db().insert(productImages).values({ productId: p1.id, kind: "photo", path: "https://cdn.example/uploaded.jpg", alt: "uploaded", position: 5 });
    const [gothic] = await db().select().from(vibes).where(eq(vibes.slug, "gothic"));
    await db().insert(productVibes).values({ productId: p1.id, vibeId: gothic!.id, featuredRank: 0 });
    // ... reverses the featured order and unfeatures charm-2.
    const [cute] = await db().select().from(vibes).where(eq(vibes.slug, "cute"));
    await db().delete(featuredSlots).where(eq(featuredSlots.vibeId, cute!.id));
    await db().insert(featuredSlots).values({ vibeId: cute!.id, placement: "home_featured", productId: p1.id, rank: 0 });

    // An unrelated edit: charm-2's price changes in catalogue.json.
    const result = await run([entry(1), entry(2, { price: 79 })]);
    expect(result.updated).toEqual(["charm-2"]);

    expect(await variantOf("charm-1")).toMatchObject({ pricePaise: 3000, mrpPaise: 5000, stockOnHand: 77 });
    expect(await bySlug("charm-1")).toMatchObject({ gstRateBp: 300, name: "Renamed in admin" });
    expect((await imagesOf("charm-1")).map((i) => i.path)).toContain("https://cdn.example/uploaded.jpg");
    const vibeRows = await db().select().from(productVibes).where(eq(productVibes.productId, p1.id));
    expect(vibeRows).toHaveLength(2);
    expect(await featuredOf("cute")).toEqual(["charm-1"]);
    expect((await variantOf("charm-2")).pricePaise).toBe(7900);
  });

  it("applies a changed catalogue price, weight, description and images, and keeps the rest", async () => {
    const entries = [entry(1)];
    await world(entries);
    await run(entries);
    const p1 = (await bySlug("charm-1"))!;
    await db().update(variants).set({ stockOnHand: 41 }).where(eq(variants.productId, p1.id));
    await db().update(products).set({ gstRateBp: 300 }).where(eq(products.id, p1.id));
    await db().insert(productImages).values({ productId: p1.id, kind: "photo", path: "https://cdn.example/uploaded.jpg", alt: "uploaded", position: 5 });

    // price, weight, text, a replaced picture and a new view
    await writeImages("charm-1", [1, 2, 3], "#00ff00");
    const result = await run([
      entry(1, { price: 59, weightG: 12, descriptionMd: "New words. Second.", stock: 99 }),
    ]);
    expect(result.updated).toEqual(["charm-1"]);

    expect(await variantOf("charm-1")).toMatchObject({
      pricePaise: 5900,
      mrpPaise: 5900,
      weightG: 12,
      stockOnHand: 41, // stock is never re-applied
    });
    expect(await bySlug("charm-1")).toMatchObject({
      descriptionMd: "New words. Second.",
      seoDesc: "New words. Second.",
      gstRateBp: 300,
    });
    const imgs = await imagesOf("charm-1");
    expect(imgs.map((i) => i.path).sort()).toEqual([
      "/products/charm-1-cutout.png",
      "/products/charm-1-v3-1.jpg",
      "/products/charm-1-v3-2.jpg",
      "/products/charm-1-v3-3.jpg",
      "https://cdn.example/uploaded.jpg",
    ]);

    // and it is now the applied state
    expect(await run([entry(1, { price: 59, weightG: 12, descriptionMd: "New words. Second.", stock: 99 })])).toMatchObject({
      updated: [],
      unchanged: 1,
    });
  });

  it("creates a new catalogue product and appends it to the featured set without reordering it", async () => {
    const entries = [entry(1), entry(2)];
    await world(entries);
    await run(entries);
    // The owner puts charm-2 first.
    const [cute] = await db().select().from(vibes).where(eq(vibes.slug, "cute"));
    const p1 = (await bySlug("charm-1"))!;
    const p2 = (await bySlug("charm-2"))!;
    await db().delete(featuredSlots).where(eq(featuredSlots.vibeId, cute!.id));
    await db().insert(featuredSlots).values([
      { vibeId: cute!.id, placement: "home_featured", productId: p2.id, rank: 0 },
      { vibeId: cute!.id, placement: "home_featured", productId: p1.id, rank: 1 },
    ]);
    await db().update(products).set({ status: "archived" }).where(eq(products.id, p1.id)); // archived but still in the set

    const more = [entry(1), entry(2), entry(3), entry(4, { vibe: "gothic" })];
    await writeImages("charm-3");
    await writeImages("charm-4");
    const result = await run(more);

    expect(result.created).toEqual(["charm-3", "charm-4"]);
    expect(await featuredOf("cute")).toEqual(["charm-2", "charm-1", "charm-3"]);
    expect(await featuredOf("gothic")).toEqual(["charm-4"]);
  });

  it(`does not grow a full featured set past ${FEATURED_MAX} and still creates the product`, async () => {
    const first = Array.from({ length: FEATURED_MAX }, (_, i) => entry(i + 1, { vibe: "bold" }));
    await world(first);
    await run(first);
    expect(await featuredOf("bold")).toHaveLength(FEATURED_MAX);

    const extra = entry(FEATURED_MAX + 1, { vibe: "bold" });
    await writeImages(extra.slug);
    const logs: string[] = [];
    const result = await applyCatalogue(db(), { products: [...first, extra] }, { actor, imagesDir, log: (m) => logs.push(m) });
    expect(result.created).toEqual([extra.slug]);
    expect(result.featured).toEqual({ appended: 0, skippedFull: 1 });
    expect(await featuredOf("bold")).toHaveLength(FEATURED_MAX);
    expect(logs.join("\n")).toMatch(/full/);
    expect(await bySlug(extra.slug)).toBeDefined();
  });

  it("takes an existing database as applied on the first run: records it without modifying anything", async () => {
    const entries = [entry(1)];
    await world(entries);
    await run(entries);
    await sql`DELETE FROM store_values_applied`; // a database from before the records were kept
    const p1 = (await bySlug("charm-1"))!;
    await db().update(variants).set({ pricePaise: 3000, mrpPaise: 3000 }).where(eq(variants.productId, p1.id));
    await db().delete(productImages).where(eq(productImages.productId, p1.id));
    const audits = await auditCount();

    const result = await run([entry(1, { price: 99 })]);
    expect(result).toMatchObject({ created: [], updated: [], recorded: ["charm-1"] });
    expect((await variantOf("charm-1")).pricePaise).toBe(3000);
    expect(await imagesOf("charm-1")).toHaveLength(0);
    expect(await auditCount()).toBe(audits);
    expect((await run([entry(1, { price: 99 })])).unchanged).toBe(1);
  });

  it("never deletes a product that has an order, in or out of the catalogue", async () => {
    const entries = [entry(1), entry(2)];
    await world(entries);
    await run(entries);
    const p1 = (await bySlug("charm-1"))!;
    const v1 = await variantOf("charm-1");
    const order = await makeOrder();
    await db().insert(orderItems).values({
      orderId: order.id,
      variantId: v1.id,
      productId: p1.id,
      productName: "Charm 1",
      variantTitle: "Default",
      sku: v1.sku,
      unitPricePaise: 4900,
      mrpPaise: 4900,
      qty: 1,
      lineTotalPaise: 4900,
    });

    // charm-1 leaves the catalogue file: nothing happens to it ...
    await run([entry(2)]);
    expect(await bySlug("charm-1")).toBeDefined();
    expect(await featuredOf("cute")).toContain("charm-1");
    // ... and --prune archives it instead of deleting it (and the run still succeeds).
    const pruned = await run([entry(2)], { prune: true });
    expect(pruned.archived).toEqual(["charm-1"]);
    expect((await bySlug("charm-1"))?.status).toBe("archived");
    expect(await featuredOf("cute")).not.toContain("charm-1");
    expect((await bySlug("charm-2"))?.status).toBe("active");
    expect(await db().select().from(orderItems)).toHaveLength(1);
  });

  it("aborts before any write when an image file is missing", async () => {
    const entries = [entry(1), entry(2)];
    await world(entries);
    await run([entry(1)]);
    const before = {
      products: (await db().select().from(products)).length,
      audits: await auditCount(),
      records: (await sql`SELECT count(*)::int AS n FROM store_values_applied`)[0]!.n,
    };
    unlinkSync(path.join(imagesDir, "charm-2-cutout.png"));
    await expect(run([entry(1, { price: 99 }), entry(2)])).rejects.toThrow(/charm-2-cutout\.png/);

    expect((await db().select().from(products)).length).toBe(before.products);
    expect(await auditCount()).toBe(before.audits);
    expect((await sql`SELECT count(*)::int AS n FROM store_values_applied`)[0]!.n).toBe(before.records);
    expect((await variantOf("charm-1")).pricePaise).toBe(4900);
  });

  it("rolls everything back when a write fails midway", async () => {
    const entries = [entry(1), entry(2, { sku: "IFO-CH-1" })]; // 2nd product's SKU is taken by the 1st
    await world(entries);
    // parseCatalogue rejects duplicate SKUs up front ...
    await expect(run(entries)).rejects.toThrow(/sku "IFO-CH-1" is used by two products/);
    // ... and a clash with a SKU the owner already uses fails inside the transaction, undoing the first create.
    const [type] = await db().select().from(productTypes);
    const [other] = await db().insert(products).values({ slug: "owner-made", name: "Owner made", typeId: type!.id }).returning();
    await db().insert(variants).values({ productId: other!.id, sku: "IFO-CH-2", pricePaise: 1, mrpPaise: 1 });
    await expect(run([entry(1), entry(2)])).rejects.toThrow(/SKU/);
    expect(await bySlug("charm-1")).toBeUndefined();
    expect((await sql`SELECT count(*)::int AS n FROM store_values_applied`)[0]!.n).toBe(0);
  });

  it("rejects a malformed entry with every problem listed", async () => {
    await world([]);
    const bad = { ...entry(1), price: -1, slug: "Bad Slug" };
    await expect(applyCatalogue(db(), { products: [bad, { ...entry(2), typo: 1 }] }, { actor, imagesDir })).rejects.toThrow(
      /products\[0\].*slug[\s\S]*products\[0\].*price[\s\S]*products\[1\].*Unrecognized key/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("settings and collections apply", () => {
  const values = { cod_enabled: true, cod_fee: 4000, free_threshold: 19900, admin_alert_emails: ["a@ifonli.in"] };

  async function settingsWorld() {
    await db()
      .insert(user)
      .values({ id: "owner-1", name: "Owner", email: "owner@example.com", role: "owner" });
    await seedMissingSettings();
  }
  const valueOf = async (key: string) =>
    (await db().select().from(settings).where(eq(settings.key, key)))[0]!;

  it("fills placeholders from the file, and a second run writes nothing", async () => {
    await settingsWorld();
    const first = await applySettingValues(db(), values, actor);
    expect(first).toMatchObject({ failures: 0, written: 4, kept: 0 });
    expect((await valueOf("cod_fee")).value).toBe(4000);
    expect((await valueOf("cod_fee")).isPlaceholder).toBe(false);
    const audits = await auditCount();
    expect(await applySettingValues(db(), values, actor)).toMatchObject({ written: 0, unchanged: 4 });
    expect(await auditCount()).toBe(audits);
  });

  it("keeps a value the owner changed in admin when an unrelated key changes in the file", async () => {
    await settingsWorld();
    await applySettingValues(db(), values, actor);
    // The owner turns COD off, changes the fee and the alert addresses in admin.
    await updateSettingAdmin(db(), "cod_enabled", false, actor);
    await updateSettingAdmin(db(), "cod_fee", 6000, actor);
    await updateSettingAdmin(db(), "admin_alert_emails", ["owner@ifonli.in"], actor);

    // settings.json changes for one other key only.
    const result = await applySettingValues(db(), { ...values, free_threshold: 24900 }, actor);
    expect(result).toMatchObject({ failures: 0, written: 1, kept: 3 });
    expect((await valueOf("free_threshold")).value).toBe(24900);
    expect((await valueOf("cod_enabled")).value).toBe(false);
    expect((await valueOf("cod_fee")).value).toBe(6000);
    expect((await valueOf("admin_alert_emails")).value).toEqual(["owner@ifonli.in"]);
  });

  it("applies a key whose value changed in the file, even over an admin edit of that key", async () => {
    await settingsWorld();
    await applySettingValues(db(), values, actor);
    await updateSettingAdmin(db(), "cod_fee", 6000, actor);
    const result = await applySettingValues(db(), { ...values, cod_fee: 5000 }, actor);
    expect(result.written).toBe(1);
    expect((await valueOf("cod_fee")).value).toBe(5000);
  });

  it("with no record of an earlier apply, keeps the database value and records the file", async () => {
    await settingsWorld();
    await updateSettingAdmin(db(), "cod_fee", 6000, actor); // set by hand, before records existed
    const first = await applySettingValues(db(), values, actor);
    expect(first.kept).toBe(1);
    expect((await valueOf("cod_fee")).value).toBe(6000);
    // The next file change to another key leaves it alone too.
    await applySettingValues(db(), { ...values, free_threshold: 1 }, actor);
    expect((await valueOf("cod_fee")).value).toBe(6000);
  });

  it("reports an unknown key and a value the registry rejects", async () => {
    await settingsWorld();
    const logs: string[] = [];
    const result = await applySettingValues(db(), { nope: 1, cod_fee: -5 }, actor, (s, m) => logs.push(`${s} ${m}`));
    expect(result.failures).toBe(2);
    expect(logs.join("\n")).toMatch(/UNKNOWN key.*nope[\s\S]*FAILED cod_fee/);
  });

  it("collections: fills placeholder copy, then leaves an admin-edited copy alone", async () => {
    await settingsWorld();
    await db().insert(vibes).values({ slug: "cute", name: "Mochi", sort: 1, description: "PLACEHOLDER copy", heroCopy: "PLACEHOLDER" });
    await db().insert(productTypes).values({ slug: "charms", name: "Charms", definition: "PLACEHOLDER" });
    const copy = (mochi: string, def = "Charms are small.") => ({
      vibes: { cute: { name: "Mochi", description: mochi, heroCopy: "Soft.", seoTitle: "Mochi", seoDesc: "Mochi charms" } },
      types: { charms: { name: "Charms", definition: def, seoTitle: "Charms", seoDesc: "Charms" } },
    });
    expect(await applyCollectionCopy(db(), copy("Soft things."), actor)).toMatchObject({ written: 2, failures: 0 });

    // The owner rewrites the Mochi description; only the types copy changes in the file.
    await db().update(vibes).set({ description: "Owner words." }).where(eq(vibes.slug, "cute"));
    const result = await applyCollectionCopy(db(), copy("Soft things.", "Charms, new text."), actor);
    expect(result).toMatchObject({ written: 1, kept: 1, failures: 0 });
    expect((await db().select().from(vibes))[0]!.description).toBe("Owner words.");
    expect((await db().select().from(productTypes))[0]!.definition).toBe("Charms, new text.");
  });
});
