import { appLink } from "@/lib/app-url";
import { formatInTimeZone, timeZoneAbbreviation } from "@/domain/deadline";
import type { EmailMessage } from "@/email/port";

/**
 * The two messages one invitation produces.
 *
 * Everybody in the household now gets a link that can answer — the point of
 * KAN-43, since the host used to get the only one. They differ in exactly one
 * way: what the recipient can answer *for*. The main member may answer for
 * everyone or for themselves; everybody else answers for themselves alone. So
 * the two builders live side by side where the difference is visible, rather
 * than one template with a flag deciding what the sentence says.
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
 * The main member's message. The link inside is their own response credential,
 * and theirs reaches the whole household: they may answer for everyone in one
 * go, or only for themselves.
 */
export function primaryMemberInvitationEmail(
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
      `Open this link to reply, and to change your answer later:`,
      link,
      "",
      `You can answer for everyone in ${ctx.householdName} at once, or just for`,
      `yourself. Everyone else has a link of their own and can change their own`,
      `answer — the most recent answer for each person is the one that counts.`,
      "",
      `This link is yours. Anyone who has it can answer for your whole`,
      `household, so please don't forward it.`,
    ].join("\n"),
  };
}

/**
 * Every other member's message. It carries that member's **own** response
 * credential: they answer for themselves and for nobody else.
 *
 * This is the message the defect was about. It used to carry the household's
 * view link and no credential at all, because the one credential had gone to
 * `families.owner_id` — the host, when a host builds households for their
 * guests. The guest could not answer their own invitation.
 */
export function memberInvitationEmail(
  to: string,
  responseToken: string,
  ctx: InvitationEmailContext & { primaryLabel: string | null },
): EmailMessage {
  const link = appLink(`/invite/${encodeURIComponent(responseToken)}`);
  const whoElse = ctx.primaryLabel
    ? `${ctx.primaryLabel} can also answer for the whole household,`
    : `The first person in your household can also answer for everyone,`;
  return {
    to,
    subject: `You're invited: ${ctx.eventTitle}`,
    text: [
      `Hi ${ctx.recipientName},`,
      "",
      eventLine(ctx),
      "",
      `Open this link to say whether you're coming, and to change your answer`,
      `later:`,
      link,
      "",
      `It answers for you and nobody else. ${whoElse}`,
      `including you — if they do, you can still change your own answer here,`,
      `and yours is the one that counts.`,
      "",
      `This link is yours. Please don't forward it.`,
    ].join("\n"),
  };
}

/**
 * The automatic reminder, 72 hours out.
 *
 * Two builders again, for the same reason as the invitation: a reminder is
 * precisely when somebody reconsiders, so every member's copy carries the link
 * that can change *their* answer, and the main member's says that theirs can
 * change everyone's.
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
  /**
   * This recipient's own answer, which since KAN-44 need not be the
   * household's: "your household answered yes" to somebody who personally said
   * maybe is the old conflation in a sentence. Null when they have not
   * answered at all.
   */
  ownStatus: "YES" | "NO" | "MAYBE" | null;
}

function whenLine(ctx: ReminderEmailContext): string {
  const when = formatInTimeZone(ctx.startsAt, ctx.timezone);
  const zone = timeZoneAbbreviation(ctx.startsAt, ctx.timezone);
  return `When: ${when} (${zone})`;
}

const WORD = { YES: "yes", NO: "no", MAYBE: "maybe" } as const;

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
    // The recipient's own answer first, because it is the one they can act on.
    // The household's is context, and saying only the household's to somebody
    // whose own answer differs is the conflation KAN-43 removed.
    ctx.ownStatus === null
      ? `You have not said whether you're coming. Your household (${ctx.householdName}) answered ${WORD[ctx.status]}.`
      : `You answered ${WORD[ctx.ownStatus]}. Your household (${ctx.householdName}) answered ${WORD[ctx.status]}.`,
    "",
  ];
}

/** The main member's reminder: their link can still change anybody's answer. */
export function primaryMemberReminderEmail(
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
      `If anything has changed, you can update your household's answers here:`,
      link,
    ].join("\n"),
  };
}

/** Every other member's reminder: their own link, for their own answer. */
export function memberReminderEmail(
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
      `If anything has changed, you can change your own answer here:`,
      link,
    ].join("\n"),
  };
}
