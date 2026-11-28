/**
 * Applies content/faq.json to the `faqs` table so a change to the file reaches production. (The seed,
 * `scripts/seed-content.ts`, only ever inserts missing questions, so an edited answer in the file never
 * got past the database it was first seeded into.) Idempotent, additive and owner-safe:
 *
 *   - a question (matched on category + question) that is not in the database is inserted, published;
 *   - an existing question is rewritten from the file only when the file's entry changed since the last
 *     apply (record `faq:<category>|<question>` in `store_values_applied`, with the entry that was
 *     applied), or when it has no record yet and its answer differs from the file (a database set up
 *     before records were kept: this is what fixes an answer that went stale). An admin edit therefore
 *     survives every run in which the file's entry did not change. The position is rewritten only when
 *     the file's position changed; `published` is never touched for a question that stays in the file;
 *   - nothing is deleted. A question that left the file is UNPUBLISHED when it was applied from this
 *     file before (its record is dropped) or is one of RETIRED_QUESTIONS below (questions earlier
 *     versions of faq.json had, which were reworded or removed and are still live in production).
 *     FAQs the owner wrote in admin are never touched.
 *
 * The deploy runs it as the `faq` piece of store-values-on-deploy.mjs, only when faq.json (or this
 * script / applied.ts) changed. After applying it checks that every published answer renders with no
 * unresolved or placeholder token (such an answer is hidden from /help in production) and prints a
 * warning if one does; only `--check` exits non-zero for it, so a hidden answer never stops a deploy.
 *
 *   pnpm exec tsx --conditions=react-server scripts/store-values/apply-faq.ts [--check] [--allow-remote]
 *
 *   --check   change nothing: report what would be inserted / updated / unpublished, then run the render check
 *
 * Next's cache tags cannot be expired from outside the Next process: the storefront shows the new
 * answers once its cache lapses (or after the new deployment starts).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { config } from "dotenv";

import { requireLocalOrAllowRemote } from "../db-guard";

config({ path: ".env.local" });
config();

const OWNER_EMAIL = "owner@ifonli.local";
const KEY_PREFIX = "faq:";

/** Questions earlier versions of content/faq.json had (git history) that are no longer in it. */
const RETIRED_QUESTIONS: readonly { category: string; question: string }[] = [
  { category: "orders", question: "How do I contact support?" },
  { category: "orders", question: "How do I delete my account or my data?" },
  { category: "payment", question: "Do the prices include GST?" },
  { category: "payment", question: "My coupon code is not working. Why?" },
  { category: "payment", question: "Why does my cart show a hold on items while I pay?" },
  { category: "product", question: "Can I save products without an account?" },
  { category: "product", question: "What are Hippers?" },
  { category: "product", question: "What are the sizes and materials?" },
  { category: "product", question: "What are vibes?" },
  { category: "product", question: "What does the hand button do?" },
  { category: "product", question: "What is in a DIY kit?" },
  { category: "product", question: "Will the colours look exactly like the photos?" },
];

const log = (msg: string) => console.log(`[faq] ${msg}`);

type Applied = { answerMd: string; position: number };

