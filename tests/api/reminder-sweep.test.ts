import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  eventReminderSends,
  eventReminders,
  events,
  invitations,
  rsvpAttendance,
  rsvps,
} from "@/db/schema";
import { setEmailSender } from "@/email";
import { EmailSendError } from "@/email/resend";
import type { EmailMessage, EmailSender } from "@/email/port";
import { sweepReminders } from "@/services/reminder-sweep";
import { outbox } from "../setup";
import {
  createEvent,
  createFamily,
  createFamilyMember,
  createInvitation,
  createRsvp,
  createUser,
} from "../helpers/factories";

/**
 * The automatic 72-hour reminder.
 *
 * `now` is an argument to the sweep, so every case below — the boundary, the
 * event published inside the window, the event already under way — is an
 * ordinary call with a chosen instant. Nothing is mocked but the email port,
 * which is the project's one port; the database, the queries and the
 * eligibility rules all run for real.
 *
 * The zone arithmetic itself is proved in tests/unit/reminder-window.test.ts.
 * What is proved here is everything that needs rows: who is eligible, who is
 * re-checked, and that running the sweep twice sends one reminder.
 */

// A Saturday 6pm event in Chicago, mid-summer, no transition in the week.
const STARTS_AT = new Date("2026-06-20T23:00:00.000Z");
// 6pm local on the Wednesday: 72 hours earlier, and the instant the sweep owes.
const DUE_AT = new Date("2026-06-17T23:00:00.000Z");

/**
 * A host, an event, and one invited household of two that has answered.
 *
 * Two members, because since KAN-44 the reminder goes to the people in the
 * household and to nobody else. The owner's address used to be the second
 * recipient here, and that was the defect: the owner of a household a host
 * built is the host.
 */
async function scenario(
  options: {
    status?: "YES" | "NO" | "MAYBE";
    eventOverrides?: Parameters<typeof createEvent>[1];
    memberEmail?: string | null;
  } = {},
) {
  const host = await createUser({ displayName: "Asha" });
  const owner = await createUser({ email: `owner-${Math.random().toString(36).slice(2)}@example.test` });
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    startsAt: STARTS_AT,
    timezone: "America/Chicago",
    rsvpDeadline: new Date("2026-06-18T23:00:00.000Z"),
    ...options.eventOverrides,
  });
  const family = await createFamily(owner.id, { name: "The Patels" });
  // The household's main member: hers is the credential that reaches everyone.
  const main = await createFamilyMember(family.id, {
    name: "Meera",
    email: `meera-${Math.random().toString(36).slice(2)}@example.test`,
  });
  const member = await createFamilyMember(family.id, {
    name: "Ravi",
    email: options.memberEmail === undefined ? "ravi@example.test" : options.memberEmail,
  });
  const { invitation } = await createInvitation(event.id, family.id);
  const status = options.status ?? "YES";
  const rsvp = await createRsvp(event.id, family.id, invitation.id, {
    attendance: [main, ...(options.memberEmail === null ? [] : [member])].map(
      (m) => ({ memberId: m.id, status }),
    ),
    status,
  });
  return { host, owner, event, family, main, member, invitation, rsvp };
}

/** Add a second answered household to an existing event. */
async function alsoInvited(
  eventId: string,
  options: { name: string; email: string; status?: "YES" | "NO" | "MAYBE" },
) {
  const owner = await createUser();
  const family = await createFamily(owner.id, { name: options.name });
  const member = await createFamilyMember(family.id, {
    name: `${options.name} (one)`,
    email: options.email,
  });
  const { invitation } = await createInvitation(eventId, family.id);
  await createRsvp(eventId, family.id, invitation.id, {
    attendance: [{ memberId: member.id, status: options.status ?? "YES" }],
    status: options.status ?? "YES",
  });
  return { owner, family, member, invitation };
}

const addressed = () => outbox.sent.map((m) => m.to).sort();

