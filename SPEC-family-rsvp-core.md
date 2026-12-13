# Spec — Family-Aware RSVP Core

**Scope:** Families, household invitations, public RSVP, host dashboard
**Stack:** Next.js + TypeScript, PostgreSQL, cloud object storage, managed email
**Status:** Ready for review · not yet published to an issue tracker (none configured)
**Depends on:** Phase 1 (auth, email verification, RBAC, user schema) being in place

---

## Problem Statement

People invite *households*, but every RSVP tool treats invitations as a list of individual email addresses. The result is familiar to anyone who has hosted:

- You invite a married couple and get two RSVPs back, each claiming a party of four. Now you don't know whether eight people are coming or four.
- You invite one parent because theirs is the only email you have. Their partner never hears about the event, and finds out the day before.
- A guest fills in the form, realises they got the date wrong, clicks the link again, and submits a second response. Your guest list now contains two contradictory rows for the same family and no indication which is current.
- You ask for a headcount on Thursday, three families change their minds on Friday, and the number you gave the caterer is wrong.

The host's real question is never "how many responses did I get?" It is "how many people are walking through the door?" Individual-invite tools cannot answer it reliably, because the unit they track is not the unit that shows up.

## Solution

Make the **household the unit of invitation and response.**

A registered user builds their family once — name, email, phone, relationship per member — and that family record is reusable across every event. When a family is invited:

- **Everyone hears about it.** All members with an email on file receive the invitation, not just whoever the host happened to have an address for.
- **The family answers once.** One RSVP per family per event, enforced by a database uniqueness constraint rather than by hopeful application logic. The household's row is the **envelope**; within it each person has their own answer, and the main member may fill in all of them at once.
- **Returning updates, never duplicates.** A guest who comes back through their link edits the response that already exists. There is no path that produces a second row.
- **The headcount is live and derived.** Confirmed attendance is computed at read time from the current set of YES answers — people, one per person — so a YES→NO change is reflected the moment it happens, whether it is a whole household's or one child's.

Guests never create an account. The host sees one row per household and a number they can actually give the caterer.

---

## User Stories

### Managing a family

1. As a registered user, I want to create a family record with a household name, so that I can invite the whole household as one unit instead of as separate addresses.
2. As a registered user, I want to add a member with their name, email, phone and relationship, so that the household's details live in one place.
3. As a registered user, I want to add a member who has no email address, so that children and relatives without email still count toward the household.
4. As a registered user, I want to edit a member's details, so that I can correct a typo or update a phone number without rebuilding the family.
5. As a registered user, I want to remove a member from my family, so that the household reflects who actually belongs to it.
6. As a registered user, I want to mark a member inactive rather than delete them, so that historical RSVPs that reference them stay intelligible.
7. As a registered user, I want to maintain more than one family, so that I can manage, say, my own household and my parents'.
8. As a registered user, I want my family records to be private, so that no other user can see my relatives' contact details.
9. As a registered user, I want to reuse the same family across many events, so that I never re-enter the same household twice.
10. As a registered user, I want to see which events a family has been invited to, so that I know whether I have already included them.

### Inviting households

11. As a host, I want to invite one of my families to an event, so that the whole household is on the guest list as a single entry.
12. As a host, I want every member of an invited family who has an email to receive the invitation, so that nobody in the household misses the event.
13. As a host, I want to see which members were actually emailed and which were skipped for want of an address, so that I know who to reach another way.
14. As a host, I want each invited household to get its own private link, so that one family cannot see or alter another family's response.
15. As a host, I want a general shareable link as well, so that I can post a community event without pre-listing every household.
16. As a host, I want someone arriving via the general link to become their own household entry on submission, so that the one-response-per-household rule still holds for guests I never listed.
17. As a host, I want to revoke an invitation, so that a link sent in error stops working.
18. As a host, I want to re-send an invitation to a household, so that I can follow up when it has gone unanswered.
19. As a host, I want invitations to be refused once the event is cancelled, so that nobody RSVPs to something that is not happening.

