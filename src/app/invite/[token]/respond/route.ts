import { getDb } from "@/db/client";
import { submitRsvp } from "@/services/submit-rsvp";
import { resolveResponseToken } from "@/services/rsvp-response";
import { activeMemberIds } from "@/services/attendance";
import { RSVP_STATUSES } from "@/db/schema";
import { checkPublicWriteAsync } from "@/lib/rate-limit";
import {
  RATE_LIMITED,
  STATUS_REQUIRED,
  UNREADABLE,
} from "@/app/invite/[token]/messages";

/**
 * Where the invitation form posts.
 *
 * The form on the invitation page is a plain `<form method="post">` and this is
 * its target, so an answer gets in with scripting disabled — from an email
 * client's embedded browser, from a locked-down work laptop, from a phone that
 * gave up on the JavaScript bundle. That is not a nicety on this page: it is
 * the only page a guest ever sees, and they did not choose this software.
 *
 * It is a route handler rather than a server action for the same reasons the
 * sign-in page posts to one: a server action's no-JS fallback depends on the
 * framework injecting hidden fields and on the page being served by Next,
 * whereas a named POST target is visible in the markup, works anywhere, and is
 * reachable from this project's ordinary request-level test harness. A form
 * nobody can post to without a browser is a form nobody can test without one.
 *
 * It owns no rules. Every rule is `submitRsvp`'s, which is also what the JSON
 * endpoint at `/api/v1/public/invitations/[token]/rsvp` calls — there is one
 * write path and this is a second door onto it, not a second implementation.
 * The upsert behind it is idempotent on (event, family), so the double post a
 * guest produces by hitting the button twice replaces their answer rather than
 * adding one.
 */

export const dynamic = "force-dynamic";

/** 303 so the browser follows up with a GET: a refresh must not re-post. */
function back(token: string, query: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location: `/invite/${encodeURIComponent(token)}${query}` },
  });
}

const refused = (token: string, code: string): Response =>
  back(token, `?error=${encodeURIComponent(code)}`);

/** A field that may be absent, repeated, or a file. Anything else is "". */
function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * A blank party size is "not sure yet", not nought.
 *
 * The distinction is the domain's: `null` is a MAYBE without a number, `0` is
 * a NO. A urlencoded form sends `partySize=` for an untouched field, and
 * `Number.parseInt("")` is NaN, so both have to be mapped deliberately rather
 * than coerced — `Number("")` is 0, which would turn every blank into a no.
 */
function partySize(raw: string): number | null {
  if (raw === "") return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  /**
   * Before the body and before the lookup, exactly as the JSON endpoint does
   * it: a throttled caller costs one store lookup and learns nothing about
   * whether their token was real.
   */
  const allowance = await checkPublicWriteAsync(request, token);
  if (!allowance.ok) return refused(token, RATE_LIMITED);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refused(token, UNREADABLE);
  }

  /**
   * The per-person answers, as the listed-household form sends them: one radio
   * group per member, named `attendance:<memberId>`.
   *
   * A member left untouched is **absent** rather than sent as an empty value.
   * That is the whole reason this form can be a set of plain radio groups: a
   * main member who answers for one child and leaves the other alone has said
   * nothing about the second, and "nothing" is a missing row, not a status.
   */
  const individually = [...form.entries()]
    .filter(([key]) => key.startsWith("attendance:"))
    .map(([key, value]) => ({
      memberId: key.slice("attendance:".length),
      status: typeof value === "string" ? value.trim() : "",
    }))
    .filter((entry) =>
      (RSVP_STATUSES as readonly string[]).includes(entry.status),
    )
    .map((entry) => ({
      memberId: entry.memberId,
      status: entry.status as (typeof RSVP_STATUSES)[number],
    }));

  /**
   * "Say yes for everyone" — one submit button, so it works with scripting off.
   *
   * It wins over the individual rows: a guest who pressed *it* meant it. It is
   * expanded here, to every active member of the credential holder's own
   * household, and handed to the service as ordinary per-person answers — so
   * who may answer for whom is still decided in exactly one place. An ordinary
   * member posting it is refused there, not here, and nothing is written.
   */
  const everyone = field(form, "everyone");
  let attendance = individually;
  if ((RSVP_STATUSES as readonly string[]).includes(everyone)) {
    const resolved = await resolveResponseToken(token);
    if (resolved?.holder.kind === "MEMBER") {
      attendance = (await activeMemberIds(getDb(), resolved.familyId)).map(
        (memberId) => ({
          memberId,
          status: everyone as (typeof RSVP_STATUSES)[number],
        }),
      );
    }
  }

  const status = field(form, "status");
  const statusGiven = (RSVP_STATUSES as readonly string[]).includes(status);

  if (!statusGiven && attendance.length === 0) {
    // Covers the untouched radio group and a hand-made post alike. The guest's
    // version of this is "you haven't said whether you're coming", which is
    // true of both.
    return refused(token, STATUS_REQUIRED);
  }

  if (attendance.length > 0) {
    /**
     * A listed household's submission carries no number and no typed names —
     * there is no field for either on that form — so nothing is normalised
     * here. The service refuses them outright rather than dropping them, which
     * is what keeps a hand-made post from quietly setting a party size on a
     * household whose people are named.
     */
    const result = await submitRsvp({
      token,
      attendance,
      message: field(form, "message") || null,
    });
    if (!result.ok) return refused(token, result.reason);
    return back(token, "?sent=1");
  }

  /**
   * A "no" carries no numbers, whatever the fields happen to hold.
   *
   * With scripting on, choosing No hides the party-size and name fields. With
   * it off they stay on screen, still holding whatever they were pre-filled
   * with — and those values are not part of a no. `submitRsvp` rightly refuses
   * a no with three people attached, so the adapter drops them here, exactly
   * as this form's client code has always dropped them. It is the one
   * normalisation in this file and it belongs to the form, not to the rules:
   * the JSON endpoint stays strict, because a client sending
   * `status: NO, partySize: 3` is confused and should hear about it.
   */
  const no = status === "NO";

  /**
   * The party-size fields are only *on* the unlisted-guest form, so a post
   * without them carries no number — not a number of zero. Sending 0 for an
   * absent field would be refused outright by a member's credential, which has
   * no use for a party size at all, and the guest would be told to fix a field
   * they were never shown.
   */
  const hasPartyFields = form.has("partySize") || form.has("attendeeName");

  const result = await submitRsvp({
    token,
    status: status as (typeof RSVP_STATUSES)[number],
    ...(hasPartyFields
      ? {
          partySize: no ? 0 : partySize(field(form, "partySize")),
          attendeeNames: no
            ? []
            : form
                .getAll("attendeeName")
                .map((value) => (typeof value === "string" ? value.trim() : ""))
                // Blank rows are rows the guest left alone, not names. The
                // service filters them too; doing it here keeps the count the
                // domain compares against `partySize` the one the guest can
                // see they typed.
                .filter(Boolean),
        }
      : {}),
    message: field(form, "message") || null,
    householdName: field(form, "householdName") || null,
  });

  if (!result.ok) return refused(token, result.reason);

  /**
   * A guest who arrived on the event's general link now has a household and a
   * response token of their own, and this is the only moment it can be handed
   * over. Landing them on it means their answer is editable and the page they
   * can bookmark is theirs — coming back on the general link would start a
   * second household.
   */
  return back(result.responseToken ?? token, "?sent=1");
}
