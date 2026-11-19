ALTER TABLE "events" ADD COLUMN "general_link_token" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "token" text;--> statement-breakpoint
ALTER TABLE "rsvp_tokens" ADD COLUMN "token" text;