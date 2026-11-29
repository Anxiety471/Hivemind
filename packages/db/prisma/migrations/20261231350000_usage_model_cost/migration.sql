-- Model-priced cost per call (additive: the previous release ignores both columns).
ALTER TABLE usage_records ADD COLUMN "modelCostUsd" DOUBLE PRECISION, ADD COLUMN "modelPricingVersion" TEXT;
