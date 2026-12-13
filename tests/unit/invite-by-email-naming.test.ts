import { describe, it, expect } from "vitest";
import {
  householdNameFor,
  memberNameFor,
  splitAddresses,
} from "@/services/invite-by-email";
import {
  decodeReport,
  encodeReport,
  isEmptyReport,
  reportFrom,
} from "@/app/host/events/[id]/invitations/report";

/**
 * The pure halves of KAN-41: how a box of text becomes a list of addresses,
 * how an address becomes a name a host would recognise, and how the report
 * survives a redirect. No database and no event — these are decisions, and
 * they are the ones most likely to be wrong on a real paste.
 */

describe("the addresses out of one box", () => {
  it("takes commas, semicolons and newlines as separators", () => {
    expect(
      splitAddresses("a@x.test, b@x.test;c@x.test\n\nd@x.test\te@x.test"),
    ).toEqual([
      "a@x.test",
      "b@x.test",
      "c@x.test",
      "d@x.test",
      "e@x.test",
    ]);
  });

  it("finds nothing in an empty box, however the host filled the whitespace", () => {
    expect(splitAddresses("")).toEqual([]);
    expect(splitAddresses("  \n ,; \t ")).toEqual([]);
  });

  it("keeps a malformed entry, because the host has to be told which one it was", () => {
    expect(splitAddresses("a@x.test, oops")).toEqual(["a@x.test", "oops"]);
  });
});

describe("naming a household after an address", () => {
  /**
   * An address is not a name, and "Guest" is worse than one: it is the same
   * for everybody the host ever quick-adds. The part before the `@` is at
   * least the guest's own word for themselves, and it is editable.
   */
  it("uses the part before the @, as something the host can rename", () => {
    expect(householdNameFor("sam@example.test")).toBe("sam's household");
    expect(memberNameFor("sam@example.test")).toBe("sam");
  });

  it("reads a dotted local part as words rather than as a mailbox", () => {
    expect(householdNameFor("sam.patel@example.test")).toBe(
      "sam patel's household",
    );
    expect(householdNameFor("sam_patel-jones@example.test")).toBe(
      "sam patel jones's household",
    );
  });

  it("drops a +tag, which is routing and not a name", () => {
    expect(householdNameFor("sam+diwali@example.test")).toBe("sam's household");
  });

  it("falls back to the whole local part rather than to nothing", () => {
    // A local part that is *only* a tag leaves no words behind; a household
    // called "'s household" would be the one name worse than the address.
    expect(householdNameFor("+diwali@example.test")).toBe(
      "+diwali's household",
    );
  });

  it("takes the last @, so a quoted local part does not lose its tail", () => {
    expect(memberNameFor("odd@thing@example.test")).toBe("odd@thing");
  });
});

describe("the report that survives the redirect", () => {
  const nonce = "11111111-1111-4111-8111-111111111111";
  const eventId = "22222222-2222-4222-8222-222222222222";

  const results = [
    {
      address: "sam@example.test",
      outcome: "CREATED" as const,
      familyId: "fam-1",
      familyName: "sam's household",
    },
    {
      address: "ravi@example.test",
      outcome: "MATCHED" as const,
      familyId: "fam-2",
      familyName: "The Patels",
    },
    {
      address: "ada@example.test",
      outcome: "ALREADY_INVITED" as const,
      familyId: "fam-3",
      familyName: "The Okonkwos",
    },
    { address: "sam@example.test", outcome: "REPEATED" as const },
    { address: "nope(at)x", outcome: "REJECTED" as const },
  ];

  it("round-trips every outcome", () => {
    const report = reportFrom(eventId, results, nonce);
    const back = decodeReport(encodeReport(report), { eventId, nonce });
    expect(back).toEqual({
      nonce,
      eventId,
      created: ["fam-1"],
      matched: ["fam-2"],
      alreadyInvited: ["fam-3"],
      repeated: 1,
      rejected: ["nope(at)x"],
    });
  });

  it("holds no address of anybody who was invited", () => {
    // The household ids are enough: the page resolves them against the guest
    // list it has already loaded. Only the rejected text has to be kept,
    // because nothing was created for it to be named by.
    const encoded = encodeReport(reportFrom(eventId, results, nonce));
    const json = Buffer.from(encoded, "base64url").toString("utf8");
    expect(json).not.toContain("sam@example.test");
    expect(json).not.toContain("ravi@example.test");
    expect(json).not.toContain("ada@example.test");
  });

  it("refuses a cookie that does not belong to this navigation", () => {
    const encoded = encodeReport(reportFrom(eventId, results, nonce));
    expect(decodeReport(encoded, { eventId, nonce: null })).toBeNull();
    expect(decodeReport(encoded, { eventId, nonce: "other" })).toBeNull();
    expect(decodeReport(encoded, { eventId: "other", nonce })).toBeNull();
    expect(decodeReport(undefined, { eventId, nonce })).toBeNull();
  });

  it("refuses whatever else a browser might have sent", () => {
    for (const value of ["not-base64url!!", "e30", "bnVsbA", "W10"]) {
      expect(decodeReport(value, { eventId, nonce })).toBeNull();
    }
  });

  it("knows when there is nothing to say", () => {
    expect(isEmptyReport(reportFrom(eventId, [], nonce))).toBe(true);
    expect(isEmptyReport(reportFrom(eventId, results, nonce))).toBe(false);
  });
});
