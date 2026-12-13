/**
 * Dev-only: a household-shaped demo you can actually click through.
 *
 * Unlike `seed-preview`, which inserts rows directly, everything here goes
 * through the real services — so the response tokens, the invitation records
 * and the fan-out all exist exactly as they would in use. That matters: a
 * directly-inserted invitation has no `rsvp_tokens` row, and the household it
 * belongs to therefore cannot answer at all, because the view link is refused
 * by design.
 *
 * Run: pnpm exec tsx --env-file=.env scripts/seed-demo.ts
 */
import { eq } from "drizzle-orm";
import { getDb, closeDb } from "@/db/client";
import { users, sessions } from "@/db/schema";
import { hashPassword } from "@/auth/password";
import { deriveToken, hashToken } from "@/lib/tokens";
import { createEvent } from "@/services/events";
import { createFamily, addMember } from "@/services/families";
import { inviteFamily } from "@/services/invitations";
import { submitRsvp } from "@/services/submit-rsvp";

const BASE = process.env.DEMO_BASE_URL ?? "http://127.0.0.1:3100";
const db = getDb();

// ---- the host -------------------------------------------------------------
/**
 * A fixed address and password, so the demo host can be signed in through the
 * real form rather than only through the dev session route. The point of the
 * demo is to exercise what a person actually does, and since KAN-14 that
 * includes signing in.
 */
const HOST_EMAIL = "priya@example.test";
const HOST_PASSWORD = "diwali-demo-password";

// Re-runnable: drop the previous demo host so the fixed address stays unique.
await db.delete(users).where(eq(users.email, HOST_EMAIL));

const [host] = await db
  .insert(users)
  .values({
    email: HOST_EMAIL,
    displayName: "Priya Raman",
    passwordHash: await hashPassword(HOST_PASSWORD),
    // The demo host is a verified account. Nothing in this script goes through
    // the signup route, so there is no link to follow — and an unverified host
    // is refused at the first `createEvent` below, which is correct behaviour
    // and a useless demo.
    emailVerifiedAt: new Date(),
  })
  .returning();

const sessionToken = deriveToken("rsvp", crypto.randomUUID(), 1); // opaque, 43 chars
await db.insert(sessions).values({
  userId: host.id,
  tokenHash: hashToken(sessionToken),
  expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
});

// ---- the event ------------------------------------------------------------
const created = await createEvent(host.id, {
  title: "Diwali at the Ramans",
  description: "Dinner, fireworks in the garden, and far too many sweets.",
  location: "41 Linden Street, Oak Park",
  startsAt: new Date(Date.now() + 21 * 24 * 60 * 60 * 1000),
  endsAt: null,
  timezone: "America/Chicago",
  rsvpDeadline: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
  maxPartySize: 8,
  status: "PUBLISHED",
});
if (!created.ok) throw new Error(`cannot seed an event: ${created.reason}`);
const event = created.value;

// ---- households -----------------------------------------------------------
const households: { name: string; members: [string, string | null, string][] }[] = [
  {
    name: "The Patels",
    members: [
      ["Sakshi Patel", "sakshi@example.test", "SPOUSE"],
      ["Jatin Patel", "jatin@example.test", "SPOUSE"],
      ["Aarav Patel", null, "CHILD"],
      ["Meera Patel", null, "CHILD"],
    ],
  },
  {
    name: "The Okonkwos",
    members: [
      ["Chidi Okonkwo", "chidi@example.test", "OTHER"],
      ["Ngozi Okonkwo", "ngozi@example.test", "SPOUSE"],
    ],
  },
  {
    name: "The Lindqvists",
    members: [
      ["Elsa Lindqvist", "elsa@example.test", "OTHER"],
      ["Nils Lindqvist", null, "PARENT"],
      ["Astrid Lindqvist", null, "CHILD"],
    ],
  },
  {
    name: "The Garcias",
    members: [["Luis Garcia", "luis@example.test", "OTHER"]],
  },
];

interface SeededHousehold {
  name: string;
  viewToken: string;
  /** Every member's own response credential, named. The host holds none. */
  links: {
    memberId: string;
    name: string;
    isPrimary: boolean;
    responseToken: string;
  }[];
}

