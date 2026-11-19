/**
 * The outbound email port.
 *
 * Email is the one genuine external dependency in this scope, so it enters the
 * application through an interface rather than a provider SDK call buried in a
 * request handler. Three things follow from that, and all three are the reason
 * the port exists:
 *
 *   - tests assert on the *messages*, not on a mocked client;
 *   - swapping a provider later touches one adapter file and nothing else;
 *   - no request handler ever holds an API key or a transport.
 *
 * Deliberately minimal: a recipient, a subject, and a body. Anything a provider
 * needs beyond that (templates, tracking, attachments) belongs in the adapter
 * that implements this interface, not in the shape the domain speaks.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  /** Plain text. The only body this ticket sends; HTML is an adapter concern. */
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}
