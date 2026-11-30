-- Auto-review checker probabilities per effect (additive: the previous release ignores the column).
ALTER TABLE external_effects ADD COLUMN "reviewScores" JSONB;
