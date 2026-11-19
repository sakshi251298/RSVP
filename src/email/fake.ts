import type { EmailMessage, EmailSender } from "@/email/port";

/**
 * The sender tests assert against. It keeps every message it was handed, in
 * order, so a test can say what the household actually received — including
 * what each body does *not* contain, which is how the owner-only rule is
 * proved.
 */
export class FakeEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  to(address: string): EmailMessage[] {
    return this.sent.filter((m) => m.to === address);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
