import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { currentUserFromCookieStore } from "@/auth/session-cookie";

/**
 * The front door.
 *
 * Every colour, size, radius and gap below is a token — there is not a single
 * literal value, which is the convention `globals.css` holds for the whole app.
 *
 * It carries a way onward because signing in sends you here by default, and a
 * page with no links is a dead end: a host who has just proved who they are
 * would otherwise have to type a URL to reach anything they own.
 */
export default async function HomePage() {
  const user = await currentUserFromCookieStore();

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

      <nav className="flex flex-wrap items-center gap-4 text-sm">
        {user ? (
          <>
            <Link
              className="text-primary underline-offset-4 hover:underline"
              href="/host/events"
            >
              Your events
            </Link>
            <Link
              className="text-primary underline-offset-4 hover:underline"
              href="/host/families"
            >
              Your households
            </Link>
            {/*
              No name and no address here, the same rule the host nav follows:
              this page is reachable on a shared or borrowed screen, and who is
              signed in is not worth announcing to whoever walks past.
            */}
            <span className="text-muted-foreground">You are signed in.</span>
          </>
        ) : (
          <>
            <Link
              className="text-primary underline-offset-4 hover:underline"
              href="/signin"
            >
              Sign in
            </Link>
            <Link
              className="text-primary underline-offset-4 hover:underline"
              href="/signup"
            >
              Create an account
            </Link>
            <span className="text-muted-foreground">
              Guests need neither — an invitation link is enough.
            </span>
          </>
        )}
      </nav>
    </main>
  );
}
