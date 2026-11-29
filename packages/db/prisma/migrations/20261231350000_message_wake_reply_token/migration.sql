-- Additive: a nullable column the previous release never reads or writes. Holds the reply token a
-- wake's doorbell carried for the message that woke the bot, sealed like toolHistory.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "wakeReplyToken" TEXT;
