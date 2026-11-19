import { appLink } from "@/lib/app-url";
import type { EmailMessage } from "@/email/port";

/**
 * The two messages one invitation produces.
 *
 * They say the same thing about the event and differ in exactly one way: what
 * the recipient can do with the link inside. That difference is the whole of
 * the owner-only rule as the guest experiences it, so the two builders live
 * side by side where the difference is visible, rather than one template with a
 * flag deciding which token to interpolate.
 *
 * Pure functions: a token in, a message out. No database, no clock, no sender.
 */

export interface InvitationEmailContext {
  eventTitle: string;
  hostName: string | null;
  householdName: string;
  recipientName: string;
}

function eventLine(ctx: InvitationEmailContext): string {
  return ctx.hostName
    ? `${ctx.hostName} has invited ${ctx.householdName} to ${ctx.eventTitle}.`
    : `${ctx.householdName} is invited to ${ctx.eventTitle}.`;
}

/**
 * The owner's message. The link inside is the response credential: opening it
 * shows the invitation *and* answers for the household.
 */
export function ownerInvitationEmail(
  to: string,
  responseToken: string,
  ctx: InvitationEmailContext,
): EmailMessage {
  const link = appLink(`/invite/${encodeURIComponent(responseToken)}`);
  return {
    to,
    subject: `You're invited: ${ctx.eventTitle}`,
    text: [
      `Hi ${ctx.recipientName},`,
      "",
      eventLine(ctx),
      "",
      `You answer for your household. Open this link to reply, and to change`,
      `your answer later:`,
      link,
      "",
      `Everyone else in ${ctx.householdName} has been sent the invitation too,`,
      `so they can see the details and your answer.`,
    ].join("\n"),
  };
}

/**
 * Every other member's message. It carries the household's **view** link and
 * nothing else — no response token, in the body or anywhere near it. A member
 * holding one could overwrite the household's answer, which is the precise
 * failure the owner-only rule exists to prevent.
 */
export function memberInvitationEmail(
  to: string,
  invitationToken: string,
  ctx: InvitationEmailContext & { ownerLabel: string | null },
): EmailMessage {
  const link = appLink(`/invite/${encodeURIComponent(invitationToken)}`);
  const whoAnswers = ctx.ownerLabel
    ? `${ctx.ownerLabel} answers for your household.`
    : `The person who set up your household answers for it.`;
  return {
    to,
    subject: `You're invited: ${ctx.eventTitle}`,
    text: [
      `Hi ${ctx.recipientName},`,
      "",
      eventLine(ctx),
      "",
      `See the details here:`,
      link,
      "",
      `${whoAnswers} You'll see the answer on this page once it's given.`,
    ].join("\n"),
  };
}