### Responding as a guest

20. As a guest, I want to open my invitation without creating an account, so that responding takes seconds.
21. As a guest, I want to see the event's title, flyer, date, time, time zone, location and description, so that I can decide whether to attend.
22. As a guest, I want to see the RSVP deadline, so that I know how long I have.
23. As a guest, I want to answer YES, NO or MAYBE, so that I can express genuine uncertainty rather than being forced into a false commitment.
24. As a guest, I want to say how many people are coming from my household, so that the host can plan catering.
25. As a guest, I want to name the people attending, so that the host knows who to expect.
26. As a guest, I want to leave a message for the host, so that I can pass on a dietary note or an apology.
27. As a guest, I want the form to pre-fill my household's known members, so that I am picking from a list rather than retyping names.
28. As a guest, I want to be told immediately if my party size exceeds the event's limit, so that I am not rejected after filling in the whole form.
29. As a guest, I want a confirmation of what I submitted, so that I know it registered.
30. As a guest, I want to RSVP comfortably on my phone, so that I can respond from the email or message where I received the link.

### Changing a response

31. As a guest, I want a personal link that lets me edit my response later, so that I can change plans without contacting the host.
32. As a guest, I want returning to my link to show my current answer, so that I am editing rather than starting over.
33. As a guest, I want my update to replace my previous response, so that the host never sees two conflicting answers from me.
34. As a guest, I want to change from YES to NO after the fact, so that the host can release my seats.
35. As a guest, I want to adjust my party size as plans firm up, so that the headcount stays accurate.
36. As a guest, I want to be refused politely once the deadline has passed, so that I understand why and can contact the host directly.
37. As a guest, I want my edit link to work only for my household, so that nobody else can alter my response.
38. As a host, I want a revoked or rotated edit token to stop working, so that a leaked link cannot be used.

### Watching the responses come in

39. As a host, I want one row per household rather than per person, so that the list matches how I invited people.
40. As a host, I want counts of YES, NO and MAYBE households, so that I can see the response spread at a glance.
41. As a host, I want a confirmed headcount of actual attendees, so that I can give the caterer a number.
42. As a host, I want the tentative headcount shown separately from the confirmed one, so that MAYBEs do not inflate my planning figure.
43. As a host, I want the confirmed headcount recalculated from current responses, so that a household switching to NO stops counting immediately.
44. As a host, I want to see which invited households have not responded, so that I know who to chase.
45. As a host, I want to see each household's guest names and message, so that I can prepare properly.
46. As a host, I want to search and filter the guest list, so that I can find a household in a long list.
47. As a host, I want to see when each response last changed, so that I can tell fresh information from stale.
48. As a host, I want the response rate, so that I can judge whether to send a reminder.
49. As a host, I want to copy the invitation link in one click, so that I can paste it into a message.
50. As a host, I want to export the guest list, so that I can work with it outside the app.
51. As a host, I want the dashboard to reflect a new RSVP within seconds, so that I can trust what I am looking at.
52. As a host, I want only my own events' dashboards to be reachable by me, so that guest data stays private between hosts.

### Keeping it safe

53. As a host, I want guessing a link to be infeasible, so that strangers cannot find my event.
54. As a host, I want repeated submissions from one source to be throttled, so that my guest list cannot be flooded.
55. As a guest, I want my contact details not to be exposed to other guests, so that my privacy is preserved.
56. As a host, I want the public link alone not to grant edit rights over an existing response, so that one guest cannot overwrite another's answer.

---

## Implementation Decisions

### Entity boundaries