describe("the 72-hour sweep — who is reminded", () => {
  it("reminds a household that said YES, through the email port", async () => {
    const { main, member, event, owner } = await scenario();

    const report = await sweepReminders({ now: DUE_AT });

    // The people in the household, and only them. The host holds nothing that
    // answers, so there is nothing to remind them of.
    expect(addressed()).toEqual([main.email, member.email].sort());
    expect(addressed()).not.toContain(owner.email);
    expect(report.sent).toBe(2);
    const [reminded] = report.events;
    expect(reminded.eventId).toBe(event.id);
    expect(reminded.outcome).toBe("SENT");
    expect(reminded.scheduledFor.toISOString()).toBe(DUE_AT.toISOString());
  });

  it("reminds a household that said MAYBE", async () => {
    const { main } = await scenario({ status: "MAYBE" });

    await sweepReminders({ now: DUE_AT });

    expect(addressed()).toContain(main.email);
  });

  /**
   * The case a single household status could not express, and the reason this
   * sweep had to change at all: the household is coming, one person in it is
   * not. Reminding somebody who declined that they declined is noise.
   */
  it("skips a member who declined inside a household that is still coming", async () => {
    const { family, main, member } = await scenario({ status: "YES" });
    await getDb()
      .update(rsvpAttendance)
      .set({ status: "NO" })
      .where(eq(rsvpAttendance.familyMemberId, member.id));

    const report = await sweepReminders({ now: DUE_AT });

    expect(addressed()).toEqual([main.email]);
    expect(report.events[0].skipped).toEqual([
      expect.objectContaining({
        familyId: family.id,
        name: "Ravi",
        reason: "MEMBER_DECLINED",
      }),
    ]);
  });

  it("tells each member their own answer, not only the household's", async () => {
    const { main, member } = await scenario({ status: "YES" });
    await getDb()
      .update(rsvpAttendance)
      .set({ status: "MAYBE" })
      .where(eq(rsvpAttendance.familyMemberId, member.id));

    await sweepReminders({ now: DUE_AT });

    /*
      Ravi is a maybe in a household that is coming. A reminder is precisely
      when somebody reconsiders, so his copy leads with what *he* said and
      gives the household's as context. "Your household answered yes" to
      somebody who personally said maybe is the old conflation in a sentence.
    */
    expect(outbox.to(member.email!)[0].text).toContain("You answered maybe.");
    expect(outbox.to(member.email!)[0].text).toContain(
      "Your household (The Patels) answered yes",
    );
    expect(outbox.to(main.email!)[0].text).toContain("You answered yes.");
  });

  it("says what the reminder is about, and when, in the event's own zone", async () => {
    const { main } = await scenario();

    await sweepReminders({ now: DUE_AT });

    const [message] = outbox.to(main.email!);
    expect(message.subject).toContain("Diwali at the Patels");
    // 6pm Chicago, not 11pm UTC and not the server's zone.
    expect(message.text).toContain("6:00");
    expect(message.text).toContain("Saturday, June 20, 2026");
  });

  it("sends every member the link that can change their own answer", async () => {
    const { main, member } = await scenario();

    await sweepReminders({ now: DUE_AT });

    const [toMain] = outbox.to(main.email!);
    const [toMember] = outbox.to(member.email!);
    expect(toMain.text).toContain("change");
    expect(toMember.text).toContain("change");

    /*
      Each link is its holder's own. The rule used to be "only the owner gets
      one", which left every actual guest unable to answer; it is now "each
      person gets theirs, and nobody gets anybody else's" — so a forwarded
      reminder still cannot answer in a relative's name.
    */
    const linkIn = (text: string) =>
      /\/invite\/([A-Za-z0-9_-]+)/.exec(text)![1];
    expect(linkIn(toMain.text)).not.toBe(linkIn(toMember.text));
    expect(toMember.text).not.toContain(linkIn(toMain.text));
    expect(toMain.text).not.toContain(linkIn(toMember.text));
  });

  it("sends nothing to a household that said NO", async () => {
    await scenario({ status: "NO" });

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
    expect(report.sent).toBe(0);
    expect(report.events).toHaveLength(0);
  });

  it("sends nothing to a household that has not answered at all", async () => {
    const host = await createUser();
    const owner = await createUser();
    const event = await createEvent(host.id, {
      startsAt: STARTS_AT,
      timezone: "America/Chicago",
    });
    const family = await createFamily(owner.id);
    await createFamilyMember(family.id, { email: "quiet@example.test" });
    await createInvitation(event.id, family.id);

    await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
  });

  it("reports a member with no email rather than dropping them", async () => {
    const { main, member } = await scenario({ memberEmail: null });

    const report = await sweepReminders({ now: DUE_AT });

    expect(addressed()).toEqual([main.email]);
    expect(report.events[0].skipped).toEqual([
      expect.objectContaining({ name: member.name, reason: "NO_EMAIL" }),
    ]);
  });

  /**
   * A member who joined after the invitation went out has an address but no
   * credential, because credentials are issued on invite. Reported as its own
   * thing: the host's remedy is to re-send, not to go and ask for an address.
   */
  it("reports a member who has no credential yet, distinctly from one with no address", async () => {
    const { family } = await scenario();
    await createFamilyMember(family.id, {
      name: "Newcomer",
      email: "newcomer@example.test",
    });

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.to("newcomer@example.test")).toHaveLength(0);
    expect(report.events[0].skipped).toEqual([
      expect.objectContaining({
        name: "Newcomer",
        email: "newcomer@example.test",
        reason: "NO_CREDENTIAL",
      }),
    ]);
  });

  it("reminds an address once even when two members share a mailbox", async () => {
    const { family, main } = await scenario();
    await createFamilyMember(family.id, {
      name: "Meera again",
      email: main.email!.toUpperCase(),
    });

    await sweepReminders({ now: DUE_AT });

    expect(outbox.to(main.email!)).toHaveLength(1);
  });

  it("ignores a household whose invitation was revoked", async () => {
    const { main, invitation } = await scenario();
    await getDb()
      .update(invitations)
      .set({ revokedAt: new Date("2026-06-16T00:00:00.000Z") })
      .where(eq(invitations.id, invitation.id));

    await sweepReminders({ now: DUE_AT });

    expect(outbox.to(main.email!)).toHaveLength(0);
  });
});

