import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createEventAction } from "../actions";
import { EventForm } from "../event-form";

/**
 * Create an event.
 *
 * It is created as a draft and nobody hears about it until the host publishes
 * it from the edit screen. Nothing on this page reads the browser's time zone;
 * the host chooses one, because every deadline on the event is judged in it.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "New event",
  robots: { index: false, follow: false },
};

export default async function NewEventPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  const raw = search.error;
  const error = (Array.isArray(raw) ? raw[0] : raw) ?? null;

  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent("/host/events/new")}`);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <Link
        className="text-sm text-primary underline-offset-4 hover:underline"
        href="/host/events"
      >
        Your events
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">New event</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        This is saved as a draft. Nobody can be invited, and no answers are
        taken, until you publish it.
      </p>

      <Card className="mt-8 gap-4 py-5">
        <CardHeader>
          <CardTitle>Event details</CardTitle>
        </CardHeader>
        <CardContent>
          <EventForm
            action={createEventAction}
            error={error}
            submitLabel="Create draft"
          />
        </CardContent>
      </Card>
    </main>
  );
}
