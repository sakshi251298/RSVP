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
  ownerInvitationEmail,
} from "@/email/messages";

/**
 * The port itself, away from the database. Two things matter here: the
 * application never reaches for a provider SDK (the default is a logging
 * sender, installed by nothing and depending on nothing), and the two message
 * builders differ in the one way that counts.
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
  it("puts the response link in the owner's message and nowhere else", () => {
    const owner = ownerInvitationEmail("meera@example.test", "RESPONSE-TOKEN", context);
    const member = memberInvitationEmail("asha@example.test", "VIEW-TOKEN", {
      ...context,
      ownerLabel: "Meera",
    });

    expect(owner.text).toContain("/invite/RESPONSE-TOKEN");
    expect(member.text).toContain("/invite/VIEW-TOKEN");
    expect(member.text).not.toContain("RESPONSE-TOKEN");
  });

  it("says the same thing about the event in both", () => {
    const owner = ownerInvitationEmail("meera@example.test", "R", context);
    const member = memberInvitationEmail("asha@example.test", "V", {
      ...context,
      ownerLabel: "Meera",
    });

    expect(owner.subject).toBe(member.subject);
    for (const message of [owner, member]) {
      expect(message.text).toContain("Diwali at ours");
      expect(message.text).toContain("The Patels");
    }
  });
});
