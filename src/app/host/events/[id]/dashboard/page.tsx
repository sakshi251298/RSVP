import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { formatInTimeZone, timeZoneAbbreviation } from "@/domain/deadline";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  eventDashboard,
  STATUS_FILTERS,
  type HouseholdRow,
  type StatusFilter,
} from "@/services/dashboard";
import { CopyLink } from "./copy-link";

/**
 * What the host sees: who is coming, one row per household, and the two numbers
 * they will read out to a caterer.
 *
 * Both numbers are derived on this request, from the same rows the list below
 * them is built from — the page cannot show a total that disagrees with the
 * households it is showing, because they are the same read.
 *
 * ## The information hierarchy is the feature
 *
 * The host's real question is "how many people are walking through the door",
 * because that is the number that goes to a caterer. So the page is laid out in
 * answer to that question and nothing else:
 *
 *   1. **People** — confirmed, then tentative. Largest type on the page, in its
 *      own section under its own heading, with the word "people" under every
 *      figure. Confirmed carries the accent border; tentative does not, because
 *      tentative people are not chairs anyone has to buy yet.
 *   2. **Households** — invited, and the four answers. Deliberately quieter:
 *      small type, muted chips, and the word "household(s)" on every single
 *      figure. Never larger than a people figure and never beside one.
 *   3. **The guest list** — one card per household, because this is read on a
 *      phone standing in a shop, and a six-column table is not.
 *
 * The two bands are never interleaved and no figure appears without its unit.
 * "12 yes" from twelve households is not twelve chairs, and a host who reads it
 * as twelve chairs has been failed by this page, not by their own arithmetic.
 *
 * **Styling.** Design-system tokens only (see `src/app/globals.css`). This page
 * used to ship a hand-written inline stylesheet full of hex literals; it is
 * gone, and the colours now come from semantic tokens, so dark mode and the
 * per-event accent both work here for free.
 *
 * **Authentication.** The page authenticates with the same opaque session the
 * API takes, read from an `HttpOnly` cookie rather than from `?token=` in the
 * query string. The query-string version put a live credential in browser
 * history, in the server's access log and in every proxy between; this version
 * is not in the URL at all and cannot be read by script on the page. The
 * browser gets the cookie from `POST /api/v1/session`, once, presenting the
 * bearer token.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Who's coming",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-6 pb-24 sm:px-6 sm:pt-10">
      {children}
    </main>
  );
}

const SECTION_HEADING =
  "text-sm font-semibold tracking-wide uppercase text-muted-foreground";

/**
 * One people figure. The unit sits directly under the number, in its own
 * element, so that the number is never readable without it.
 */
function PeopleStat({
  label,
  value,
  note,
  primary = false,
}: {
  label: string;
  value: number;
  note: string;
  primary?: boolean;
}) {
  return (
    <div
      className={
        primary
          ? "rounded-lg border-2 border-primary bg-card p-5 shadow-sm"
          : "rounded-lg border border-border bg-card p-5 shadow-sm"
      }
    >
      <span className={SECTION_HEADING}>{label}</span>
      <span className="mt-1 block text-4xl font-bold tabular-nums">
        {value}
      </span>
      <span className="block text-base font-medium">people</span>
      <span className="mt-2 block text-sm text-muted-foreground">{note}</span>
    </div>
  );
}

/**
 * One household figure. Small, muted, and carrying the word "household" — the
 * whole job of this component is to not look like a `PeopleStat`.
 */
function HouseholdFigure({ label, value }: { label: string; value: number }) {
  return (
    <li className="flex items-baseline gap-1.5 rounded-md border border-border bg-muted px-3 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums">{value}</span>
      <span className="text-muted-foreground">
        {value === 1 ? "household" : "households"}
      </span>
    </li>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-sm">
      <span className="mr-1.5 text-xs tracking-wide uppercase text-muted-foreground">
        {label}
      </span>
      {children}
    </p>
  );
}

const STATUS_WORDS: Record<StatusFilter, string> = {
  YES: "Coming",
  NO: "Not coming",
  MAYBE: "Maybe",
  PENDING: "No answer yet",
  PARTIAL: "Partly answered",
};

/**
 * The traffic light. These four variants are why `--success` and `--warning`
 * are in the palette at all — see the note on `Badge`.
 */
const STATUS_VARIANTS: Record<
  StatusFilter,
  "success" | "destructive" | "warning" | "muted" | "outline"
> = {
  YES: "success",
  NO: "destructive",
  MAYBE: "warning",
  PENDING: "muted",
  PARTIAL: "outline",
};

