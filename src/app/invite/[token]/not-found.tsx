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
 */
export default function InvitationNotFound() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: pageStyles }} />
      <main className="wrap">
        <div className="card">
          <h1>Invitation not found</h1>
          <p>
            This link doesn&apos;t open anything. It may have been withdrawn, or
            it may have been copied incompletely — links sometimes break across
            two lines in an email.
          </p>
        </div>
      </main>
    </>
  );
}