describe("the 72-hour sweep — which events are due", () => {
  it("sends nothing before the send instant", async () => {
    await scenario();

    const report = await sweepReminders({ now: new Date(DUE_AT.getTime() - 1) });

    expect(outbox.sent).toHaveLength(0);
    expect(report.events).toHaveLength(0);
  });

  it("sends at exactly the send instant", async () => {
    await scenario();

    await sweepReminders({ now: DUE_AT });

    expect(outbox.sent.length).toBeGreaterThan(0);
  });

  it("sends nothing for a cancelled event", async () => {
    await scenario({ eventOverrides: { status: "CANCELLED" } });

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
    expect(report.events).toHaveLength(0);
    // Nor is a cycle claimed, so un-cancelling still leaves the reminder owed.
    const claims = await getDb().select().from(eventReminders);
    expect(claims).toHaveLength(0);
  });

  it("sends nothing for an unpublished draft", async () => {
    await scenario({ eventOverrides: { status: "DRAFT" } });

    await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
  });

  it("sends nothing for a soft-deleted event", async () => {
    await scenario({ eventOverrides: { deletedAt: new Date("2026-06-01T00:00:00.000Z") } });

    await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
  });

  it("reminds an event published inside the window on the next sweep", async () => {
    // The defined behaviour for an event less than 72 hours out: its send
    // instant is already behind us, so it is due now rather than never.
    const { main } = await scenario();
    const tenHoursBefore = new Date(STARTS_AT.getTime() - 10 * 3_600_000);

    const report = await sweepReminders({ now: tenHoursBefore });

    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(report.events[0].scheduledFor.toISOString()).toBe(DUE_AT.toISOString());
  });

  it("reminds an event published inside the window exactly once", async () => {
    await scenario();
    const tenHoursBefore = new Date(STARTS_AT.getTime() - 10 * 3_600_000);

    await sweepReminders({ now: tenHoursBefore });
    await sweepReminders({ now: new Date(STARTS_AT.getTime() - 9 * 3_600_000) });

    expect(outbox.sent).toHaveLength(2); // two members, once each
  });

  it("sends nothing once the event has started", async () => {
    await scenario();

    await sweepReminders({ now: STARTS_AT });

    expect(outbox.sent).toHaveLength(0);
  });

  it("sends nothing for an event with no start time", async () => {
    await scenario({ eventOverrides: { startsAt: null } });

    await sweepReminders({ now: DUE_AT });

    expect(outbox.sent).toHaveLength(0);
  });

  it("judges each event in its own zone, not the server's", async () => {
    // Two events at the same local hour in zones 10.5 hours apart. At the
    // instant the Chicago event is due, the Kolkata one is not.
    const { main: chicagoMember } = await scenario();
    const host = await createUser();
    const kolkata = await createEvent(host.id, {
      title: "Mehndi",
      startsAt: new Date("2026-06-20T12:30:00.000Z"), // 18:00 IST
      timezone: "Asia/Kolkata",
    });
    const guest = await createUser();
    const family = await createFamily(guest.id, { name: "The Shahs" });
    const shah = await createFamilyMember(family.id, {
      name: "Nikhil",
      email: "kolkata-guest@example.test",
    });
    const { invitation } = await createInvitation(kolkata.id, family.id);
    await createRsvp(kolkata.id, family.id, invitation.id, {
      attendance: [{ memberId: shah.id, status: "YES" }],
    });

    await sweepReminders({ now: new Date("2026-06-17T12:30:00.000Z") });

    // The Kolkata event's instant has come; Chicago's is 10.5 hours away.
    expect(addressed()).toEqual(["kolkata-guest@example.test"]);
    expect(outbox.to(chicagoMember.email!)).toHaveLength(0);
  });
});

