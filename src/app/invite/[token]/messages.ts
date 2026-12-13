/**
 * What a refusal says to the guest.
 *
 * The route handler behind the form cannot carry a sentence back: a redirect
 * puts whatever it carries into browser history and the server's access log,
 * so it carries a short code and the page turns the code into words. That is
 * the same arrangement the sign-in page uses.
 *
 * The codes are the domain's own (`domain/rsvp-validation`) plus the three
 * only the form path can produce. An unrecognised one gets the fallback and is
 * never echoed — a code in the query string is a string from the URL bar, and
 * the page it lands on is a page anyone with the link can open.
 */

export const STATUS_REQUIRED = "STATUS_REQUIRED";
export const RATE_LIMITED = "RATE_LIMITED";
export const UNREADABLE = "UNREADABLE";

const FALLBACK =
  "We couldn't save that answer. Please check the form and try again.";

/**
 * `maxPartySize` is woven in rather than left out, because "too many" without
 * the number is a dead end for a guest who cannot see the limit.
 */
export function refusalMessage(
  code: string | null,
  maxPartySize: number | null,
): string | null {
  if (!code) return null;

  switch (code) {
    case STATUS_REQUIRED:
      return "Let the host know whether you're coming.";
    case RATE_LIMITED:
      return "That was a lot of answers at once. Please wait a moment and send it again.";
    case UNREADABLE:
      return FALLBACK;

    case "INVITATION_NOT_FOUND":
      return "This link doesn't open anything any more. It may have been withdrawn.";
    case "VIEW_LINK_CANNOT_SUBMIT":
      return (
        "This link shows the invitation but can't answer. " +
        "Everyone in your household was sent a link of their own that can."
      );
    case "CANNOT_ANSWER_FOR_OTHERS":
      return (
        "You can answer for yourself. Only the first person in your household " +
        "can answer for everybody — everyone else has a link of their own."
      );
    case "MEMBER_NOT_IN_HOUSEHOLD":
      return "That person is not in your household.";
    case "ATTENDANCE_REQUIRED":
      return "Say who is coming — at least one person.";
    case "PARTY_SIZE_NOT_APPLICABLE":
      return (
        "Your household's people are named, so say who is coming rather than " +
        "how many."
      );
    case "ATTENDEE_NAMES_NOT_APPLICABLE":
      return (
        "Your household's people are already named. Answer for each of them " +
        "instead of typing names."
      );
    case "ATTENDANCE_NOT_APPLICABLE":
      return (
        "This link answers with a number of people rather than person by " +
        "person, because nobody in your party is named on the guest list."
      );

    case "EVENT_CANCELLED":
      return "This event has been cancelled, so it isn't taking responses.";
    case "EVENT_NOT_PUBLISHED":
      return "This event isn't open for responses yet.";
    case "DEADLINE_PASSED":
      return "The RSVP deadline has passed, so responses are closed.";

    case "PARTY_SIZE_REQUIRED":
      return "Tell us how many people are coming, including yourself.";
    case "PARTY_SIZE_TOO_SMALL":
      return "A yes is at least one person — you. Enter the number coming, including yourself.";
    case "PARTY_SIZE_NOT_ZERO":
      return "A no means nobody from your household is coming.";
    case "PARTY_SIZE_ABOVE_MAXIMUM":
      return maxPartySize === null
        ? "That is more people than this event allows per household."
        : `This event allows at most ${maxPartySize} people per household.`;
    case "ATTENDEE_NAMES_INCONSISTENT":
      return (
        "The names you listed don't match the number of people coming. " +
        "Add or remove a name, or leave them all blank."
      );

    default:
      return FALLBACK;
  }
}
