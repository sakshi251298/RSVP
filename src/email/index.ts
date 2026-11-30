import type { EmailMessage, EmailSender } from "@/email/port";
import { ResendEmailSender } from "@/email/resend";

export type { EmailMessage, EmailSender } from "@/email/port";
export { EmailSendError, ResendEmailSender } from "@/email/resend";

/**
 * The one place the application resolves a sender.
 *
 * A process-wide singleton with a setter, rather than a parameter threaded
 * through every service: the sender is infrastructure, chosen once at the edge,
 * and passing it down would put a transport in the signature of every function
 * that happens to send mail. Tests replace it in `beforeEach`; nothing else in
 * the suite is mocked.
 *
 * The default is whatever `selectEmailSender` makes of the environment: Resend
 * in production, a logging sender in dev, and never a network sender under
 * test. The adapter arrived without a single change outside this directory,
 * which is what the port was for.
 */

/**
 * Dev and test default: writes what would have been sent and drops it.
 *
 * Silence would be worse than noise here. A developer running the app locally
 * needs the invitation link, because there is no inbox to open, and a sender
 * that quietly discarded messages would make a broken fan-out look like a
 * working one.
 */
export class LoggingEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    console.info(
      `[email] to=${message.to} subject=${JSON.stringify(message.subject)}\n${message.text}`,
    );
  }
}

/**
 * Which sender a deployment gets, as a pure function of its environment.
 *
 * Pure and exported so the choice can be asserted directly, because it can go
 * wrong silently in both directions: a production deploy that logs invitations
 * instead of sending them looks perfectly healthy and delivers nothing, and a
 * test run that resolved the real adapter would send live mail from CI. Two
 * rules follow, and they are the reason this is a function and not a lazy
 * `??=`:
 *
 *   - `test` can never resolve a network sender, whatever the environment
 *     holds. The suite installs `FakeEmailSender` over this anyway; that is
 *     belt, and this is braces.
 *   - `production` with no key *throws*. Falling back to logging there would
 *     turn a missing credential into invitations that nobody receives and no
 *     error anybody sees — the one failure mode this whole feature exists to
 *     avoid.
 *
 * `EMAIL_TRANSPORT` overrides the default for either direction: a developer who
 * wants to send one real message should not have to claim to be production, and
 * a production deploy standing up before the sending domain is verified should
 * be able to say so out loud rather than by omission.
 */
export function selectEmailSender(environment: NodeJS.ProcessEnv = process.env): EmailSender {
  const configured = environment.EMAIL_TRANSPORT?.trim().toLowerCase();
  const isTest = environment.NODE_ENV === "test";
  const isProduction = environment.NODE_ENV === "production";

  if (configured !== undefined && configured.length > 0) {
    if (configured === "log") return new LoggingEmailSender();
    if (configured === "resend") {
      // Even an explicit request cannot put a network sender in a test run.
      return isTest ? new LoggingEmailSender() : resend(environment);
    }
    throw new Error(
      `EMAIL_TRANSPORT is set to an unknown transport. Use "resend" or "log", ` +
        `or leave it unset to follow NODE_ENV.`,
    );
  }

  if (isProduction) return resend(environment);
  return new LoggingEmailSender();
}

/**
 * Build the Resend adapter, or say exactly which variable is missing — and say
 * it without quoting any value, since one of the two is the credential.
 */
function resend(environment: NodeJS.ProcessEnv): ResendEmailSender {
  const apiKey = environment.RESEND_API_KEY?.trim();
  const from = environment.RESEND_FROM?.trim();

  if (!apiKey) {
    throw new Error(
      "RESEND_API_KEY is not set, so no invitation or reminder can be delivered. " +
        "Set it, or set EMAIL_TRANSPORT=log to run without sending mail.",
    );
  }
  if (!from) {
    throw new Error(
      "RESEND_FROM is not set. Resend rejects a send with no verified sending " +
        "address, so every message would fail at the provider.",
    );
  }

  return new ResendEmailSender({ apiKey, from });
}

let sender: EmailSender | undefined;

export function getEmailSender(): EmailSender {
  sender ??= selectEmailSender();
  return sender;
}

export function setEmailSender(next: EmailSender): void {
  sender = next;
}

/** Back to the default. Used by tests that want to prove the default exists. */
export function resetEmailSender(): void {
  sender = undefined;
}
