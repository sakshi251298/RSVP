import { appLink } from "@/lib/app-url";
import { formatInTimeZone, timeZoneAbbreviation } from "@/domain/deadline";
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

/**
 * The one message here that is not about an event.
 *
 * It carries the account's verification link and nothing else — no event, no
 * household, no other person's name. There is nothing to personalise it with
 * beyond the display name the person typed themselves, and nothing in it worth
 * anything to anyone but the holder of the address it was sent to.
 *
 * The subject says plainly what the link is for, because this message arrives
 * seconds after a signup and the person is going to their inbox to look for it.
 */
export function verificationEmail(
  to: string,
  verificationToken: string,
  ctx: { recipientName: string | null },
): EmailMessage {
  const link = appLink(`/verify/${encodeURIComponent(verificationToken)}`);
  return {
    to,
    subject: "Confirm your email address",
    text: [
      ctx.recipientName ? `Hi ${ctx.recipientName},` : "Hi,",
      "",
      `Confirm this address to start inviting households:`,
      link,
      "",
      `The link works once and stops working after 24 hours. If it has expired,`,
      `sign in and ask for another.`,
      "",
      `If you did not create an account, you can ignore this message.`,
    ].join("\n"),
  };
}

/**
 * The password reset link.
 *
 * It carries one thing the verification message does not have to: what to do if
 * the request was not yours. A reset link arriving unasked is how a person
 * finds out somebody is trying to get into their account, and the useful
 * instruction is "ignore it, your password has not changed" — not an alarm they
 * cannot act on.
 *
 * It also warns that a reset signs the person out everywhere, because that is
 * surprising if it is not said and alarming if it is discovered. Nothing in the
 * body names an account or quotes an address beyond the envelope's own `to`:
 * the text is readable by anyone the mail is forwarded to.
 */
export function passwordResetEmail(
  to: string,
  resetToken: string,
  ctx: { recipientName: string | null },
): EmailMessage {
  const link = appLink(`/reset-password/${encodeURIComponent(resetToken)}`);
  return {
    to,
    subject: "Reset your password",
    text: [
      ctx.recipientName ? `Hi ${ctx.recipientName},` : "Hi,",
      "",
      `Somebody asked to reset the password for this address. If it was you,`,
      `choose a new password here:`,
      link,
      "",
      `The link works once and stops working after one hour. Setting a new`,
      `password also signs you out everywhere, so you will need to sign in`,
      `again on your other devices.`,
      "",
      `If it was not you, you can ignore this message — your password has not`,
      `changed, and nobody can change it without this link.`,
    ].join("\n"),
  };
}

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

/**
 * The automatic reminder, 72 hours out.
 *
 * Two builders again, for the same reason as the invitation: the owner's
 * message carries the response credential and nobody else's may. A reminder is
 * precisely when a household reconsiders, so the link that can change the
 * answer is worth having in the owner's copy — and worth keeping out of
 * everyone else's, since a member holding it could overwrite the household's
 * answer.
 *
 * The time is rendered in the **event's** zone and labelled with it. The
 * recipient may be reading in another zone entirely, and "Saturday at 6pm" is
 * only useful if it says whose 6pm it is.
 */
export interface ReminderEmailContext {
  eventTitle: string;
  hostName: string | null;
  householdName: string;
  recipientName: string;
  /** The event's start, and the zone to read it in. */
  startsAt: Date;
  timezone: string;
  location: string | null;
  /** The household's answer as it stands, so the reminder can name it. */
  status: "YES" | "MAYBE";
}

function whenLine(ctx: ReminderEmailContext): string {
  const when = formatInTimeZone(ctx.startsAt, ctx.timezone);
  const zone = timeZoneAbbreviation(ctx.startsAt, ctx.timezone);
  return `When: ${when} (${zone})`;
}

function reminderBody(ctx: ReminderEmailContext): string[] {
  const subject = ctx.hostName
    ? `${ctx.hostName}'s ${ctx.eventTitle}`
    : ctx.eventTitle;
  return [
    `Hi ${ctx.recipientName},`,
    "",
    `${subject} is in three days.`,
    "",
    whenLine(ctx),
    ...(ctx.location ? [`Where: ${ctx.location}`] : []),
    `Your household (${ctx.householdName}) answered ${ctx.status === "YES" ? "yes" : "maybe"}.`,
    "",
  ];
}

/** The owner's reminder: the link inside can still change the answer. */
export function ownerReminderEmail(
  to: string,
  responseToken: string,
  ctx: ReminderEmailContext,
): EmailMessage {
  const link = appLink(`/invite/${encodeURIComponent(responseToken)}`);
  return {
    to,
    subject: `Reminder: ${ctx.eventTitle} is in three days`,
    text: [
      ...reminderBody(ctx),
      `If anything has changed, you can change your answer here:`,
      link,
    ].join("\n"),
  };
}

/** Every other member's reminder: the household's view link, and nothing more. */
export function memberReminderEmail(
  to: string,
  invitationToken: string,
  ctx: ReminderEmailContext,
): EmailMessage {
  const link = appLink(`/invite/${encodeURIComponent(invitationToken)}`);
  return {
    to,
    subject: `Reminder: ${ctx.eventTitle} is in three days`,
    text: [...reminderBody(ctx), `The details are here:`, link].join("\n"),
  };
}
