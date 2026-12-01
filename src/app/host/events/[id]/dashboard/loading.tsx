/**
 * What the host sees while the guest list is being read.
 *
 * The dashboard is `force-dynamic` and does three database reads, so on a phone
 * on a bad connection there is a real wait here. The skeleton is deliberately
 * shaped like the page that replaces it — one wide block for the title, two
 * large tiles for the people headcounts, a row of small chips for the
 * households, then cards — so nothing jumps when the real figures arrive.
 *
 * It shows no numbers at all, not even zeroes. A zero that later turns into 40
 * is worse than a blank: a host glancing at their phone would read it.
 */
function Block({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-md bg-muted ${className}`} />;
}

export default function DashboardLoading() {
  return (
    <main
      className="mx-auto w-full max-w-4xl px-4 pt-6 pb-24 sm:px-6 sm:pt-10"
      aria-busy="true"
    >
      <p role="status" className="sr-only">
        Loading who is coming.
      </p>

      <Block className="h-8 w-64" />
      <Block className="mt-2 h-4 w-80" />

      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        <Block className="h-36" />
        <Block className="h-36" />
      </div>

      <div className="mt-8 flex flex-wrap gap-2">
        <Block className="h-8 w-32" />
        <Block className="h-8 w-28" />
        <Block className="h-8 w-28" />
        <Block className="h-8 w-32" />
        <Block className="h-8 w-40" />
      </div>

      <div className="mt-10 grid gap-3">
        <Block className="h-28" />
        <Block className="h-28" />
        <Block className="h-28" />
      </div>
    </main>
  );
}
