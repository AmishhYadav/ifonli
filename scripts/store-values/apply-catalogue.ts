/**
 * Applies content/store-values/catalogue.json (from Charm_Product_Catalogue_Updated.docx and the later
 * catalogue docs) to the database. ADDITIVE and owner-safe: it creates the products that do not exist
 * yet and never deletes anything. What it does, per product, is described in catalogue-core.ts:
 *
 *   - missing product: created (variant, stock, vibe, images), appended to its vibe's home_featured set;
 *   - existing product: left alone, unless its catalogue entry or image files changed since the last
 *     apply (recorded per product in store_values_applied); then only the changed fields are written
 *     (price, weight, vibe, name / description, the images under /products/). Stock, GST, status and
 *     the featured sets are never re-applied, so the owner's edits in admin survive every run;
 *   - products that are not in the catalogue (added in admin) are not touched.
 * The first run on a database that already holds the catalogue only records it. The whole apply is one
 * transaction, checked beforehand (entries, vibes, every image file), so a failure changes nothing.
 *
 *   pnpm exec tsx --conditions=react-server scripts/store-values/apply-catalogue.ts [--prune] [--allow-remote]
 *
 *   --prune          local use only, never run by the deploy: ARCHIVES the products that are not in the
 *                    catalogue (e.g. the placeholder products of `db:seed-products`); refused for any
 *                    database that is not on this machine
 *   --allow-remote   required for any database that is not on this machine
 *
 * Products go through createProduct (acting as owner@ifonli.local), stock through the ledger. Images are
 * the files in public/products/ (<slug>-cutout.png and <slug>-v3-1..7.jpg: themed, plain, back, side, top,
 * on a string, in hand; only the views that exist), stored as site paths.
 * Next's "use cache" entries cannot be expired from a script: restart `next dev` to see the change.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { config } from "dotenv";

import { isLocalDatabase, requireLocalOrAllowRemote } from "../db-guard";

config({ path: ".env.local" });
config();

const OWNER_EMAIL = "owner@ifonli.local";
const prune = process.argv.includes("--prune");

requireLocalOrAllowRemote("apply-catalogue", "create the products of the catalogue");
if (prune && !isLocalDatabase()) {
  console.error("apply-catalogue: --prune is for local databases only; it is never run on a remote one.");
  process.exit(1);
}

async function main() {
  const catalogue: unknown = JSON.parse(
    readFileSync(path.join(process.cwd(), "content/store-values/catalogue.json"), "utf8"),
  );

  const { eq } = await import("drizzle-orm");
  const { getDb } = await import("../../src/server/db");
  const { user } = await import("../../src/server/db/schema");
  const { applyCatalogue } = await import("./catalogue-core");
  const db = getDb();

  const [owner] = await db
    .select({ id: user.id, role: user.role })
    .from(user)
    .where(eq(user.email, OWNER_EMAIL));
  if (!owner)
    throw new Error(`Staff account ${OWNER_EMAIL} not found. Run scripts/create-admin.ts first.`);

  const r = await applyCatalogue(db, catalogue, {
    actor: { id: owner.id, role: owner.role, ip: null },
    prune,
    log: (m) => console.log(m),
  });

  console.log(
    `created ${r.created.length}, updated ${r.updated.length}, recorded without changes ${r.recorded.length}, unchanged ${r.unchanged}`,
  );
  if (r.created.length) console.log(`  new: ${r.created.join(", ")}`);
  if (r.updated.length) console.log(`  updated: ${r.updated.join(", ")}`);
  console.log(`home_featured: ${r.featured.appended} appended, ${r.featured.skippedFull} skipped (set full)`);
  if (prune) console.log(`archived ${r.archived.length} product(s) not in the catalogue: ${r.archived.join(", ")}`);

  const { products, variants } = await import("../../src/server/db/schema");
  const total = await db.select({ id: products.id }).from(products);
  const skus = await db.select({ sku: variants.sku }).from(variants);
  console.log(`done: ${total.length} products, ${skus.length} variants`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => process.exit(process.exitCode ?? 0));
