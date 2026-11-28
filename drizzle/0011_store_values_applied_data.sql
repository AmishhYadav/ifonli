-- Store values on deploy, part 2: besides the one row per piece (settings, catalogue, each policy), the apply scripts
-- keep one row per applied item (a setting key, a vibe / type copy, a catalogue product) with the hash AND the content
-- that was applied. They compare the content files against that record, so they write only what the files changed
-- since the last apply and never overwrite an owner's edit made in admin. Keys: "setting:<key>", "vibe-copy:<slug>",
-- "type-copy:<slug>", "catalogue-product:<slug>". Not in the drizzle schema: only the scripts in scripts/store-values use it.

ALTER TABLE "store_values_applied" ADD COLUMN IF NOT EXISTS "data" jsonb;