- **`Family` is independent of `Event`.** It is owned by a `User` and referenced by invitations. A family invited to ten events is one row, not ten. This is the decision that makes reuse and privacy work; collapsing family into the invitation would reintroduce duplicate households.
- **`FamilyMember`** belongs to a family and carries name, optional email, optional phone, relationship, an active flag, and `is_primary` — the household's **main member**, exactly one per household, enforced by a partial unique index. Members are deactivated, not deleted, once referenced by an answer.
- **`Invitation`** joins an event to a household and holds the delivery record. It is created when a host invites a known family, *or* lazily when a guest arrives through the general link and submits.
- **`RSVP`** is the household's **envelope**: it belongs to an invitation and holds the household's message, timestamps, an `answer_shape`, and a status derived from the people inside it. `answer_shape` is `PER_MEMBER` for a listed household and `PARTY_SIZE` for an unlisted guest — a column rather than an inference from which fields are null.
- **`RSVPAttendance`** is one person's own answer: `UNIQUE(event_id, family_member_id)`, YES/NO/MAYBE, with no row meaning "has not answered". This is the household's headcount for a listed household; `party_size` is authoritative only for `PARTY_SIZE`.
- **`RSVPAttendee`** holds the individual names an **unlisted guest** types, and the historical record of answers given before attendance was per person.
- **`RSVPToken`** is the edit credential, separate from the invitation link, independently revocable and rotatable.

### The uniqueness rule

`UNIQUE(event_id, family_id)` on `RSVP`, enforced by the database.

Guests arriving through the general link have no `family_id`. Rather than allow NULLs to defeat the constraint (Postgres treats NULLs as distinct, so NULLs would permit unlimited duplicates), **every RSVP gets a household identifier**: either the real family, or an ad-hoc household row created on first submission for an unlisted guest. One constraint, no special cases, no gap.

Submission is an **upsert against that constraint**, not a read-then-write. A read-then-write loses the race when a couple opens the same link simultaneously; the upsert cannot. This is why the seam is placed above a real database — the rule is a database guarantee, and a mocked store cannot demonstrate it.

### Authorization for guests

Two distinct credentials, deliberately not the same thing:

- The **invitation link** admits the bearer to *view* the event. Every member of an invited household holds it.
- An **RSVP response token** authorizes *submitting and modifying attendance*. There is **one per member**, issued to each person in the invited household and delivered only to them. How far it reaches is resolved from `is_primary` at lookup rather than from a second kind of token: the main member's may set everybody's attendance, and everybody else's may set only their own. The household's **owner holds none** — when a host builds households for their guests, the owner is the host.

The public link therefore never grants edit rights over someone else's answer, and neither does membership of the household: it grants exactly one person's own answer. Tokens are opaque and high-entropy, expose no internal identifier or personal data, and are revocable and rotatable. Invitation pages set a restrictive `Referrer-Policy` so tokens do not leak to third parties via the referrer header.

### Headcount is derived, never stored

Confirmed and tentative headcounts are **computed at read time** from the current set of responses. No counter column, no increment-on-write.

A stored counter has to be correctly decremented on every status change, party-size edit, invitation revocation and event cancellation — and the first missed path silently corrupts the number the host trusts most. Derivation cannot drift. If the aggregate query becomes slow at scale, the answer is an index or a materialized view with an explicit refresh contract, not hand-maintained counters.

Response counts (households) and attendee counts (people) are returned as **separate figures**. They answer different questions and conflating them is the original bug.

### Family fan-out

Inviting a family enqueues one message per member holding an email, each carrying the **same household invitation link**. Members without an email are skipped and reported back to the host rather than silently dropped.

**Each person's answer belongs to them.** Every member is notified, can read the invitation, and can set their own attendance. The household's **main member** may additionally accept or decline for everybody in one submission — the common case of a parent answering for the family — and the host may set nobody's.

In practice the fan-out sends one message per member from one invitation, each carrying that member's **own** response credential. The messages differ in how far the link reaches, not in whether there is one.

Last-write-wins is therefore **per person**: a later submission for Astrid replaces Astrid's answer and touches nobody else's. There is no arbitration between members because there is nothing for them to contend over. Two members submitting simultaneously queue on the envelope's row lock, and the household's derived status is recomputed from the whole set by whichever transaction commits second.

An **ad-hoc household** created from the general link lists nobody, so there is nobody to hold a per-member credential. It answers with a typed party size, holds one household-level credential, and that difference is recorded in `answer_shape` rather than implied by a null.

