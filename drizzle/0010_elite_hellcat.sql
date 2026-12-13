CREATE TABLE "rsvp_attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"family_member_id" uuid NOT NULL,
	"rsvp_id" uuid NOT NULL,
	"status" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by_family_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rsvp_attendance_event_member_uq" UNIQUE("event_id","family_member_id")
);
--> statement-breakpoint
ALTER TABLE "family_members" ADD COLUMN "is_primary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rsvps" ADD COLUMN "answer_shape" text DEFAULT 'PARTY_SIZE' NOT NULL;--> statement-breakpoint
ALTER TABLE "rsvp_tokens" ADD COLUMN "family_member_id" uuid;--> statement-breakpoint
ALTER TABLE "rsvp_attendance" ADD CONSTRAINT "rsvp_attendance_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_attendance" ADD CONSTRAINT "rsvp_attendance_family_member_id_family_members_id_fk" FOREIGN KEY ("family_member_id") REFERENCES "family_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_attendance" ADD CONSTRAINT "rsvp_attendance_rsvp_id_rsvps_id_fk" FOREIGN KEY ("rsvp_id") REFERENCES "rsvps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_attendance" ADD CONSTRAINT "rsvp_attendance_set_by_family_member_id_family_members_id_fk" FOREIGN KEY ("set_by_family_member_id") REFERENCES "family_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp_tokens" ADD CONSTRAINT "rsvp_tokens_family_member_id_family_members_id_fk" FOREIGN KEY ("family_member_id") REFERENCES "family_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "family_members_primary_uq" ON "family_members" USING btree ("family_id") WHERE "family_members"."is_primary";--> statement-breakpoint
CREATE UNIQUE INDEX "rsvp_tokens_invitation_member_uq" ON "rsvp_tokens" USING btree ("invitation_id","family_member_id") WHERE ("rsvp_tokens"."revoked_at" is null and "rsvp_tokens"."family_member_id" is not null);--> statement-breakpoint
-- KAN-44, part two: move the answers that already exist onto the new shape.
--
-- The DDL above is additive, so a row untouched by what follows keeps working:
-- `answer_shape` defaults to 'PARTY_SIZE', which is exactly what every existing
-- row was. Everything below is the attempt to do better than that for the
-- households whose people are actually known.
--
-- Member *credentials* are deliberately not here. They are an HMAC under
-- TOKEN_SECRET, which SQL cannot compute; `scripts/backfill-member-credentials.ts`
-- mints them, and `inviteFamily` mints any that are missing on the next invite
-- or re-send.

-- Every household gets a main member, and it is the first one added — the rule
-- new households follow from here on. An active member is preferred: a
-- household whose first member has since been retired should not have its
-- credential scoped to somebody who no longer counts.
WITH first_member AS (
  SELECT DISTINCT ON (family_id) id
  FROM "family_members"
  ORDER BY family_id, is_active DESC, created_at ASC, id ASC
)
UPDATE "family_members"
SET is_primary = true
WHERE id IN (SELECT id FROM first_member);--> statement-breakpoint

-- The household answers that can be re-expressed per person, and the ones that
-- honestly cannot.
--
-- A listed household's old answer is a status plus a number plus an optional
-- list of free-text names. The number is the thing worth keeping: a host told
-- "4 attending" must not open the dashboard after this migration and read 0.
-- So each convertible answer hands its status to exactly as many members as the
-- number claimed, choosing them in this order:
--
--   1. members the old answer already pointed at by id (`family_member_id`,
--      populated by the submit path since the review fixes);
--   2. members whose name the old answer spells exactly, for rows written
--      before that column was populated;
--   3. the main member, then everyone else oldest first.
--
-- An answer claiming more people than the household has active members is NOT
-- converted: there is no member to carry the extra, and inventing one would be
-- a worse lie than the number. Those rows — and ad-hoc households, which have
-- no members by construction — stay `PARTY_SIZE` and keep their number, which
-- is the shape they were always really in. The host sees the difference on the
-- dashboard and can list the missing people.
WITH listed AS (
  SELECT r.id AS rsvp_id,
         r.event_id,
         r.family_id,
         r.status,
         r.updated_at,
         COALESCE(r.party_size, 1) AS wanted,
         (
           SELECT count(*) FROM "family_members" m
           WHERE m.family_id = r.family_id AND m.is_active
         ) AS active_members
  FROM "rsvps" r
  JOIN "families" f ON f.id = r.family_id
  WHERE f.is_ad_hoc = false
),
convertible AS (
  SELECT rsvp_id, event_id, family_id, status, updated_at,
         CASE WHEN status = 'NO' THEN active_members ELSE wanted END AS take
  FROM listed
  WHERE active_members > 0
    AND (status = 'NO' OR wanted <= active_members)
),
seated AS (
  SELECT c.rsvp_id, c.event_id, c.status, c.updated_at, c.take, m.id AS member_id,
         row_number() OVER (
           PARTITION BY c.rsvp_id
           ORDER BY
             CASE
               WHEN EXISTS (
                 SELECT 1 FROM "rsvp_attendees" a
                 WHERE a.rsvp_id = c.rsvp_id AND a.family_member_id = m.id
               ) THEN 0
               WHEN EXISTS (
                 SELECT 1 FROM "rsvp_attendees" a
                 WHERE a.rsvp_id = c.rsvp_id
                   AND a.family_member_id IS NULL
                   AND btrim(a.name) = btrim(m.name)
               ) THEN 1
               ELSE 2
             END,
             m.is_primary DESC, m.created_at ASC, m.id ASC
         ) AS seat
  FROM convertible c
  JOIN "family_members" m ON m.family_id = c.family_id AND m.is_active
),
filled AS (
  INSERT INTO "rsvp_attendance"
    (event_id, family_member_id, rsvp_id, status, set_at, set_by_family_member_id, created_at)
  -- `created_at` takes the answer's own timestamp rather than the column
  -- default. Letting it default to the migration's `now()` would put every
  -- converted row's creation *after* the moment it was set, which is the one
  -- thing the host reads as "when they answered".
  SELECT s.event_id, s.member_id, s.rsvp_id, s.status, s.updated_at, NULL, s.updated_at
  FROM seated s
  WHERE s.seat <= s.take
  ON CONFLICT (event_id, family_member_id) DO NOTHING
  RETURNING rsvp_id
)
UPDATE "rsvps"
SET answer_shape = 'PER_MEMBER', party_size = NULL
WHERE id IN (SELECT rsvp_id FROM convertible);
