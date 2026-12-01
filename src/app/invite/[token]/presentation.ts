import { resolvePublicToken } from "@/services/public-invitation";
import { resolveResponseToken } from "@/services/rsvp-response";

/**
 * The two things about an event that are pure presentation: its flyer and its
 * accent colour.
 *
 * They are fetched separately from `publicInvitation` because that view is
 * deliberately narrow — it is the contract for what a link holder may learn,
 * and it carries neither of these. Widening it is the better long-term home
 * for both (`flyer_url` is already a column), but `services/` belongs to other
 * tickets this wave, so the page reads them here instead and this module goes
 * away when the view carries them.
 *
 * The cost is one extra lookup against an indexed token hash, on a page that
 * is already `force-dynamic` and already doing two. The benefit is that
 * nothing outside `src/app/invite` changes.
 */
export interface InvitationPresentation {
  flyerUrl: string | null;
  /** Absent until KAN-23 adds the column; see `./accent`. */
  themeColor?: string | null;
}

const NONE: InvitationPresentation = { flyerUrl: null };

/**
 * Resolution order matches the page's: the response credential first, then the
 * two view credentials. A token that opens nothing yields no presentation
 * rather than an error — the page has already decided to 404 by then, and this
 * must not be the thing that throws on the way there.
 */
export async function invitationPresentation(
  token: string,
): Promise<InvitationPresentation> {
  const resolved =
    (await resolveResponseToken(token)) ?? (await resolvePublicToken(token));
  if (!resolved) return NONE;

  const event = resolved.event as typeof resolved.event & {
    themeColor?: string | null;
  };

  return { flyerUrl: event.flyerUrl, themeColor: event.themeColor ?? null };
}