Per-member opt-out is **deferred** — see Further Notes.

### Validation

Enforced server-side on submission and on every update:

- At least one person's attendance stated, for a `PER_MEMBER` answer; a member named must be an active member of that household.
- Party size, attendee names and the rules below apply to a **`PARTY_SIZE`** answer only, and are **refused** rather than ignored on a per-member one: a household of six with a party size of four names nobody, and dropping the number silently would show a guest who typed `4` a headcount of 1.
- Party size ≤ the event's configured maximum. This governs the general link alone — the one number in the product a guest types that nobody has checked. A host who built a listed household has already decided its size, and refusing its main member "at most N people per household" asks them to leave a child at home, which they cannot do from the form.
- Party size ≥ 1 for YES; 0 for NO; optional for MAYBE.
- **Party size counts the person responding.** An unlisted guest of four enters `4`. The form states "including yourself" explicitly, and says it only where the number is asked for.
- Attendee names consistent with party size.
- Current time before the RSVP deadline, evaluated in the **event's** time zone.
- Event is published and not cancelled.

Client-side checks exist for responsiveness only; they are never the enforcement point.

### API surface

| Method | Endpoint | Access |
|---|---|---|
| `GET/POST` | `/api/v1/families` | Authenticated |
| `PATCH/DELETE` | `/api/v1/families/{id}` | Owner |
| `POST/DELETE` | `/api/v1/families/{id}/members` | Owner |
| `POST` | `/api/v1/events/{id}/invitations` | Host |
| `DELETE` | `/api/v1/events/{id}/invitations/{invId}` | Host |
| `GET` | `/api/v1/events/{id}/dashboard` | Host |
| `GET` | `/api/v1/public/invitations/{token}` | Invitation token |
| `POST` | `/api/v1/public/invitations/{token}/rsvp` | Invitation token |
| `GET/PATCH` | `/api/v1/public/rsvp/{token}` | RSVP edit token |

Public endpoints are rate-limited per IP and per token.

---

## Testing Decisions

### What makes a good test here

A test asserts on **what a caller can observe through the API** — status codes, response bodies, and the data a subsequent request returns. It does not reach for internal functions, assert on ORM calls, or check that a particular method was invoked. If a test would survive a complete rewrite of the internals while the behaviour stayed identical, it is a good test; if renaming a private function breaks it, it is testing the wrong thing.

Every rule in this spec is observable from outside. None of them need an internal seam to verify.

### The seam

**One seam: the HTTP API boundary.** Tests issue real requests to real route handlers against a real PostgreSQL instance on an ephemeral schema per run. Auth, RBAC middleware, validation, the ORM and the database constraints all execute for real.

This is the highest seam available and the only one this feature needs. It is chosen deliberately over a service-layer seam, because the two rules most likely to break in production — the uniqueness constraint under concurrency, and token-based authorization through middleware — **do not exist above the database and the middleware.** A service-layer test would mock exactly the components that enforce them and prove nothing.

**One port: outbound email.** An interface the application sends through; tests assert on the messages handed to it. Email is the single genuine external dependency in this scope.

**The clock is a parameter, not a seam.** The reminder sweep and deadline checks take `now` as an argument rather than reading a global. Boundary cases — 72 hours exactly, a DST transition, an event published inside the reminder window — become ordinary function arguments. No time mocking, no frozen-clock library, no seam.

### What gets tested

**Family management** — create, edit, remove; members with and without email; a second user is denied access to another's family; deactivation preserves historical RSVPs.

**Invitation** — fan-out produces one message per member with an email and reports those skipped; all messages carry the same household link; revocation makes the link stop working; a cancelled event refuses invitations.

**RSVP submission** — each of YES, NO and MAYBE, per person and for a whole household; a non-main member refused for naming anybody but themselves, and told the same thing whether or not that id exists, so the refusal cannot probe other households; last-write-wins proved per person with two members answering in turn; party size at, below and above the limit on the general link, and refused outright on a per-member answer; attendee names consistent and inconsistent with party size; submission before, exactly at, and after the deadline, evaluated in the event's time zone, not the server's.

