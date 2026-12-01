import { pageStyles } from "./styles";

/**
 * What a guest sees when their link opens nothing — and the reason the page
 * can answer 404 while still reading like the rest of the invitation.
 *
 * It says the same thing to every failure: withdrawn, mistyped, expired, never
 * real. A guesser learns nothing from the difference because there is no
 * difference to learn, and a guest with a genuinely broken link gets the one
 * thing that actually helps, which is the hint that links break across lines
 * in an email.
 *
 * Styled from the same tokens and in the same card as the invitation, minus
 * the accent band — there is no event here to have a colour. It names nothing
 * about the event or the host, which is the point, so there is nothing on it
 * to make warmer than this.
 */
export default function InvitationNotFound() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: pageStyles }} />
      <div className="invite min-h-screen bg-background">
        <main className="mx-auto max-w-xl px-4 pt-4 pb-16 sm:px-6 sm:pt-10">
          <div className="rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-7">
            <h1 className="text-2xl font-semibold tracking-tight">
              Invitation not found
            </h1>
            <p className="mt-4 text-muted-foreground">
              This link doesn&apos;t open anything. It may have been withdrawn,
              or it may have been copied incompletely — links sometimes break
              across two lines in an email.
            </p>
          </div>
        </main>
      </div>
    </>
  );
}
