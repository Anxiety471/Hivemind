import * as z from "zod";
import { Id } from "../ids.js";

/** `read` lists and searches memory; `read_write` also saves and forgets shared notes. */
export const ApiKeyScopeSchema = z.enum(["read", "read_write"]);
export type ApiKeyScope = z.infer<typeof ApiKeyScopeSchema>;

export const API_KEY_NAME_MAX_LENGTH = 80;
export const ApiKeyName = z.string().trim().min(1).max(API_KEY_NAME_MAX_LENGTH);

/** A key as Settings lists it: never the secret, only its visible start. */
export const ApiKeySchema = z.object({
  id: Id,
  name: z.string(),
  prefix: z.string(),
  scope: ApiKeyScopeSchema,
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiKey = z.infer<typeof ApiKeySchema>;

/** Returned once, by creation. The secret is not stored and cannot be read again. */
export const CreatedApiKeySchema = ApiKeySchema.extend({ secret: z.string() });
export type CreatedApiKey = z.infer<typeof CreatedApiKeySchema>;
