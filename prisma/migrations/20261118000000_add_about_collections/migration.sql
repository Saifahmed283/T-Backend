-- The About/Who-we-are section is now editor-managed: people, testimonials,
-- awards and client references live in the generic content workspace alongside
-- partners and initiatives. One ContentItem table serves every collection, so
-- only the enum needs extending — no new tables or columns.
ALTER TYPE "ContentKind" ADD VALUE IF NOT EXISTS 'TEAM';
ALTER TYPE "ContentKind" ADD VALUE IF NOT EXISTS 'TESTIMONIAL';
ALTER TYPE "ContentKind" ADD VALUE IF NOT EXISTS 'AWARD';
ALTER TYPE "ContentKind" ADD VALUE IF NOT EXISTS 'CLIENT';
