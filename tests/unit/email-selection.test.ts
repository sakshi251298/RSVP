import { describe, it, expect, afterEach } from "vitest";
import {
  LoggingEmailSender,
  getEmailSender,
  resetEmailSender,
  selectEmailSender,
} from "@/email";
import { ResendEmailSender } from "@/email/resend";

/**
 * Which sender a given deployment gets.
 *
 * This is the half of the ticket that can go wrong silently in both
 * directions: production that logs invitations instead of sending them looks
 * healthy and delivers nothing, and a test suite that resolves the real
 * adapter sends live mail from CI. So the choice is a pure function of the
 * environment, tested directly, rather than a condition buried in a lazy
 * singleton.
 */

const KEYS = ["NODE_ENV", "EMAIL_TRANSPORT", "RESEND_API_KEY", "RESEND_FROM"] as const;

function env(overrides: Partial<Record<(typeof KEYS)[number], string>>) {
  return { ...overrides } as NodeJS.ProcessEnv;
}

afterEach(() => {
  resetEmailSender();
});

describe("selecting a sender from the environment", () => {
  it("uses Resend in production", () => {
    const sender = selectEmailSender(
      env({
        NODE_ENV: "production",
        RESEND_API_KEY: "re_live_key",
        RESEND_FROM: "RSVP <invites@example.test>",
      }),
    );

    expect(sender).toBeInstanceOf(ResendEmailSender);
  });

  it("logs in development, even when a key happens to be present", () => {
    const sender = selectEmailSender(
      env({
        NODE_ENV: "development",
        RESEND_API_KEY: "re_live_key",
        RESEND_FROM: "RSVP <invites@example.test>",
      }),
    );

    expect(sender).toBeInstanceOf(LoggingEmailSender);
  });

  it("never resolves a network sender under test, whatever the environment holds", () => {
    const sender = selectEmailSender(
      env({
        NODE_ENV: "test",
        RESEND_API_KEY: "re_live_key",
        RESEND_FROM: "RSVP <invites@example.test>",
      }),
    );

    expect(sender).not.toBeInstanceOf(ResendEmailSender);
    expect(sender).toBeInstanceOf(LoggingEmailSender);
  });

  it("refuses to start a production deploy with no key, rather than dropping invitations", () => {
    expect(() =>
      selectEmailSender(env({ NODE_ENV: "production", RESEND_FROM: "a@example.test" })),
    ).toThrow(/RESEND_API_KEY/);
  });

  it("refuses a production deploy with a key and no sending address", () => {
    expect(() =>
      selectEmailSender(env({ NODE_ENV: "production", RESEND_API_KEY: "re_live_key" })),
    ).toThrow(/RESEND_FROM/);
  });

  it("keeps the key out of the message when it complains about configuration", () => {
    const error = (() => {
      try {
        selectEmailSender(env({ NODE_ENV: "production", RESEND_API_KEY: "re_live_SECRET" }));
      } catch (e: unknown) {
        return e as Error;
      }
      throw new Error("expected a throw");
    })();

    expect(error.message).not.toContain("re_live_SECRET");
  });

  it("lets a developer opt in to Resend explicitly without pretending to be production", () => {
    const sender = selectEmailSender(
      env({
        NODE_ENV: "development",
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "re_live_key",
        RESEND_FROM: "RSVP <invites@example.test>",
      }),
    );

    expect(sender).toBeInstanceOf(ResendEmailSender);
  });

  it("lets production opt out, so a deploy can be brought up before mail is wired", () => {
    const sender = selectEmailSender(
      env({ NODE_ENV: "production", EMAIL_TRANSPORT: "log" }),
    );

    expect(sender).toBeInstanceOf(LoggingEmailSender);
  });

  it("rejects a transport name it does not know rather than guessing", () => {
    expect(() =>
      selectEmailSender(env({ NODE_ENV: "production", EMAIL_TRANSPORT: "sendmail" })),
    ).toThrow(/EMAIL_TRANSPORT/);
  });
});

describe("the resolved default", () => {
  it("is what the environment selects", () => {
    resetEmailSender();
    // The suite runs with NODE_ENV=test, so this is the logging sender — and
    // the assertion that matters is the negative one.
    expect(getEmailSender()).not.toBeInstanceOf(ResendEmailSender);
  });
});
