/**
 * How many people a household counts, as a host reads it.
 *
 * Active members are the household: a retired member is kept so that past
 * responses stay intelligible, and counting them would overstate what a host
 * is inviting. When there are retired members the figure says so, because a
 * host reading "3 members" above five names otherwise has no way to tell
 * which of the two is wrong.
 *
 * Shared by the list and the detail page, so the two can never disagree about
 * what the number means.
 */
export function memberCountLabel(active: number, total: number): string {
  const retired = total - active;
  const head =
    active === 0
      ? "No members yet"
      : `${active} ${active === 1 ? "member" : "members"}`;
  return retired === 0 ? head : `${head} · ${retired} retired`;
}
