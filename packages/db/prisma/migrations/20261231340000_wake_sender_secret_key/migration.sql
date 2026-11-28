-- One sender token per bot (TASK-482). A mint rotates by deleting the older row in the same
-- transaction; this index turns a mint that forgets into a constraint error instead of a second
-- live credential that the wake edge and the run environment may disagree about.
--
-- Partial, because other kinds hold several rows on purpose (webhook 15, model 7, mcp 5 when this
-- was written) and a blanket unique index would be refused by the data already there.
-- Keyed on (userId, kind) rather than (spaceId, kind): the kind carries the bot id, a bot has one
-- owner, and spaceId is nullable, so a unique index over it would not constrain a row with none.
-- Prisma's schema language cannot express a partial index; keep it here.
CREATE UNIQUE INDEX "secrets_wake_sender_key" ON "secrets"("userId", "kind") WHERE "kind" LIKE 'sender:%';
