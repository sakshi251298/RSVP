# High-Level Requirements — RSVP & Event Management App

**Version:** 0.1 (condensed) · **Date:** 2026-10-27 · **Status:** Draft for review

---

## 1. What we are building

An Evite-style web app for creating events, sharing invitations, and collecting RSVPs — with one differentiator: **accounts are family-aware.** A user adds their household members to their account; when one member is invited, the whole family is notified, and the family responds **once**.

Guests can RSVP without an account.

### Why it's different from Evite
| | Evite | This app |
|---|---|---|
| Invite unit | Individual email | **Household** |
| Notification | One recipient | **All members of the family** |
| Response | One per email, duplicates possible | **One RSVP per family per event**, revisits update it |

---

## 2. Users and roles

| Role | What they do |
|---|---|
| **ADMIN** | Manage all users, assign/revoke roles, disable accounts, import/export users and events |
| **MANAGER** | A USER who can also read the account directory — every registered address — but who owns no household or event beyond their own |
| **USER** | Create and host own events, manage own family, view own guest lists |
| **GUEST** | Unauthenticated invitee — opens an invite link, submits/updates an RSVP. Not an account. |

**Rules**
- Every protected action is authorized **server-side**; UI hiding is cosmetic only.
- Event **ownership** is enforced independently of role — a USER never sees another USER's event or guest list.
- Role changes and admin actions are audited.

---

## 3. Core capabilities

### 3.1 Accounts and access
- Email/password signup with **email verification required** before protected features.
- Login, logout, password reset (single-use, time-limited tokens).
- SSO with a managed identity provider *(should-have, not day one)*.
- Admin can invite users by email; invitations expire and are revocable.
- Admin can disable/reactivate accounts; disabled users cannot authenticate or continue a session.
- Brute-force and account-enumeration protection on auth endpoints.

### 3.2 Family / household
- A user creates **one or more families** and adds members: name, email, phone, relationship.
- Members can be edited, removed, or marked inactive.
- Family records are **private** to the owning user.
- The family is a **standalone entity**, separate from any event invitation — the same family participates in many events without duplication.
- **Family fan-out notification:** when a family is invited, every member with an email on file is notified. *(Open: opt-out per member.)*

### 3.3 Events
- Create, edit, delete, and **save as draft**.
- Fields: title, start (and optional end) date/time, **time zone (required)**, location, rich-text description (bold/italic, headings, lists, links — sanitized), flyer image, theme color, **RSVP deadline**, **max guests per RSVP**, status (Draft / Published / Cancelled / Completed).
- Flyer: drag-and-drop upload, instant preview, JPG/PNG/WebP only, type + size + dimension validation, sanitized filenames, no executables.
- Publishing generates a **unique, unguessable invitation link**.
- Cancellation is supported and stops all automated reminders.

### 3.4 Invitations and RSVP
- Public invite link opens the event page — **no login required**.
- Guest responds **YES / NO / MAYBE**, enters party size and attendee names, and may leave a message for the host.
- **One RSVP per family per event**, enforced by a database uniqueness constraint. Returning via the link **updates** the existing response; it never creates a second one.
- After submitting, the guest receives a **separate, revocable response-management token** to edit later. The public event link alone does not grant edit rights to someone else's RSVP.
- Party size is validated against the event maximum; attendee names are validated against party size.
- RSVP deadline is enforced; response history is retained.
- Public RSVP endpoints are rate-limited.

### 3.5 Host dashboard
- Live list of responses with search and filter.
- YES / NO / MAYBE **household counts**, plus **confirmed headcount** and **tentative headcount** shown separately.
- Headcount is computed from *current* YES responses — a YES→NO change removes those attendees immediately.
- Pending (non-responding) households, where invitations are individually tracked.
- One-click copy of the invite link; export of the guest list.

### 3.6 Email
- Transactional: verification, password reset, user invitation, event invitation.
- **Automatic reminder 72 hours before event start**, in the event's local time zone, to YES/MAYBE respondents with a valid email.
- **Manual "Send reminder now"**: shows eligible recipient count, asks for confirmation, blocks double-sends, reports sent/failed/suppressed.
- Eligibility is **re-checked immediately before dispatch** (an RSVP may have changed after queueing).
- Delivery status tracked; scheduler retries must not produce duplicate reminders.
- Defined behaviour for events published less than 72 hours out; DST handled correctly.

### 3.7 Administration
- Search, filter, and view all users; assign roles; promote/demote; disable/reactivate.
- Review and resend pending invitations.
- **Import/export** of users and events via CSV: validate before committing, show a row-level error report, record who ran it. Exports never include passwords or tokens.

---

## 4. Data model (entities only)

`User` · `Role` · `UserRole` · `Family` · `FamilyMember` · `Event` · `EventCollaborator` · `Invitation` · `RSVP` · `RSVPAttendee` · `RSVPToken` · `EmailJob` · `EmailDelivery` · `AuditLog` · `ImportJob` / `ExportJob`