describe("the 72-hour sweep — DST", () => {
  /**
   * The local hour is what the guest was promised, so the sweep's instant moves
   * with the zone rather than staying 72 fixed hours out. Expected instants
   * come from the published US Central offsets, not from the implementation.
   */
  it("holds the local hour across the spring-forward", async () => {
    // Event 18:00 CDT Tue 10 Mar 2026; reminder 18:00 CST Sat 7 Mar = 71 hours.
    const { main } = await scenario({
      eventOverrides: {
        startsAt: new Date("2026-03-10T23:00:00.000Z"),
        rsvpDeadline: new Date("2026-03-09T23:00:00.000Z"),
      },
    });
    const due = new Date("2026-03-08T00:00:00.000Z");

    const early = await sweepReminders({ now: new Date(due.getTime() - 1) });
    expect(early.events).toHaveLength(0);
    expect(outbox.sent).toHaveLength(0);

    const report = await sweepReminders({ now: due });

    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(report.events[0].scheduledFor.toISOString()).toBe(due.toISOString());
  });

  it("holds the local hour across the fall-back", async () => {
    // Event 18:00 CST Tue 3 Nov 2026; reminder 18:00 CDT Sat 31 Oct = 73 hours.
    const { main } = await scenario({
      eventOverrides: {
        startsAt: new Date("2026-11-04T00:00:00.000Z"),
        rsvpDeadline: new Date("2026-11-03T00:00:00.000Z"),
      },
    });
    const due = new Date("2026-10-31T23:00:00.000Z");

    const early = await sweepReminders({ now: new Date(due.getTime() - 1) });
    expect(early.events).toHaveLength(0);

    await sweepReminders({ now: due });

    expect(outbox.to(main.email!)).toHaveLength(1);
  });
});

describe("the 72-hour sweep — running it twice", () => {
  it("sends one reminder, not two", async () => {
    const { main, member } = await scenario();

    const first = await sweepReminders({ now: DUE_AT });
    const second = await sweepReminders({ now: new Date(DUE_AT.getTime() + 60_000) });

    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(outbox.to(member.email!)).toHaveLength(1);
    expect(first.sent).toBe(2);
    expect(second.sent).toBe(0);
    expect(second.events).toHaveLength(0);
  });

  it("holds off two sweeps running at the same time", async () => {
    // The scheduler's retry overlapping the run it is retrying. One claims the
    // cycle, the other finds it taken; neither duplicates.
    const { main, member } = await scenario();

    const [a, b] = await Promise.all([
      sweepReminders({ now: DUE_AT }),
      sweepReminders({ now: DUE_AT }),
    ]);

    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(outbox.to(member.email!)).toHaveLength(1);
    expect(a.sent + b.sent).toBe(2);
  });

  it("records the cycle before the message leaves, so a crash cannot duplicate", async () => {
    const { event } = await scenario();
    // A sender that dies on its first message, the way a process killed
    // mid-sweep does. The claim is already written, so nothing is re-sent.
    setEmailSender({
      async send() {
        throw new Error("process died");
      },
    });

    await expect(sweepReminders({ now: DUE_AT })).rejects.toThrow();

    const [claim] = await getDb()
      .select()
      .from(eventReminders)
      .where(eq(eventReminders.eventId, event.id));
    expect(claim).toBeDefined();
    const claimed = await getDb()
      .select()
      .from(eventReminderSends)
      .where(eq(eventReminderSends.reminderId, claim.id));
    expect(claimed.length).toBeGreaterThan(0);
    expect(claimed[0].sentAt).toBeNull();
  });

  it("resumes a cycle a crash left half-done, without re-sending", async () => {
    const { main, member, event } = await scenario();
    // A first sweep that got one member's message out and then died.
    let delivered = 0;
    setEmailSender({
      async send(message: EmailMessage) {
        if (delivered >= 1) throw new Error("process died");
        delivered += 1;
        await outbox.send(message);
      },
    });
    await expect(sweepReminders({ now: DUE_AT })).rejects.toThrow();
    const after = outbox.sent.map((m) => m.to);
    expect(after).toHaveLength(1);

    // The scheduler runs again. The address already reached is not reached
    // twice; the one that never heard, does.
    setEmailSender(outbox);
    const report = await sweepReminders({ now: new Date(DUE_AT.getTime() + 60_000) });

    expect(report.events[0].outcome).toBe("RESUMED");
    expect(outbox.sent).toHaveLength(2);
    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(outbox.to(member.email!)).toHaveLength(1);
    const [claim] = await getDb()
      .select()
      .from(eventReminders)
      .where(eq(eventReminders.eventId, event.id));
    expect(claim.completedAt).not.toBeNull();
  });
});

