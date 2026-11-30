import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EmailSendError, ResendEmailSender } from "@/email/resend";

/**
 * The Resend adapter, with no Resend account in sight.
 *
 * The adapter is handed its transport, so these tests describe the HTTP request
 * it *would* make and the failures it turns into something a caller can act on.
 * Nothing here touches the network, and the guard below makes that structural
 * rather than a promise: `globalThis.fetch` is replaced with a spy that throws,
 * so an adapter that ever fell back to the ambient fetch would fail the suite
 * instead of quietly dialling api.resend.com from CI.
 */

let ambientFetch: typeof globalThis.fetch;

beforeEach(() => {
  ambientFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(() => {
    throw new Error("a test reached for the network");
  }) as unknown as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = ambientFetch;
});

/** A transport that records what it was asked to send and answers as told. */
function stubTransport(reply: Response | (() => Response | Promise<Response>)) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const transport = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return typeof reply === "function" ? await reply() : reply;
  };
  return { calls, transport };
}

function accepted(): Response {
  return new Response(JSON.stringify({ id: "re_123" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const message = {
  to: "asha@example.test",
  subject: "You are invited",
  text: "Open the link.",
};

const config = {
  apiKey: "re_live_SUPERSECRET",
  from: "RSVP <invites@example.test>",
};

describe("the Resend adapter", () => {
  it("posts the message to the Resend send endpoint", async () => {
    const { calls, transport } = stubTransport(accepted());
    const sender = new ResendEmailSender({ ...config, transport });

    await sender.send(message);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: "RSVP <invites@example.test>",
      to: ["asha@example.test"],
      subject: "You are invited",
      text: "Open the link.",
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("authenticates with the configured key", async () => {
    const { calls, transport } = stubTransport(accepted());

    await new ResendEmailSender({ ...config, transport }).send(message);

    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("authorization")).toBe("Bearer re_live_SUPERSECRET");
    expect(headers.get("content-type")).toBe("application/json");
  });
});

/**
 * A reminder sweep that treats "the provider was briefly unavailable" and "that
 * address does not exist" the same way either gives up on mail it could have
 * delivered or hammers a request that will never succeed. So the adapter does
 * not merely fail — it says which kind of failure this was.
 */
describe("when Resend refuses the message", () => {
  function rejecting(status: number, body: string): HttpTransportStub {
    return stubTransport(
      () =>
        new Response(body, {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
  }

  type HttpTransportStub = ReturnType<typeof stubTransport>;

  it("throws rather than swallowing a rejected send", async () => {
    const { transport } = rejecting(422, JSON.stringify({ message: "invalid to" }));
    const sender = new ResendEmailSender({ ...config, transport });

    await expect(sender.send(message)).rejects.toBeInstanceOf(EmailSendError);
  });

  it("marks a provider-side failure retryable", async () => {
    for (const status of [429, 500, 502, 503]) {
      const { transport } = rejecting(status, "upstream unhappy");
      const sender = new ResendEmailSender({ ...config, transport });

      const error = await sender.send(message).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EmailSendError);
      expect((error as EmailSendError).retryable).toBe(true);
      expect((error as EmailSendError).status).toBe(status);
    }
  });

  it("marks a rejected message not retryable", async () => {
    for (const status of [400, 403, 404, 422]) {
      const { transport } = rejecting(status, "nope");
      const sender = new ResendEmailSender({ ...config, transport });

      const error = await sender.send(message).catch((e: unknown) => e);
      expect((error as EmailSendError).retryable).toBe(false);
    }
  });

  it("treats a transport that never answered as retryable", async () => {
    const transport = async (): Promise<Response> => {
      throw new Error("ECONNRESET");
    };
    const sender = new ResendEmailSender({ ...config, transport });

    const error = await sender.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect((error as EmailSendError).retryable).toBe(true);
    expect((error as EmailSendError).cause).toBeInstanceOf(Error);
  });

  it("names the recipient and the provider's complaint, so the failure is actionable", async () => {
    const { transport } = rejecting(422, JSON.stringify({ message: "invalid to field" }));
    const sender = new ResendEmailSender({ ...config, transport });

    const error = (await sender.send(message).catch((e: unknown) => e)) as EmailSendError;
    expect(error.message).toContain("asha@example.test");
    expect(error.message).toContain("invalid to field");
  });
});

/**
 * The key is the one value in this adapter that must never leave it. A 401 from
 * Resend is exactly the moment somebody is tempted to print the key they sent,
 * so that is the case under test.
 */
describe("the API key", () => {
  it("appears in neither the error nor its stack when Resend rejects it", async () => {
    const { transport } = stubTransport(
      () => new Response(JSON.stringify({ message: "API key is invalid" }), { status: 401 }),
    );
    const sender = new ResendEmailSender({ ...config, transport });

    const error = (await sender.send(message).catch((e: unknown) => e)) as EmailSendError;
    const everythingTheErrorCarries = [
      error.message,
      String(error.stack),
      JSON.stringify(error.body),
      JSON.stringify(error),
    ].join("\n");

    expect(everythingTheErrorCarries).not.toContain("re_live_SUPERSECRET");
  });

  it("stays out of anything the adapter logs", async () => {
    const written: string[] = [];
    for (const stream of ["info", "warn", "error", "log", "debug"] as const) {
      vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
        written.push(args.map(String).join(" "));
      });
    }

    const { transport } = stubTransport(
      () => new Response("denied", { status: 401 }),
    );
    const sender = new ResendEmailSender({ ...config, transport });
    await sender.send(message).catch(() => {});
    await new ResendEmailSender({ ...config, transport: stubTransport(accepted()).transport })
      .send(message)
      .catch(() => {});

    vi.restoreAllMocks();
    expect(written.join("\n")).not.toContain("re_live_SUPERSECRET");
  });

  it("is not enumerable on the instance, so a dump of the sender cannot leak it", () => {
    const sender = new ResendEmailSender(config);

    expect(JSON.stringify(sender)).not.toContain("re_live_SUPERSECRET");
    expect(JSON.stringify(Object.entries(sender))).not.toContain("re_live_SUPERSECRET");
    expect(String(sender)).not.toContain("re_live_SUPERSECRET");
  });
});
