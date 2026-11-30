import type { EmailMessage, EmailSender } from "@/email/port";

/**
 * The Resend adapter: the one file in this codebase that knows a provider
 * exists.
 *
 * It speaks Resend's REST API over `fetch` rather than wrapping the `resend`
 * SDK, for two reasons. The provider surface this app needs is a single POST
 * with four fields, so a dependency would buy a thin wrapper around the request
 * below and a mock-the-client testing style — exactly what the port was built
 * to avoid. And with `fetch` injected, the adapter's tests describe the request
 * it would make instead of asserting against a stubbed SDK object, so CI can
 * never dial api.resend.com by accident.
 *
 * Everything a provider needs beyond the port's three fields — the verified
 * sending address, the API key — is configured here and nowhere else.
 */

/** Resend's send endpoint. One POST; the whole provider surface we use. */
const RESEND_SEND_URL = "https://api.resend.com/emails";

/**
 * The HTTP call the adapter makes, narrowed to what it actually uses so a test
 * can supply two lines instead of implementing `fetch`.
 */
export type HttpTransport = (url: string, init: RequestInit) => Promise<Response>;

/**
 * A send that did not happen, and whether trying again could change that.
 *
 * The distinction is the whole point of the class. A reminder sweep that
 * treated "Resend returned 503" the same as "that address is malformed" would
 * either abandon mail it could have delivered or retry a request that will
 * never succeed. `retryable` is the only thing a caller has to look at.
 *
 * What it deliberately does *not* carry: the API key, or the request that was
 * sent (which holds the key in a header). Only the recipient, the status, and
 * the provider's own complaint — enough to act on, nothing to leak. A 401 is
 * precisely when somebody is tempted to print the credential that was refused.
 */
export class EmailSendError extends Error {
  override readonly name = "EmailSendError";
  /** True when the same message, sent again later, might succeed. */
  readonly retryable: boolean;
  /** The provider's HTTP status, or undefined when it never answered. */
  readonly status?: number;
  /** The provider's response body, truncated. Never the request. */
  readonly body?: string;
  readonly recipient: string;

  constructor(init: {
    recipient: string;
    retryable: boolean;
    status?: number;
    body?: string;
    detail: string;
    cause?: unknown;
  }) {
    super(
      `Email to ${init.recipient} was not sent${
        init.status === undefined ? "" : ` (HTTP ${init.status})`
      }: ${init.detail}`,
      { cause: init.cause },
    );
    this.retryable = init.retryable;
    this.status = init.status;
    this.body = init.body;
    this.recipient = init.recipient;
  }
}

/**
 * Retry only what retrying could fix.
 *
 * 429 and 5xx are the provider's problem and are expected to pass. Every other
 * refusal is this request being wrong — a bad address, a revoked key, an
 * unverified sending domain — and no amount of retrying makes it right. A
 * transport that threw (DNS, reset connection, timeout) never reached Resend at
 * all, so it is retryable too.
 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** The provider's complaint, in a form safe to put in a message. */
function describeFailure(status: number, body: string): string {
  const trimmed = body.trim().slice(0, 500);
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && "message" in parsed) {
      const message = (parsed as { message: unknown }).message;
      if (typeof message === "string" && message.length > 0) return message;
    }
  } catch {
    // Not JSON. The raw body is the best description available.
  }
  return trimmed.length > 0 ? trimmed : `the provider refused it with ${status}`;
}

export interface ResendEmailSenderOptions {
  /** `RESEND_API_KEY`. Held here, never logged, never thrown. */
  apiKey: string;
  /** A verified sending address, e.g. `RSVP <invites@example.com>`. */
  from: string;
  /** Injected in tests. Defaults to the platform `fetch`. */
  transport?: HttpTransport;
}

export class ResendEmailSender implements EmailSender {
  readonly #apiKey: string;
  readonly #from: string;
  readonly #transport: HttpTransport;

  constructor(options: ResendEmailSenderOptions) {
    this.#apiKey = options.apiKey;
    this.#from = options.from;
    this.#transport =
      options.transport ?? ((url, init) => fetch(url, init));
  }

  async send(message: EmailMessage): Promise<void> {
    let response: Response;
    try {
      response = await this.#transport(RESEND_SEND_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: this.#from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
        }),
      });
    } catch (cause) {
      // Never reached the provider: DNS, a reset connection, a timeout. The
      // cause is kept, but it is not interpolated into the message — a thrown
      // fetch error can carry the request, and the request carries the key.
      throw new EmailSendError({
        recipient: message.to,
        retryable: true,
        detail: "the provider could not be reached",
        cause,
      });
    }

    if (response.ok) return;

    // Read the body before deciding what to say: Resend's own explanation is
    // the most useful half of the error, and it is the provider's words, not
    // anything this process holds.
    let body = "";
    try {
      body = await response.text();
    } catch {
      // A body that cannot be read changes nothing about the status.
    }

    throw new EmailSendError({
      recipient: message.to,
      retryable: isRetryableStatus(response.status),
      status: response.status,
      body: body.trim().slice(0, 500) || undefined,
      detail: describeFailure(response.status, body),
    });
  }
}
