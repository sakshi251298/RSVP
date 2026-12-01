"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/**
 * What the host sees when the render actually fails — the database is down, a
 * query times out, something nobody predicted.
 *
 * This is distinct from the "event not found" card inside the page: that one is
 * an answer, and this one is an apology. It deliberately does not show
 * `error.message`, because the host cannot act on a Postgres error string and
 * the string may name a column, a table or a host. `digest` is the id Next puts
 * in the server log beside the stack trace, so quoting it is the one thing that
 * genuinely helps whoever reads the log.
 *
 * Next requires an error boundary to be a client component; that is why this
 * file carries the directive and the sign-in pages do not.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-6 pb-24 sm:px-6 sm:pt-10">
      <Card className="gap-3 p-6">
        <h1 className="text-xl font-semibold">
          This page could not be loaded
        </h1>
        <p className="text-muted-foreground">
          Something went wrong on our side while reading your guest list.
          Nothing has been changed — nobody&apos;s answer is affected. Try
          again, and if it keeps happening the list is still available as a CSV
          export.
        </p>
        {error.digest ? (
          <p className="text-sm text-muted-foreground">
            Reference{" "}
            <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">
              {error.digest}
            </code>
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={reset}>
            Try again
          </Button>
          <Button asChild variant="outline">
            <a href="/">Back to the start</a>
          </Button>
        </div>
      </Card>
    </main>
  );
}
