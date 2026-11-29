-- Needs-you verdict per ticket (additive: the previous release ignores the column).
ALTER TABLE tickets ADD COLUMN "attentionTriage" JSONB;