const invited: SeededHousehold[] = [];

for (const spec of households) {
  const created = await createFamily(host.id, spec.name);
  if (!created.ok) throw new Error(`createFamily refused for ${spec.name}`);
  const family = created.value;

  for (const [name, email, relationship] of spec.members) {
    await addMember(family.id, host.id, { name, email, phone: null, relationship });
  }

  const result = await inviteFamily(event.id, host.id, family.id);
  if (!result.ok) throw new Error(`invite failed for ${spec.name}: ${result.reason}`);

  // The view carries every credential, derived rather than stored — one per
  // member, and none for the host.
  const { invitationToken, memberLinks } = result.value;
  if (!invitationToken || memberLinks.length === 0) {
    throw new Error(`invite for ${spec.name} returned no tokens`);
  }
  invited.push({ name: spec.name, viewToken: invitationToken, links: memberLinks });
}

const primaryOf = (household: SeededHousehold) =>
  household.links.find((l) => l.isPrimary)!;

// ---- a few answers, so the dashboard has something to show ----------------
// The Patels are left unanswered on purpose: the "pending" row is the one the
// host chases, and an empty dashboard would not show it.

// The Okonkwos: the main member accepts for both of them in one submission,
// which is the thing the old per-household model could not express.
await submitRsvp({
  token: primaryOf(invited[1]).responseToken,
  attendance: invited[1].links.map((l) => ({
    memberId: l.memberId,
    status: "YES" as const,
  })),
  message: "Bringing jollof. Non-negotiable.",
});

// The Lindqvists: Elsa accepts for all three, and then Astrid — who has a link
// of her own — says maybe for herself. The dashboard reads 2 confirmed and 1
// tentative from one household, which is the shape of the whole change, and
// the row the host should look at first.
await submitRsvp({
  token: primaryOf(invited[2]).responseToken,
  attendance: invited[2].links.map((l) => ({
    memberId: l.memberId,
    status: "YES" as const,
  })),
  message: "Depends whether Astrid's match is rescheduled.",
});
const astrid = invited[2].links.find((l) => l.name === "Astrid Lindqvist")!;
await submitRsvp({ token: astrid.responseToken, status: "MAYBE" });

await submitRsvp({
  token: primaryOf(invited[3]).responseToken,
  status: "NO",
  message: "Away that week — have a wonderful evening!",
});

// ---- what to click --------------------------------------------------------
const line = "─".repeat(72);
console.log(`\n${line}`);
console.log("  HOST DASHBOARD  (sets the session cookie, then redirects)");
console.log(line);
console.log(
  `  ${BASE}/api/v1/dev/session?token=${sessionToken}` +
    `&to=${encodeURIComponent(`/host/events/${event.id}/dashboard`)}`,
);

console.log(`\n${line}`);
console.log("  GUEST — the Patels, who have not answered yet");
console.log(line);
for (const link of invited[0].links) {
  const scope = link.isPrimary ? "answers for all four" : "answers for self  ";
  console.log(`  ${scope} ${link.name.padEnd(14)}: ${BASE}/invite/${link.responseToken}`);
}
console.log(`  household view link              : ${BASE}/invite/${invited[0].viewToken}`);
console.log("    (the view link shows the invitation but cannot answer — by design)");

console.log(`
${line}`);
console.log("  GUEST — the Lindqvists: Elsa said yes for three, Astrid then said maybe");
console.log(line);
for (const link of invited[2].links) {
  console.log(`  ${link.name.padEnd(18)}: ${BASE}/invite/${link.responseToken}`);
}

console.log(`\n${line}`);
console.log("  ANYONE — the general event link (creates an ad-hoc household)");
console.log(line);
console.log(`  ${BASE}/invite/${deriveToken("event-general", event.id, 1)}`);

console.log(`\n${line}`);
console.log("  SIGN IN AS THE HOST — the real form, no shortcut");
console.log(line);
console.log(`  ${BASE}/signin`);
console.log(`  email:    ${HOST_EMAIL}`);
console.log(`  password: ${HOST_PASSWORD}`);
console.log(`\n  event id: ${event.id}\n`);

await closeDb();
