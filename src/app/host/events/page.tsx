import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { listEvents } from "@/services/events";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice, Problem } from "../families/fields";
import { eventWhen, STATUS_LABELS, STATUS_TONES } from "./status";

/**
 * The events a host is running.
 *
 * Every read goes through `listEvents(user.id)`, which scopes its own query by
 * host. There is no fetch on this page that does not carry the caller's id —
 * that somebody else is hosting something is itself private, which is why
 * another host's event is reported as missing rather than forbidden.
 *
 * Dates are formatted in each event's own zone, never the browser's: see
 * `./status`.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your events",
  robots: { index: false, follow: false },
};

const EVENTS = "/host/events";

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  const one = (key: string): string | null => {
    const value = search[key];
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
  };

  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(EVENTS)}`);

  const events = await listEvents(user.id);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-2xl font-semibold">Your events</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        An event starts as a draft. Publish it when you are ready to invite
        households, and every deadline on it is judged in the event&apos;s own
        time zone.
      </p>

      {one("error") === "missing" ? (
        <Problem>That event no longer exists, or it is not one of yours.</Problem>
      ) : null}
      {one("published") ? (
        <Notice title="Published">
          Households can be invited now, and anybody holding a link can answer.
        </Notice>
      ) : null}
      {one("cancelled") ? (
        <Notice tone="warning" title="Cancelled">
          The event and its guest list are kept. Anyone who opens their
          invitation is told it is off, and no new answers are accepted.
        </Notice>
      ) : null}

      <div className="mt-8">
        <Button asChild>
          <Link href={`${EVENTS}/new`}>New event</Link>
        </Button>
      </div>

      <h2 className="mt-10 text-lg font-semibold">
        {events.length === 1 ? "1 event" : `${events.length} events`}
      </h2>

      {events.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          No events yet. Create one above — it stays a draft, and nobody hears
          about it, until you publish it.
        </p>
      ) : (
        <ul className="mt-4 flex list-none flex-col gap-3 p-0">
          {events.map((event) => {
            const when = eventWhen(event.startsAt, event.timezone);
            return (
              <li key={event.id}>
                <Card className="gap-2 py-4">
                  <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
                    <CardTitle>
                      <Link
                        className="text-foreground underline-offset-4 hover:underline"
                        href={`${EVENTS}/${event.id}/edit`}
                      >
                        {event.title}
                      </Link>
                    </CardTitle>
                    <Badge variant={STATUS_TONES[event.status]}>
                      {STATUS_LABELS[event.status]}
                    </Badge>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
                    <span>{when ?? "No date yet"}</span>
                    <span className="flex flex-wrap gap-4">
                      <Link
                        className="text-primary underline-offset-4 hover:underline"
                        href={`${EVENTS}/${event.id}/edit`}
                      >
                        Edit
                      </Link>
                      <Link
                        className="text-primary underline-offset-4 hover:underline"
                        href={`${EVENTS}/${event.id}/invitations`}
                      >
                        Invitations
                      </Link>
                      <Link
                        className="text-primary underline-offset-4 hover:underline"
                        href={`${EVENTS}/${event.id}/dashboard`}
                      >
                        Who&apos;s coming
                      </Link>
                    </span>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
