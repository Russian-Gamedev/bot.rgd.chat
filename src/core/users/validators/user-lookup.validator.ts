// Discord username contract: 2–32 chars of [a-z0-9_.] without consecutive
// dots. Snowflake ids satisfy the same pattern.
const USER_LOOKUP_RE = /^(?!.*?\.{2,})[a-z0-9_.]{2,32}$/i;

export function isValidUserLookup(lookup: string): boolean {
  return USER_LOOKUP_RE.test(lookup);
}