/** One person's state. Silence is spelled out, never left as a blank. */
const MEMBER_WORDS = {
  YES: "Coming",
  NO: "Not coming",
  MAYBE: "Maybe",
  PENDING: "Not yet answered",
} as const;

function people(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"}`;
}

/** The household's people, each with their own state. */
function Members({ row }: { row: HouseholdRow }) {
  return (
    <ul
      className="grid gap-1"
      aria-label={`People in ${row.householdName}`}
    >
      {row.members.map((m) => {
        const key = m.status ?? "PENDING";
        return (
          <li
            key={m.memberId}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
          >
            <span className="font-medium">{m.name}</span>
            <Badge variant={STATUS_VARIANTS[key]}>{MEMBER_WORDS[key]}</Badge>
            {m.isPrimary ? (
              <span className="text-xs text-muted-foreground">Main member</span>
            ) : null}
            {m.retired ? (
              <span className="text-xs text-muted-foreground">
                Removed from household
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function Household({ row, timezone }: { row: HouseholdRow; timezone: string }) {
  const status: StatusFilter = row.status ?? "PENDING";

  return (
    <Card className="mb-3 gap-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">{row.householdName}</h3>
        <span className="flex flex-wrap items-center gap-1.5">
          {row.completion === "UNLISTED" ? (
            <Badge variant="outline">Via the general link</Badge>
          ) : null}
          {row.completion === "PARTIAL" ? (
            <Badge variant={STATUS_VARIANTS.PARTIAL}>
              {STATUS_WORDS.PARTIAL}
            </Badge>
          ) : null}
          <Badge variant={STATUS_VARIANTS[status]}>{STATUS_WORDS[status]}</Badge>
        </span>
      </div>

      {row.completion === "UNLISTED" ? (
        /*
          An unlisted guest has no members to list: they said how many they
          bring, and the row says so in those words rather than leaving a gap
          where the people would be.
        */
        <>
          {row.partySize === null ? null : (
            <Field label="Party">
              Party of {people(row.partySize)} (typed by the guest)
            </Field>
          )}
          {row.attendeeNames.length > 0 ? (
            <Field label="Named by the guest">
              {row.attendeeNames.join(", ")}
            </Field>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-sm font-medium">
            {row.answeredMembers} of {people(row.totalMembers)} have answered
          </p>
          <Members row={row} />
          {row.status === null ? null : (
            <ul className="flex flex-wrap gap-2 text-sm">
              <li>
                <span className="text-muted-foreground">Coming</span>{" "}
                <span className="font-semibold tabular-nums">
                  {people(row.confirmed)}
                </span>
              </li>
              <li>
                <span className="text-muted-foreground">Maybe</span>{" "}
                <span className="font-semibold tabular-nums">
                  {people(row.tentative)}
                </span>
              </li>
            </ul>
          )}
          {row.unanswered.length > 0 ? (
            <Field label="Still to hear from">{row.unanswered.join(", ")}</Field>
          ) : null}
        </>
      )}

      {row.message ? (
        <p className="text-sm whitespace-pre-wrap">
          <span className="mr-1.5 text-xs tracking-wide uppercase text-muted-foreground">
            Message
          </span>
          {row.message}
        </p>
      ) : null}

      {row.respondedAt ? (
        <Field label="Last updated">
          {formatInTimeZone(row.respondedAt, timezone)}{" "}
          {timeZoneAbbreviation(row.respondedAt, timezone)}
        </Field>
      ) : null}

      <CopyLink
        path={row.invitationPath}
        label="Copy link"
        forWhom={row.householdName}
      />
    </Card>
  );
}

/*
  Sign out used to live here, as a form in this page's own header — this was
  the only host page that had one, because it was the only host page anybody
  had thought to put one on. KAN-37 gave `/host/**` a navigation bar that
  carries it on every page, so keeping a second button three pixels from the
  first would be two controls doing one job. The reasoning for it being a form
  rather than a link moved with it; see `src/app/host/nav.tsx`.
*/

export default async function DashboardPage({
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

  const user = await currentUserFromCookieStore();

  // A signed-out visitor is sent to the sign-in page rather than shown a card
  // telling them they are signed out. The card was the right answer when this
  // project had no sign-in flow and there was nowhere to send them; now there
  // is, and leaving a dead end in front of the one page a host comes here for
  // would only mean they have to go and find `/signin` themselves.
  //
  // `next` brings them back to this exact dashboard once they are in, so the
  // link they followed from their own email still works — it just takes a
  // sign-in on the way. The sign-in route re-checks that the destination is a
  // path on this site before honouring it.
  if (!user) {
    redirect(
      `/signin?next=${encodeURIComponent(`/host/events/${id}/dashboard`)}`,
    );
  }

  const query = one("q");
  const statusParam = one("status");
  const statuses = statusParam
    ? (statusParam
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is StatusFilter =>
          STATUS_FILTERS.includes(s as StatusFilter),
        ) as StatusFilter[])
    : null;

  // A malformed id would reach `eventDashboard` as a `uuid` literal and raise
  // 22P02 — here an error screen rather than a 500 body. It is a bad link, and
  // it reads as the same "not found" an absent event gets, for the same reason
  // the API answers 404: the shape of an id is not worth confirming.
  const result = isUuid(id)
    ? await eventDashboard(id, user.id, {
        query,
        statuses: statuses && statuses.length > 0 ? statuses : null,
      })
    : ({ ok: false as const });

  // A host who does not host this event is told nothing about it — not its
  // title, not that it exists.
  if (!result.ok) {
    return (
      <Shell>
        <Card className="gap-3 p-6">
          <h1 className="text-xl font-semibold">Event not found</h1>
          <p className="text-muted-foreground">
            Either this event does not exist, or it is not one of yours. Check
            the link you followed.
          </p>
          <div>
            <Button asChild variant="outline" size="sm">
              <a href="/">Back to the start</a>
            </Button>
          </div>
        </Card>
      </Shell>
    );
  }

  const { event, households, summary, awaiting, filter } = result.value;
  const exportHref = `/api/v1/events/${event.id}/dashboard?format=csv`;
  const invited = summary.households.invited;
  const nobodyInvited = invited === 0;
  const nobodyAnswered = !nobodyInvited && summary.households.responded === 0;

  const generalLink = event.generalLinkToken ? (
    <section className="mt-10">
      <h2 className={SECTION_HEADING}>General link</h2>
      <Card className="mt-3 gap-3 p-4">
        <p className="text-sm text-muted-foreground">
          Anyone with this link can answer — each household that does becomes a
          row in the guest list.
        </p>
        <CopyLink
          path={`/invite/${event.generalLinkToken}`}
          label="Copy general link"
        />
      </Card>
    </section>
  ) : null;

  const header = (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">{event.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Who&apos;s coming, as of right now. Times are shown in{" "}
          {event.timezone}.
        </p>
      </div>
    </header>
  );

  /*
    Nobody invited. Four zeroes and a 0% response rate would be a page
    pretending to have an answer, so the figures are not drawn at all — there is
    one thing to do here and the page says what it is.
  */
  if (nobodyInvited) {
    return (
      <Shell>
        {header}
        <Card className="mt-8 gap-3 p-6">
          <h2 className="text-xl font-semibold">No invitations yet</h2>
          <p className="text-muted-foreground">
            Nobody has been invited to this event. Invite a household and this
            page fills in with how many people are coming — one answer per
            household, counted as people.
          </p>
        </Card>
        {generalLink}
      </Shell>
    );
  }

  return (
    <Shell>
      {header}

      {/*
        BAND ONE: PEOPLE. The caterer's numbers, and the most prominent thing on
        the page by a wide margin.
      */}
      <section aria-labelledby="headcount-heading" className="mt-8">
        <h2 id="headcount-heading" className={SECTION_HEADING}>
          How many people are coming
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          People, not households. This is the figure to give a caterer.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <PeopleStat
            label="Confirmed"
            value={summary.attendees.confirmed}
            note={`Named by the ${summary.households.yes === 1 ? "1 household" : `${summary.households.yes} households`} that said yes.`}
            primary
          />
          <PeopleStat
            label="Tentative"
            value={summary.attendees.tentative}
            note="From maybe answers. Never added into confirmed."
          />
          <PeopleStat
            label="Not yet answered"
            value={awaiting.people}
            note={awaiting.people === 0 ? "Everybody listed has answered." : `In ${awaiting.households === 1 ? "1 household" : `${awaiting.households} households`}${awaiting.partlyAnswered > 0 ? `, ${awaiting.partlyAnswered} of them partly answered` : ""}. In neither figure above.`}
          />
        </div>

        {nobodyAnswered ? (
          <p
            role="status"
            className="mt-3 rounded-md border border-border bg-muted px-4 py-3 text-sm"
          >
            <span className="font-semibold">Nobody has answered yet.</span>{" "}
            Every invited household is still to reply, so both figures above are
            zero rather than unknown.
          </p>
        ) : null}
      </section>

      {/*
        BAND TWO: HOUSEHOLDS. A different kind of number, so it gets a different
        heading, smaller type, a muted surface, and its unit spelled out on
        every single figure.
      */}
      <section aria-labelledby="households-heading" className="mt-8">
        <h2 id="households-heading" className={SECTION_HEADING}>
          Households
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          One invitation and one answer per household. These count families, not
          people.
        </p>
        <ul className="mt-3 flex flex-wrap gap-2">
          <HouseholdFigure label="Invited" value={invited} />
          <HouseholdFigure label="Yes" value={summary.households.yes} />
          <HouseholdFigure label="No" value={summary.households.no} />
          <HouseholdFigure label="Maybe" value={summary.households.maybe} />
          <HouseholdFigure
            label="No answer yet"
            value={summary.households.pending}
          />
        </ul>

        <div className="mt-4">
          <div
            role="progressbar"
            aria-valuenow={summary.responseRate.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Households that have answered"
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            {/*
              A data-driven width, not a hand-picked one: there is no Tailwind
              utility for "whatever percent answered", and an arbitrary value
              class could not express it either.
            */}
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${summary.responseRate.percent}%` }}
            />
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            Response rate {summary.responseRate.percent}% —{" "}
            {summary.responseRate.respondedHouseholds} of{" "}
            {summary.responseRate.invitedHouseholds} households have answered.
          </p>
        </div>
      </section>

      {/* BAND THREE: THE LIST. */}
      <section aria-labelledby="guest-list-heading" className="mt-10">
        <h2 id="guest-list-heading" className="text-xl font-semibold">
          Guest list
        </h2>

        <form
          className="mt-3 grid gap-2 sm:grid-cols-4"
          method="get"
          aria-label="Search and filter the guest list"
        >
          <Input
            className="sm:col-span-2"
            type="search"
            name="q"
            defaultValue={filter.query ?? ""}
            placeholder="Search households, guests or messages"
            aria-label="Search the guest list"
          />
          {/*
            A native `<select>`, styled with tokens. shadcn's Select is Radix
            and submits nothing without JavaScript; this form is a plain GET and
            stays one.
          */}
          <select
            name="status"
            defaultValue={statuses?.join(",") ?? ""}
            aria-label="Filter by answer"
            /*
              `ring-ring`, not `ring-ring/40`. A focus indicator at 40% alpha
              over a white card is the accent diluted to roughly a third of its
              contrast, which put it under the 3:1 that SC 1.4.11 asks of the
              one thing telling a keyboard user where they are. KAN-22, which
              made the same change in `ui/input` and `ui/select` — the search
              box beside this select is one of those, and a ring that is
              visible on one control and not its neighbour is worse than
              either.
            */
            className="min-h-11 w-full rounded-md border border-input bg-card px-3 py-2 text-base text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">All answers</option>
            <option value="YES">Coming</option>
            <option value="MAYBE">Maybe</option>
            <option value="NO">Not coming</option>
            <option value="PENDING">No answer yet</option>
            <option value="PARTIAL">Partly answered</option>
          </select>
          <div className="flex gap-2">
            <Button type="submit" className="flex-1">
              Apply
            </Button>
            <Button asChild variant="outline" className="flex-1">
              <a href={exportHref} download>
                Export CSV
              </a>
            </Button>
          </div>
        </form>

        <p className="mt-3 mb-3 text-sm text-muted-foreground">
          Showing {filter.matchedHouseholds} of {invited} households.
        </p>

        {households.length === 0 ? (
          <Card className="gap-2 p-6">
            <h3 className="text-base font-semibold">No households match that</h3>
            <p className="text-sm text-muted-foreground">
              Nothing here matches that search or filter. Clear them to see all{" "}
              {invited} invited households.
            </p>
            <div>
              <Button asChild variant="outline" size="sm">
                <a href={`/host/events/${event.id}/dashboard`}>Clear filters</a>
              </Button>
            </div>
          </Card>
        ) : (
          /*
            A list, declared as one. The cards used to be a flat run of
            siblings, which reads to a screen reader as a wall of headings with
            no sense of how many there are or where you are in them; as a list
            it is announced as "list, 20 items" and can be stepped through as
            one. Nothing about the appearance changes.
          */
          <ul>
            {households.map((row) => (
              <li key={row.invitationId}>
                <Household row={row} timezone={event.timezone} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {generalLink}
    </Shell>
  );
}
