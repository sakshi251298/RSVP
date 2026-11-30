import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Still a placeholder page — the authoring and host-facing screens arrive with
 * their own tickets. What changed in KAN-19 is how it is styled: this is the
 * one page converted off the hand-written `styles.ts` approach and onto
 * Tailwind plus the components in `src/components/ui`, as proof the system
 * works from token to utility to component to rendered page.
 *
 * Every colour, size, radius and gap below is a token. There is not a single
 * literal value, and that is the thing to copy when converting the invite page
 * (KAN-20) and the dashboard (KAN-21): if a style cannot be expressed with a
 * token, add the token to `globals.css` rather than reaching for an arbitrary
 * value here.
 */
export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-8 px-4 py-16">
      <header className="flex flex-col items-start gap-3">
        <Badge variant="muted">Family-aware</Badge>
        <h1 className="text-3xl font-semibold tracking-tight">RSVP</h1>
        <p className="text-lg text-muted-foreground">
          Family-aware event invitations.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>The household is the unit</CardTitle>
          <CardDescription>
            Add your family once. Inviting a family notifies every member, and
            the family answers once.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            Guests reach their invitation from a link in an email or a message —
            no account, no password, no app.
          </p>
          <p>
            Hosts see who is coming by household and by head count, not as a
            list of names to reconcile by hand.
          </p>
        </CardContent>
      </Card>

      <p className="text-sm text-muted-foreground">
        Event creation and the host dashboard are still being built.
      </p>
    </main>
  );
}