**The duplicate rule** — the central case. Submit, then submit again through the same link: exactly one response exists and it holds the second set of values. Then the concurrency case: two simultaneous submissions for one household resolve to a single row. A test suite for this feature that does not include the concurrent case has not tested the feature.

**Edit tokens** — a token reads and updates only its own response; another household's token is refused; a revoked token is refused; an invitation link alone cannot edit an existing response.

**Dashboard** — household counts and attendee counts are reported separately and correctly; a YES→NO change removes those attendees from the confirmed figure on the next read; MAYBE lands in the tentative figure only; non-responders are listed; another host cannot load the dashboard.

**Rate limiting** — repeated submission and update attempts are throttled.

### Prior art

None — this is a greenfield repository. This feature therefore **establishes** the testing pattern for the project: API-level tests over a real database, email stubbed at the port, time passed as an argument. Later features should follow it rather than inventing a second style.

---

## Out of Scope

- **Phase 1 foundation** — signup, email verification, password reset, SSO, RBAC and the user schema are assumed to exist.
- **Event authoring** — creation, editing, rich-text description, flyer upload, theming and publishing. This spec consumes published events.
- **Reminder scheduling** — the 72-hour sweep and manual "send now" are Phase 4. The email port and the parameterised clock are built here so that work has somewhere to land.
- **Admin console** — user management, role assignment, bulk import/export.
- **Per-member notification opt-out and consent tracking.**
- **Individual (per-person) RSVPs within a household** — the household answers as one unit.
- Payments, seating charts, event discovery, SMS/WhatsApp, calendar sync, native apps.

---

## Further Notes

**Four open questions that affect this scope:**

1. ~~Does party size include the primary invitee?~~ **Resolved: party size includes the person responding.** A household of four answering YES enters `4`, not `3`. The form must say so in words — "including yourself" — rather than leaving it to inference, because guests will otherwise assume whichever reading the wording suggests and the error is invisible until the catering is short. This is why YES requires a party size of at least 1: the respondent alone is a party of one.
2. ~~Can any family member edit the household's response, or only the account owner?~~ ~~**Resolved: the owner alone.**~~ **Re-resolved (KAN-44): attendance is per person.** The owner-alone rule did not survive contact with the product. `families.owner_id` is the host whenever a host builds households for their guests, so the one credential went to the person throwing the party and the guests could not answer their own invitation — which is the defect this reversal fixes, not a refinement of it. Each member now holds a credential for their own attendance; the household's main member may answer for everybody; the host holds none. The consequence flagged here — that routing the answer through one person makes a household under-respond when that person does not check email — is removed rather than mitigated.
3. **Should members be able to opt out of invitation emails?** Deferred, but it affects the `FamilyMember` schema. Adding a nullable preference column now costs nothing and avoids a migration over live data later.
4. **Event deletion — hard or soft?** A hard delete cascades into invitations and RSVPs and destroys the audit trail. Soft delete is recommended; the retention policy is not yet defined.

**On the general link.** Supporting both a general link and per-household links is a deliberate trade. The general link suits community events where the host cannot pre-list attendees; per-household links suit private gatherings and give stronger privacy. The ad-hoc household created on general-link submission is what lets a single uniqueness rule cover both.

**On the stack choice.** This spec assumes Next.js + PostgreSQL + cloud storage + managed email. Several decisions above depend on PostgreSQL specifically — upsert-on-constraint, the NULL-distinctness behaviour that motivates ad-hoc households, and derived headcounts via aggregate queries. The SQLite single-service variant from the Prompts doc would need this section revisited, particularly around concurrent writes.

**Not published to an issue tracker.** No tracker or triage-label vocabulary is configured for this project, so the `ready-for-agent` label has not been applied. Run `/setup-matt-pocock-skills` to configure one.