**Key constraints**
- `UNIQUE(event_id, family_id)` on `RSVP` — the duplicate-prevention rule lives in the database, not only in application code.
- Guests who belong to no registered family get an event-scoped household identifier so the same guarantee holds.
- RSVP updates are transactional.

---

## 5. Non-functional requirements

| Area | Target |
|---|---|
| Security | OWASP-aligned; TLS 1.2+; encryption at rest; parameterized queries; XSS/CSRF protection; rate limiting on auth and public RSVP endpoints; secrets management; MFA for admins |
| Privacy | Data minimization; guest data never leaks into logs, analytics, or error messages; documented deletion/retention policy |
| Performance | API P95 ≤ 500 ms (excluding third-party calls); page load P95 ≤ 3 s |
| Availability | 99.9% monthly; automated backups with a **tested** restore |
| Accessibility | WCAG 2.2 AA |
| Mobile | Public invite and RSVP pages are mobile-first — most guests arrive from email or messaging apps |
| Observability | Centralized logs, metrics, alerting; audit trail for security and admin actions |

---

## 6. Out of scope (initial release)

Payments and ticketing · seating charts · public event discovery · SMS/WhatsApp · calendar sync · native mobile apps · analytics and recommendations.

---

## 7. Delivery phases

1. **Foundation** — framework, schema, auth, email verification, password reset, RBAC, CI/CD
2. **Events** — CRUD, rich text, flyer upload, theming, publish + invite link
3. **Family & RSVP** — family management, household invitations, public RSVP page, updates, host dashboard
4. **Notifications** — email provider, invitations, 72-hour scheduler, manual reminders, delivery tracking
5. **Administration** — user management, roles, disabling, import/export, audit reporting
6. **Production readiness** — functional, performance, security, and accessibility testing; DR validation; monitoring

---

## 8. Acceptance criteria (release gate)

1. Register → verify → log in → reset password works end to end.
2. A user can only reach what their role **and ownership** permit; a USER is blocked from ADMIN routes and from other users' events.
3. Admin can invite, assign roles, disable users, and import/export.
4. A user can create, publish, edit, and delete their own events, with flyer upload and preview.
5. A user can manage a family and its members.
6. A guest can RSVP from the invite link with no account, choosing YES/NO/MAYBE with party size, names, and a message.
7. A guest can return and **update** the same RSVP; the database rejects a duplicate for that family and event.
8. **All members of an invited family are notified** when the invitation goes out.
9. The host dashboard shows accurate counts and headcounts after an RSVP changes.
10. Eligible guests receive the 72-hour reminder; cancelled events send none; manual reminders report their results.
11. Public endpoints enforce token validation, input validation, and rate limiting.
12. Security, accessibility, and performance tests pass; backup restore and rollback are proven.

---

## 9. Open decisions — needed before design

| # | Decision | Note |
|---|---|---|
| ~~1~~ | ~~Deployment target~~ | **Resolved: Next.js + TypeScript, PostgreSQL, cloud object storage, managed email.** The single-Node-service/SQLite option from the Prompts doc was not taken. Several design decisions now depend on PostgreSQL specifically — upsert-on-constraint, NULL distinctness (hence ad-hoc households), derived headcounts via aggregate queries — so revisiting this means revisiting those |
| 2 | Who can register? | Open signup, admin invite only, or configurable |
| ~~3~~ | ~~What does MANAGER actually manage?~~ | **Resolved: accounts, not events.** MANAGER is a USER plus `accounts:read` — they can see every account's email address, and touch no household or event they do not own. Implemented in `src/auth/permissions.ts` |
| 4 | Family fan-out notification | **Partly resolved:** every member holding an email is messaged, each carrying their own response link; the main member's also answers for the household, and the owner receives nothing. Members without an email are skipped and reported to the host. **Still open:** per-member opt-out and consent tracking, deliberately deferred |
| ~~5~~ | ~~Who speaks for the family?~~ | **Re-resolved (KAN-44): each person speaks for themselves.** The owner-alone rule made the host the respondent, because a host building households for guests owns them. Each member now holds a credential for their own attendance, the main member may answer for everybody, and the host for nobody. Last-write-wins applies per person, so there is still nothing for two members to contend over |
| ~~6~~ | ~~Does party size include the primary invitee?~~ | **Resolved: yes, it includes them.** A household of four enters `4`. The form must say "including yourself" |
| ~~7~~ | ~~Public event link vs. per-household link~~ | **Resolved: both.** Public for community events, per-household for private gatherings. A guest arriving via the public link gets an ad-hoc household, so one uniqueness rule covers both paths |
| 8 | Event deletion | Hard delete or soft delete with retention? |

---

*Source: consolidated from "RSVP App Prompts" and "RSVP App Requirement Generated By LLM".*