describe("the 72-hour sweep — re-checked immediately before dispatch", () => {
  it("does not remind a household that changed to NO after being selected", async () => {
    const { event } = await scenario();
    // Named so it sorts after "The Patels": households are dispatched in name
    // order, so this one's messages come after the first household's, which is
    // what gives the change below something to land in front of.
    const second = await alsoInvited(event.id, {
      name: "The Zhous",
      email: "zhou@example.test",
    });

    // The change lands while the sweep is mid-flight: the first message out is
    // what flips the second household's answer. Only a re-check immediately
    // before dispatch can catch it.
    const flipping: EmailSender = {
      async send(message: EmailMessage) {
        await outbox.send(message);
        await getDb()
          .update(rsvps)
          .set({ status: "NO" })
          .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, second.family.id)));
      },
    };
    setEmailSender(flipping);

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.to("zhou@example.test")).toHaveLength(0);
    const skips = report.events[0].skipped;
    expect(skips).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: "RSVP_CHANGED" })]),
    );
  });

  it("does not remind a household whose invitation is withdrawn mid-sweep", async () => {
    const { event } = await scenario();
    const second = await alsoInvited(event.id, {
      name: "The Zhous",
      email: "zhou@example.test",
    });

    const revoking: EmailSender = {
      async send(message: EmailMessage) {
        await outbox.send(message);
        await getDb()
          .update(invitations)
          .set({ revokedAt: new Date("2026-06-17T23:30:00.000Z") })
          .where(eq(invitations.id, second.invitation.id));
      },
    };
    setEmailSender(revoking);

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.to("zhou@example.test")).toHaveLength(0);
    expect(report.events[0].skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: "REVOKED" })]),
    );
  });

  it("stops dispatching when the event is cancelled mid-sweep", async () => {
    const { event } = await scenario();
    await alsoInvited(event.id, { name: "The Novaks", email: "novak@example.test" });

    const cancelling: EmailSender = {
      async send(message: EmailMessage) {
        await outbox.send(message);
        await getDb().update(events).set({ status: "CANCELLED" }).where(eq(events.id, event.id));
      },
    };
    setEmailSender(cancelling);

    const report = await sweepReminders({ now: DUE_AT });

    // One message was already gone before the cancellation; nothing after it.
    expect(outbox.sent).toHaveLength(1);
    expect(report.events[0].outcome).toBe("CANCELLED");
  });
});

describe("the 72-hour sweep — a refused address", () => {
  it("reports the refusal and reminds everyone else", async () => {
    const { main, member } = await scenario();
    const refusing: EmailSender = {
      async send(message: EmailMessage) {
        if (message.to === member.email) {
          throw new EmailSendError({
            recipient: message.to,
            retryable: false,
            detail: "mailbox does not exist",
          });
        }
        await outbox.send(message);
      },
    };
    setEmailSender(refusing);

    const report = await sweepReminders({ now: DUE_AT });

    expect(outbox.to(main.email!)).toHaveLength(1);
    expect(report.events[0].skipped).toEqual([
      expect.objectContaining({ email: member.email, reason: "SEND_FAILED", retryable: false }),
    ]);
  });

  it("never retries an address the provider will never accept", async () => {
    const { member } = await scenario();
    setEmailSender({
      async send(message: EmailMessage) {
        if (message.to === member.email) {
          throw new EmailSendError({
            recipient: message.to,
            retryable: false,
            detail: "mailbox does not exist",
          });
        }
        await outbox.send(message);
      },
    });
    await sweepReminders({ now: DUE_AT });

    setEmailSender(outbox);
    await sweepReminders({ now: new Date(DUE_AT.getTime() + 60_000) });

    expect(outbox.to(member.email!)).toHaveLength(0);
  });

  it("tries again on the next sweep when the provider said it was worth it", async () => {
    const { member } = await scenario();
    setEmailSender({
      async send(message: EmailMessage) {
        if (message.to === member.email) {
          throw new EmailSendError({
            recipient: message.to,
            retryable: true,
            detail: "provider unavailable",
          });
        }
        await outbox.send(message);
      },
    });
    const first = await sweepReminders({ now: DUE_AT });
    expect(first.events[0].skipped).toEqual([
      expect.objectContaining({ reason: "SEND_FAILED", retryable: true }),
    ]);

    setEmailSender(outbox);
    await sweepReminders({ now: new Date(DUE_AT.getTime() + 60_000) });

    expect(outbox.to(member.email!)).toHaveLength(1);
  });
});
