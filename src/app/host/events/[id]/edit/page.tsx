import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { getEvent } from "@/services/events";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "../../../families/fields";
import {
  cancelEventAction,
  publishEventAction,
  updateEventAction,
} from "../../actions";
import { EventForm } from "../../event-form";
import { eventWhen, STATUS_LABELS, STATUS_NOTES, STATUS_TONES } from "../../status";

/**
 * One event: its details, and the two state changes a host can make to it.
 *
 * The read is `getEvent(id, user.id)` — id and host together, in one query, as
 * the service insists. An event that is not the caller's is reported the same
 * way as one that does not exist, because the existence of somebody else's
 * event is itself private.
 *
 * Publishing and cancelling are `<form>`s rather than links: both change state,
 * and a `GET` is exactly what a crawler or a link prefetcher issues.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Edit event",
  robots: { index: false, follow: false },
};

const EVENTS = "/host/events";

export default async function EditEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const search = await searchParams;
  const one = (key: string): string | null => {
    const value = search[key];
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
  };

  if (!isUuid(id)) redirect(`${EVENTS}?error=missing`);

  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`${EVENTS}/${id}/edit`)}`);

  const found = await getEvent(id, user.id);
  if (!found.ok) redirect(`${EVENTS}?error=missing`);
  const event = found.value;

  const confirmingCancel =
    one("confirm") === "cancel" && event.status !== "CANCELLED";
  const when = eventWhen(event.startsAt, event.timezone);
  const deadline = eventWhen(event.rsvpDeadline, event.timezone);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <Link
        className="text-sm text-primary underline-offset-4 hover:underline"
        href={EVENTS}
      >
        Your events
      </Link>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{event.title}</h1>
        <Badge variant={STATUS_TONES[event.status]}>
          {STATUS_LABELS[event.status]}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {STATUS_NOTES[event.status]}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        {when ? `Starts ${when}.` : "No start time yet."}{" "}
        {deadline ? `Answers close ${deadline}.` : "Answers stay open."}
      </p>

      {one("saved") ? <Notice title="Saved">The event has been updated.</Notice> : null}

      {/*
        The confirmation step is a page, not a `confirm()` dialog: these forms
        work with JavaScript off, and a dialog that never appears would cancel
        the event on the first click.
      */}
      {confirmingCancel ? (
        <Card className="mt-6 gap-4 border-destructive py-5">
          <CardHeader>
            <CardTitle>Cancel this event?</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm">
              The event is not deleted and neither is your guest list. Everyone
              already invited keeps their link, and anybody who opens one is
              told the event is off; no new answers are accepted and no further
              households can be invited. Nothing is sent to anyone
              automatically, so tell them yourself if they need to know. This
              can be undone — publish the event again and it is back on, with
              every answer still there.
            </p>
            <div className="flex flex-wrap gap-3">
              <form action={cancelEventAction}>
                <input type="hidden" name="eventId" value={event.id} />
                <Button type="submit" variant="destructive">
                  Yes, cancel this event
                </Button>
              </form>
              <Button asChild variant="outline">
                <Link href={`${EVENTS}/${event.id}/edit`}>
                  No, leave it running
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card className="mt-8 gap-4 py-5">
        <CardHeader>
          <CardTitle>Event details</CardTitle>
        </CardHeader>
        <CardContent>
          <EventForm
            action={updateEventAction}
            event={event}
            error={one("error")}
            submitLabel="Save changes"
          />
        </CardContent>
      </Card>

      <Card className="mt-6 gap-4 py-5">
        <CardHeader>
          <CardTitle>This event&apos;s state</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {event.status === "PUBLISHED" ? (
            <>
              <p className="text-sm text-muted-foreground">
                Calling it off keeps the event and its guest list, and tells
                everyone holding a link that it is off.
              </p>
              <div>
                <Button asChild variant="destructive">
                  <Link href={`${EVENTS}/${event.id}/edit?confirm=cancel`}>
                    Cancel event
                  </Link>
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {event.status === "CANCELLED"
                  ? "Publishing it again puts the event back on, with every answer still there."
                  : "Publishing it is what lets you invite households and lets them answer."}
              </p>
              <form action={publishEventAction}>
                <input type="hidden" name="eventId" value={event.id} />
                <Button type="submit">
                  {event.status === "CANCELLED"
                    ? "Publish again"
                    : "Publish event"}
                </Button>
              </form>
            </>
          )}
          <Link
            className="text-sm text-primary underline-offset-4 hover:underline"
            href={`${EVENTS}/${event.id}/dashboard`}
          >
            Who&apos;s coming
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}
