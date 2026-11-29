/** Escapes text for use inside a RegExp source. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether text mentions the user via @user, @me, @owner, @<UserName>, or "blocked/waiting on <UserName>".
 */
export function textMentionsUser(
  text: string | null | undefined,
  userNames: readonly string[] = [],
): boolean {
  if (!text?.trim()) return false;
  if (/(?:^|[^\w])@(?:user|me|owner|you)(?=$|[^\w])/i.test(text)) return true;
  if (/\b(?:blocked|waiting)\s+on\s+@?(?:user|me|owner|you)\b/i.test(text)) return true;
  for (const rawName of userNames) {
    const trimmed = rawName.trim();
    if (!trimmed) continue;
    const first = trimmed.split(/\s+/)[0]?.trim() ?? "";
    for (const candidate of [trimmed, first]) {
      if (candidate.length < 2) continue;
      const escaped = escapeRegExp(candidate);
      const atRe = new RegExp(`(?:^|[^\\w])@${escaped}(?=$|[^\\w])`, "i");
      const blockedRe = new RegExp(`\\b(?:blocked|waiting)\\s+on\\s+@?${escaped}(?=$|[^\\w])`, "i");
      if (atRe.test(text) || blockedRe.test(text)) return true;
    }
  }
  return false;
}