async function main() {
  const checkOnly = process.argv.includes("--check");
  if (!checkOnly) requireLocalOrAllowRemote("apply-faq", "rewrite FAQ answers");

  const { and, eq, sql } = await import("drizzle-orm");
  const { getDb } = await import("../../src/server/db");
  const schema = await import("../../src/server/db/schema");
  const { parseFaqFile } = await import("../../src/server/content/seed");
  const { faqInputSchema } = await import("../../src/server/services/admin/faq");
  const { writeAudit } = await import("../../src/server/services/audit");
  const { hashJson, readApplied, recordApplied } = await import("./applied");
  const db = getDb();

  const items = parseFaqFile(
    await readFile(path.resolve(process.cwd(), "content/faq.json"), "utf8"),
  );
  const keyOf = (i: { category: string; question: string }) =>
    `${KEY_PREFIX}${i.category}|${i.question}`;
  const seen = new Set<string>();
  for (const item of items) {
    const parsed = faqInputSchema.safeParse({ ...item, published: true });
    if (!parsed.success) {
      throw new Error(
        `faq.json "${item.question}": ${parsed.error.issues[0]?.message ?? "invalid"}`,
      );
    }
    if (seen.has(keyOf(item))) throw new Error(`faq.json: duplicate question "${item.question}"`);
    seen.add(keyOf(item));
  }

  let failures = 0;
  const counts = { inserted: 0, updated: 0, unchanged: 0, unpublished: 0 };

  if (!checkOnly) {
    const [owner] = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, OWNER_EMAIL))
      .limit(1);
    if (!owner) throw new Error(`Staff account ${OWNER_EMAIL} not found. Run pnpm db:seed first.`);
    const actorId = owner.id;
    await db.transaction(async (tx) => {
      const applied = await readApplied(tx, KEY_PREFIX);

      for (const item of items) {
        const key = keyOf(item);
        const hash = hashJson({ answerMd: item.answerMd, position: item.position });
        const rec = applied.get(key);
        const prev = (rec?.data ?? null) as Applied | null;
        const [row] = await tx
          .select()
          .from(schema.faqs)
          .where(
            and(eq(schema.faqs.category, item.category), eq(schema.faqs.question, item.question)),
          )
          .limit(1);

        if (!row) {
          const [created] = await tx
            .insert(schema.faqs)
            .values({ ...item, published: true })
            .returning({ id: schema.faqs.id });
          await writeAudit(tx, {
            actorId,
            action: "faq.apply",
            entity: "faq",
            entityId: created!.id,
            diff: { question: item.question, change: "inserted from content/faq.json" },
            ip: null,
          });
          counts.inserted++;
          log(`inserted: ${item.question}`);
        } else if (rec && rec.hash === hash) {
          counts.unchanged++;
          continue; // the file's entry did not change since the last apply: leave admin edits alone
        } else {
          const set: { answerMd?: string; position?: number } = {};
          if (row.answerMd !== item.answerMd && (!prev || prev.answerMd !== item.answerMd)) {
            set.answerMd = item.answerMd;
          }
          if (prev && prev.position !== item.position && row.position !== item.position) {
            set.position = item.position;
          }
          if (Object.keys(set).length === 0) {
            counts.unchanged++;
          } else {
            await tx.update(schema.faqs).set(set).where(eq(schema.faqs.id, row.id));
            await writeAudit(tx, {
              actorId,
              action: "faq.apply",
              entity: "faq",
              entityId: row.id,
              diff: {
                question: item.question,
                change: `updated from content/faq.json: ${Object.keys(set).join(", ")}`,
              },
              ip: null,
            });
            counts.updated++;
            log(`updated (${Object.keys(set).join(", ")}): ${item.question}`);
          }
        }
        await recordApplied(tx, key, hash, { answerMd: item.answerMd, position: item.position });
      }

      // Questions that left the file: unpublish (never delete), then forget the record.
      const retired = [
        ...RETIRED_QUESTIONS.filter((r) => !seen.has(keyOf(r))),
        ...[...applied.keys()]
          .filter((k) => !seen.has(k))
          .map((k) => {
            const [category, ...q] = k.slice(KEY_PREFIX.length).split("|");
            return { category: category!, question: q.join("|") };
          }),
      ];
      for (const r of retired) {
        const rows = await tx
          .select({ id: schema.faqs.id, published: schema.faqs.published })
          .from(schema.faqs)
          .where(
            and(
              eq(schema.faqs.category, r.category as (typeof schema.faqs.$inferSelect)["category"]),
              eq(schema.faqs.question, r.question),
            ),
          );
        for (const row of rows) {
          if (!row.published) continue;
          await tx.update(schema.faqs).set({ published: false }).where(eq(schema.faqs.id, row.id));
          await writeAudit(tx, {
            actorId,
            action: "faq.apply",
            entity: "faq",
            entityId: row.id,
            diff: { question: r.question, change: "unpublished: no longer in content/faq.json" },
            ip: null,
          });
          counts.unpublished++;
          log(`unpublished (left the file): ${r.question}`);
        }
        await tx.execute(sql`DELETE FROM "store_values_applied" WHERE "key" = ${keyOf(r)}`);
      }
    });
    log(
      `${counts.inserted} inserted, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.unpublished} unpublished.`,
    );
  }

  // Check: every published answer must render cleanly, or /help hides it in production.
  const { loadTemplateContext } = await import("../../src/server/content/policies");
  const { renderTemplate } = await import("../../src/server/content/render-template");
  const ctx = await loadTemplateContext(db);
  const rows = await db.select().from(schema.faqs).where(eq(schema.faqs.published, true));
  const stale = checkOnly
    ? items.filter((i) => {
        const row = rows.find((r) => r.category === i.category && r.question === i.question);
        return !row || row.answerMd !== i.answerMd;
      })
    : [];
  console.log("\n=== FAQ ===");
  for (const row of rows) {
    const problems = renderTemplate(row.answerMd, ctx).problems;
    if (problems.length > 0) {
      failures++;
      console.log(
        `FAIL hidden on /help: "${row.question}": ${problems.map((p) => p.token).join(", ")}`,
      );
    }
  }
  if (checkOnly && stale.length > 0) {
    console.log(
      `NOTE ${stale.length} question(s) differ from content/faq.json (the next deploy applies them):`,
    );
    for (const s of stale) console.log(`  - ${s.question}`);
  }
  console.log(
    failures === 0 ? `OK  ${rows.length} published answers render with no unresolved token` : "",
  );

  if (failures > 0) {
    // A hidden answer is a content warning (the settings check treats it the same way), not a reason to fail a
    // production deploy: the answers were already applied above. Only `--check` exits non-zero.
    console.error(
      `\n${failures} problem(s) found${checkOnly ? "." : " (warning: those answers stay hidden on /help)."}`,
    );
    if (checkOnly) process.exit(1);
  }
  console.log("\nDone.");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
