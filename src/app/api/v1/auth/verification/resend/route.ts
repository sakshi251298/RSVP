import { getCurrentUser } from "@/auth/current-user";
import { checkVerificationResend } from "@/auth/verification-limit";
import { error, unauthorized } from "@/lib/http";
import { resendVerification } from "@/services/email-verification";

export const dynamic = "force-dynamic";

/**
 * Send the verification link again.
 *
 * **It reads no body.** Not "it validates one" — it does not look. The address
 * is whatever the session resolved to, so there is no field a caller could put
 * somebody else's address in, and therefore no schema to get wrong later. An
 * unauthenticated version of this endpoint taking an email would be an
 * account-discovery oracle *and* a way to post mail to strangers from this
 * domain; requiring the session removes both at once.
 *
 * The limit is checked before the account is read, so a refused request costs
 * no query and sends nothing.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const allowed = await checkVerificationResend(request, user.id);
  if (!allowed.ok) {
    return new Response(
      JSON.stringify({
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests for a verification link. Please wait.",
          retryAfterSeconds: allowed.retryAfterSeconds,
        },
      }),
      {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": String(allowed.retryAfterSeconds),
        },
      },
    );
  }

  const result = await resendVerification(user.id);

  if (!result.ok) {
    if (result.reason === "ALREADY_VERIFIED") {
      return error(
        409,
        "ALREADY_VERIFIED",
        "This address is already confirmed. There is nothing to send.",
      );
    }
    // The session resolved to a user, so the row was there a moment ago.
    return unauthorized();
  }

  // 204: there is nothing to say that the person cannot read in their inbox,
  // and a body would be the first place a future change puts the link itself —
  // which must travel by mail or it proves nothing.
  return new Response(null, { status: 204 });
}
