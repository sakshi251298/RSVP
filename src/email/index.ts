import type { EmailMessage, EmailSender } from "@/email/port";

export type { EmailMessage, EmailSender } from "@/email/port";

/**
 * The one place the application resolves a sender.
 *
 * A process-wide singleton with a setter, rather than a parameter threaded
 * through every service: the sender is infrastructure, chosen once at the edge,
 * and passing it down would put a transport in the signature of every function
 * that happens to send mail. Tests replace it in `beforeEach`; nothing else in
 * the suite is mocked.
 *
 * The default is a logging sender. This ticket adds no provider dependency on
 * purpose — a real adapter (managed email, per the stack decision) implements
 * `EmailSender` and is installed here, and the rest of the codebase does not
 * change when it arrives.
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

let sender: EmailSender | undefined;

export function getEmailSender(): EmailSender {
  sender ??= new LoggingEmailSender();
  return sender;
}

export function setEmailSender(next: EmailSender): void {
  sender = next;
}

/** Back to the default. Used by tests that want to prove the default exists. */
export function resetEmailSender(): void {
  sender = undefined;
}
