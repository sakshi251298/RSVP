import { describe, it, expect } from "vitest";
import { POST as createEvent } from "@/app/api/v1/events/route";
import { POST as createFamily } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import { POST as inviteFamily } from "@/app/api/v1/events/[id]/invitations/route";
import { setEmailSender } from "@/email";
import { EmailSendError } from "@/email/resend";
import type { EmailMessage, EmailSender } from "@/email/port";
import { callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";

/**
 * What happens to a household when one of its addresses is refused.
 *
 * Until this ticket the only sender in the suite was a fake that cannot fail,
 * so the fan-out's promise — "returns the report rather than throwing on a
 * failed send" — was never once exercised. With a real provider behind the
 * port it matters a great deal: a single bad address must not cost the rest of
 * the household its invitation, and the host must be told which one failed
 * instead of receiving a 500 that names nobody.
 */

/** Fails for the addresses it is told to fail for, and records the rest. */
class PartlyBrokenSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  constructor(
    private readonly failFor: (message: EmailMessage) => EmailSendError | undefined,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const failure = this.failFor(message);
    if (failure) throw failure;
    this.sent.push(message);
  }
}

function rejected(recipient: string, retryable: boolean): EmailSendError {
  return new EmailSendError({
    recipient,
    retryable,
    status: retryable ? 503 : 422,
    detail: retryable ? "the provider is unavailable" : "invalid to field",
  });
}

const eventPayload = {
  title: "Diwali at ours",
  startsAt: "2027-11-08T18:00:00.000Z",
  timezone: "America/Chicago",
  rsvpDeadline: "2027-11-01T05:00:00.000Z",
  maxPartySize: 8,
  status: "PUBLISHED",
};

async function household(members: Record<string, unknown>[]) {
  const user = await createUser();
  const { body: event } = await callJson(createEvent, {
    url: "/api/v1/events",
    json: eventPayload,
    token: user.token,
  });
  const { body: family } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name: "The Patels" },
    token: user.token,
  });
  for (const member of members) {
    await callJson(addMember, {
      url: `/api/v1/families/${family.id}/members`,
      params: { id: family.id },
      json: member,
      token: user.token,
    });
  }
  return { user, event, family };
}

function invite(
  user: { token: string },
  eventId: string,
  familyId: string,
): ReturnType<typeof callJson> {
  return callJson(inviteFamily, {
    url: `/api/v1/events/${eventId}/invitations`,
    params: { id: eventId },
    json: { familyId },
    token: user.token,
  });
}

describe("when the provider refuses one address", () => {
  it("still sends to everyone else in the household", async () => {
    const { user, event, family } = await household([
      { name: "Asha", email: "asha@example.test" },
      { name: "Bad", email: "bounce@example.test" },
      { name: "Ravi", email: "ravi@example.test" },
    ]);
    const sender = new PartlyBrokenSender((m) =>
      m.to === "bounce@example.test" ? rejected(m.to, false) : undefined,
    );
    setEmailSender(sender);

    const { status } = await invite(user, event.id, family.id);

    expect(status).toBe(201);
    // Ravi comes after the refused address: a throw would have cost him his
    // invitation entirely.
    expect(sender.sent.map((m) => m.to)).toEqual(
      expect.arrayContaining(["asha@example.test", "ravi@example.test"]),
    );
  });

  it("reports the failed recipient to the host rather than throwing", async () => {
    const { user, event, family } = await household([
      { name: "Asha", email: "asha@example.test" },
      { name: "Bad", email: "bounce@example.test" },
    ]);
    setEmailSender(
      new PartlyBrokenSender((m) =>
        m.to === "bounce@example.test" ? rejected(m.to, false) : undefined,
      ),
    );

    const { body } = await invite(user, event.id, family.id);

    const failed = body.delivery.skipped.filter(
      (s: { reason: string }) => s.reason === "SEND_FAILED",
    );
    expect(failed).toHaveLength(1);
    expect(failed[0].name).toBe("Bad");
    expect(body.delivery.emailed.map((e: { email: string }) => e.email)).not.toContain(
      "bounce@example.test",
    );
  });

  it("says whether the host can usefully re-invite, which is the only thing they can act on", async () => {
    const { user, event, family } = await household([
      { name: "Asha", email: "asha@example.test" },
      { name: "Flaky", email: "flaky@example.test" },
    ]);
    setEmailSender(
      new PartlyBrokenSender((m) =>
        m.to === "flaky@example.test" ? rejected(m.to, true) : undefined,
      ),
    );

    const { body } = await invite(user, event.id, family.id);

    const failed = body.delivery.skipped.find(
      (s: { reason: string }) => s.reason === "SEND_FAILED",
    );
    expect(failed.retryable).toBe(true);
  });

  /**
   * This test used to be about the *owner's* message, because the owner held
   * the household's one credential. That was the defect: when a host builds
   * households for their guests the owner is the host, so the credential never
   * reached anybody invited.
   *
   * The failure that matters now is a member's own message, which is the only
   * thing that can answer in that member's name. Losing it silently leaves a
   * guest who cannot reply and a host who believes the invitation went out.
   */
  it("reports a member's failed message, so nobody thinks that person can answer", async () => {
    const { user, event, family } = await household([
      { name: "Asha", email: "asha@example.test" },
      { name: "Ravi", email: "ravi@example.test" },
    ]);
    setEmailSender(
      new PartlyBrokenSender((m) =>
        m.to === "asha@example.test" ? rejected(m.to, true) : undefined,
      ),
    );

    const { status, body } = await invite(user, event.id, family.id);

    expect(status).toBe(201);
    // Asha is the household's main member, so hers was the credential that
    // could have answered for everybody — and it is reported as not sent.
    expect(body.delivery.responseLinksSentTo).toEqual(["ravi@example.test"]);
    const failed = body.delivery.skipped.find(
      (s: { reason: string }) => s.reason === "SEND_FAILED",
    );
    expect(failed).toBeDefined();
    expect(failed.email).toBe("asha@example.test");
    // And the host is told nothing about their own address, because nothing
    // was ever sent there.
    expect(JSON.stringify(body.delivery)).not.toContain(user.email);
  });
});
