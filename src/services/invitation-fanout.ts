import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, users } from "@/db/schema";
import { EmailSendError, getEmailSender } from "@/email";
import {
  memberInvitationEmail,
  primaryMemberInvitationEmail,
} from "@/email/messages";
import type { EmailMessage } from "@/email/port";
import type { MemberCredential } from "@/services/member-credentials";

/**
 * The family fan-out: one invitation, a message to everyone in the household.
 *
 * The rule the whole module is arranged around, and it is the opposite of the
 * rule it used to be: **everybody in the household gets a credential that can
 * answer, and the host gets none.** What differs between them is scope — the
 * main member's answers for the whole household, everybody else's for
 * themselves — and that is resolved from `is_primary` where the credentials are
 * minted, not here.
 *
 * It used to send the response link to `families.owner_id`'s address and
 * everybody else a view-only link. `owner_id` is whoever *created* the
 * household, which when a host builds households for their guests is the host,
 * so inviting The Patels sent the host the only link that could answer and
 * every Patel a link that could only look. That is the defect KAN-43 opens
 * with, and the owner's address is no longer read in this file at all.
 *
 * A member without an email address is **skipped and reported**, never silently
 * dropped: the host sees the gap and can go and ask for an address. The same is
 * true of a message the provider refuses — one bad address does not cost the
 * rest of the household its invitation, and the host is told which one failed
 * and whether trying again could help.
 */

/**
 * What the credential in the message can answer for. Named for the scope rather
 * than for the link, because every link in this fan-out is a response link now
 * and "RESPONSE vs INVITATION" no longer distinguishes anybody.
 */
export type FanOutLink = "RESPONSE_HOUSEHOLD" | "RESPONSE_SELF";

export interface EmailedRecipient {
  memberId: string;
  name: string;
  email: string;
  /** The scope of the credential the message carried. */
  link: FanOutLink;
}

/**
 * Why somebody in the household did not get the message.
 *
 * `NO_EMAIL` is a gap in the data the host can close by asking for an address.
 * `SEND_FAILED` is the provider refusing a message that was addressed
 * correctly, and it only became reachable when a real transport went in behind
 * the port — the fake in the suite cannot fail. They are different actions for
 * the host, so they are different reasons.
 */
export type SkipReason = "NO_EMAIL" | "SEND_FAILED";

export interface SkippedRecipient {
  memberId: string;
  name: string;
  reason: SkipReason;
  /** The address that was refused. Absent when there was none to try. */
  email?: string;
  /**
   * For SEND_FAILED: whether re-inviting could plausibly work. A provider
   * outage is worth retrying; a malformed address never will be, and telling
   * the host which is which is the only thing they can act on.
   */
  retryable?: boolean;
}

export interface FanOutReport {
  emailed: EmailedRecipient[];
  skipped: SkippedRecipient[];
  /**
   * Every address now holding a credential that can answer. A list, not one
   * address: there is no longer a single person who answers for the household,
   * which is the whole change.
   */
  responseLinksSentTo: string[];
}

export interface FanOutInput {
  eventId: string;
  eventTitle: string;
  hostId: string;
  familyId: string;
  familyName: string;
  invitationToken: string;
  /** One credential per active member, as `issueMemberCredentials` returns them. */
  memberLinks: MemberCredential[];
}

const normalise = (email: string) => email.trim().toLowerCase();

/**
 * Send the household its invitation and report who was reached.
 *
 * Returns the report rather than throwing on a failed send: the host asked to
 * invite a household, and the invitation record exists either way. What they
 * need back is the truth about who heard.
 */
export async function fanOutInvitation(
  input: FanOutInput,
): Promise<FanOutReport> {
  const db = getDb();

  const [host] = await db
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, input.hostId))
    .limit(1);

  const members = await db
    .select({
      id: familyMembers.id,
      name: familyMembers.name,
      email: familyMembers.email,
    })
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.familyId, input.familyId),
        eq(familyMembers.isActive, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  const credentials = new Map(
    input.memberLinks.map((link) => [link.memberId, link]),
  );
  const primary = input.memberLinks.find((link) => link.isPrimary) ?? null;

  const sender = getEmailSender();
  const context = {
    eventTitle: input.eventTitle,
    hostName: host?.displayName ?? null,
    householdName: input.familyName,
  };

  const emailed: EmailedRecipient[] = [];
  const skipped: SkippedRecipient[] = [];
  const responseLinksSentTo: string[] = [];

  /**
   * Send one message and say whether it left.
   *
   * The fan-out is a loop over a household, so a throw from the middle of it
   * would abandon everyone after the failure *and* discard the report of
   * everyone before — the host would get a 500 naming nobody, having had some
   * of their invitations delivered. So a refused send becomes a reported
   * skip, exactly like a member with no address.
   *
   * What is deliberately not done here: retrying. The adapter already says
   * whether a retry could help, and that answer is passed to the host, who can
   * re-invite. A sweep that retries on their behalf is KAN-30's business.
   */
  async function deliver(
    message: EmailMessage,
    recipient: { memberId: string; name: string },
  ): Promise<boolean> {
    try {
      await sender.send(message);
      return true;
    } catch (error) {
      skipped.push({
        memberId: recipient.memberId,
        name: recipient.name,
        reason: "SEND_FAILED",
        email: message.to,
        retryable: error instanceof EmailSendError ? error.retryable : true,
      });
      return false;
    }
  }

  for (const member of members) {
    const email = member.email?.trim();
    if (!email) {
      skipped.push({ memberId: member.id, name: member.name, reason: "NO_EMAIL" });
      continue;
    }

    const credential = credentials.get(member.id);
    /**
     * An active member with no credential should not happen — `inviteFamily`
     * mints them before this runs, idempotently, for every active member — so
     * this is not a fallback to a view-only link. It is a reported gap: the
     * host would otherwise see "all four were emailed" about somebody who was
     * sent nothing they could answer with.
     */
    if (!credential) {
      skipped.push({ memberId: member.id, name: member.name, reason: "NO_EMAIL" });
      continue;
    }

    const message = credential.isPrimary
      ? primaryMemberInvitationEmail(email, credential.responseToken, {
          ...context,
          recipientName: member.name,
        })
      : memberInvitationEmail(email, credential.responseToken, {
          ...context,
          recipientName: member.name,
          primaryLabel: primary?.name ?? null,
        });

    if (!(await deliver(message, { memberId: member.id, name: member.name }))) {
      continue;
    }

    emailed.push({
      memberId: member.id,
      name: member.name,
      email,
      link: credential.isPrimary ? "RESPONSE_HOUSEHOLD" : "RESPONSE_SELF",
    });
    responseLinksSentTo.push(normalise(email));
  }

  return { emailed, skipped, responseLinksSentTo };
}
