import { describe, it, expect, vi, afterEach } from "vitest";
import {
  LoggingEmailSender,
  getEmailSender,
  resetEmailSender,
  setEmailSender,
} from "@/email";
import { FakeEmailSender } from "@/email/fake";
import {
  memberInvitationEmail,
  primaryMemberInvitationEmail,
} from "@/email/messages";

/**
 * The port itself, away from the database. Two things matter here: the
 * application never reaches for a provider SDK (the default is a logging
 * sender, installed by nothing and depending on nothing), and the two message
 * builders differ in the one way that counts.
 *
 * Since KAN-44 that difference is no longer "who gets a link" — everybody
 * invited gets one, because everybody answers for themselves. It is *reach*:
 * the main member's link can answer for the household, and nobody else's can.
 */

afterEach(() => {
  resetEmailSender();
  vi.restoreAllMocks();
});

const context = {
  eventTitle: "Diwali at ours",
  hostName: "Sakshi",
  householdName: "The Patels",
  recipientName: "Asha",
};

describe("the outbound email port", () => {
  it("falls back to a sender that logs rather than one that silently drops", async () => {
    // The suite's own setup installs a fake; clear it to see the real default.
    resetEmailSender();
    const logged = vi.spyOn(console, "info").mockImplementation(() => {});

    const sender = getEmailSender();
    expect(sender).toBeInstanceOf(LoggingEmailSender);

    await sender.send({
      to: "asha@example.test",
      subject: "Hi",
      text: "body",
    });
    expect(logged).toHaveBeenCalled();
    expect(String(logged.mock.calls[0][0])).toContain("asha@example.test");
  });

  it("sends through whatever implementation is installed", async () => {
    const fake = new FakeEmailSender();
    setEmailSender(fake);

    await getEmailSender().send({
      to: "ravi@example.test",
      subject: "Hi",
      text: "body",
    });

    expect(fake.sent).toEqual([
      { to: "ravi@example.test", subject: "Hi", text: "body" },
    ]);
  });
});

describe("the two message kinds", () => {
  it("gives every member a response link of their own, not just the main one", () => {
    const primary = primaryMemberInvitationEmail(
      "meera@example.test",
      "MEERA-TOKEN",
      context,
    );
    const member = memberInvitationEmail("asha@example.test", "ASHA-TOKEN", {
      ...context,
      primaryLabel: "Meera",
    });

    expect(primary.text).toContain("/invite/MEERA-TOKEN");
    expect(member.text).toContain("/invite/ASHA-TOKEN");
    // The defect this ticket fixes: a member's message must never be only a
    // read-only view of somebody else's invitation.
    expect(member.text).not.toContain("MEERA-TOKEN");
    expect(primary.text).not.toContain("ASHA-TOKEN");
  });

  it("says how far each link reaches, and they differ in exactly that", () => {
    const primary = primaryMemberInvitationEmail("meera@example.test", "R", context);
    const member = memberInvitationEmail("asha@example.test", "V", {
      ...context,
      primaryLabel: "Meera",
    });

    expect(primary.text).toContain("everyone in The Patels");
    expect(member.text).toContain("you and nobody else");
    // And it names who else can answer over the top of them, so a member who
    // finds their answer already filled in knows where it came from.
    expect(member.text).toContain("Meera");
  });

  it("falls back to a description when the household has no named main member", () => {
    const member = memberInvitationEmail("asha@example.test", "V", {
      ...context,
      primaryLabel: null,
    });

    expect(member.text).toContain("The first person in your household");
  });

  it("says the same thing about the event in both", () => {
    const primary = primaryMemberInvitationEmail("meera@example.test", "R", context);
    const member = memberInvitationEmail("asha@example.test", "V", {
      ...context,
      primaryLabel: "Meera",
    });

    expect(primary.subject).toBe(member.subject);
    for (const message of [primary, member]) {
      expect(message.text).toContain("Diwali at ours");
      expect(message.text).toContain("The Patels");
    }
  });
});
