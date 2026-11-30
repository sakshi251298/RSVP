import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { formatInTimeZone, timeZoneAbbreviation } from "@/domain/deadline";
import {
  eventDashboard,
  STATUS_FILTERS,
  type HouseholdRow,
  type StatusFilter,
} from "@/services/dashboard";
import { CopyLink } from "./copy-link";
import { dashboardStyles } from "./styles";

/**
 * What the host sees: who is coming, one row per household, and the two numbers
 * they will read out to a caterer.
 *
 * Both numbers are derived on this request, from the same rows the list below
 * them is built from — the page cannot show a total that disagrees with the
 * households it is showing, because they are the same read.
 *
 * **Authentication.** There is still no login flow in this project by ruling,
 * so the page authenticates with the same opaque session the API takes — but
 * it now reads it from an `HttpOnly` cookie, not from `?token=` in the query
 * string. The query-string version put a live credential in browser history,
 * in the server's access log and in every proxy between; this version is not
 * in the URL at all and cannot be read by script on the page. The browser gets
 * the cookie from `POST /api/v1/session`, once, presenting the bearer token.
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
    <>
      <style dangerouslySetInnerHTML={{ __html: dashboardStyles }} />
      <main className="wrap">{children}</main>
    </>
  );
}

function Stat({
  label,
  value,
  unit,
  primary = false,
}: {
  label: string;
  value: number | string;
  unit: string;
  primary?: boolean;
}) {
  return (
    <div className={primary ? "stat primary" : "stat"}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-unit">{unit}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="field">
      <span className="field-label">{label}</span>
      {children}
    </p>
  );
}

const STATUS_WORDS: Record<StatusFilter, string> = {
  YES: "Coming",
  NO: "Not coming",
  MAYBE: "Maybe",
  PENDING: "No answer yet",
};

function Household({ row, timezone }: { row: HouseholdRow; timezone: string }) {
  const status: StatusFilter = row.status ?? "PENDING";

  return (
    <article className="card household">
      <div className="household-head">
        <span className="household-name">{row.householdName}</span>
        <span className={`pill ${status}`}>{STATUS_WORDS[status]}</span>
      </div>

      {/* People, named as people — never printed next to a household count. */}
      {row.partySize === null ? null : (
        <Field label="Party size">
          {row.partySize} {row.partySize === 1 ? "person" : "people"}
        </Field>
      )}

      {row.attendeeNames.length > 0 ? (
        <Field label="Guests">{row.attendeeNames.join(", ")}</Field>
      ) : null}

      {row.message ? (
        <p className="field message">
          <span className="field-label">Message</span>
          {row.message}
        </p>
      ) : null}

      {row.respondedAt ? (
        <Field label="Last updated">
          {formatInTimeZone(row.respondedAt, timezone)}{" "}
          {timeZoneAbbreviation(row.respondedAt, timezone)}
        </Field>
      ) : null}

      <CopyLink path={row.invitationPath} label="Copy link" />
    </article>
  );
}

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
        <div className="card">
          <h1>Event not found</h1>
          <p>
            Either this event does not exist, or it is not one of yours. Check
            the link you followed.
          </p>
        </div>
      </Shell>
    );
  }

  const { event, households, summary, filter } = result.value;
  const exportHref = `/api/v1/events/${event.id}/dashboard?format=csv`;

  return (
    <Shell>
      {/*
        Sign out. A plain form rather than a link, because signing out ends a
        session and so must not be reachable by anything that merely prefetches
        or crawls a URL — and `GET` is exactly what those do. Unstyled, like
        the sign-in pages: the design-system ticket re-skins every page at once.
      */}
      <form method="post" action="/api/v1/auth/signout">
        <input type="hidden" name="next" value="/signin" />
        <button type="submit">Sign out</button>
      </form>

      <h1>{event.title}</h1>
      <p className="sub">
        Who&apos;s coming, as of right now. Times are shown in {event.timezone}.
      </p>

      {/* The caterer's numbers. People and households are never added together,
          and each says which it is under its own figure. */}
      <section className="headline" aria-label="Headcount">
        <Stat
          label="Confirmed"
          value={summary.attendees.confirmed}
          unit="people"
          primary
        />
        <Stat
          label="Tentative"
          value={summary.attendees.tentative}
          unit="people (maybe)"
        />
        <Stat
          label="Responded"
          value={summary.households.responded}
          unit="households"
        />
        <Stat
          label="Invited"
          value={summary.households.invited}
          unit="households"
        />
      </section>

      <ul className="counts" aria-label="Households by answer">
        <li>
          Yes <span className="n">{summary.households.yes}</span> households
        </li>
        <li>
          No <span className="n">{summary.households.no}</span> households
        </li>
        <li>
          Maybe <span className="n">{summary.households.maybe}</span> households
        </li>
        <li>
          No answer yet <span className="n">{summary.households.pending}</span>{" "}
          households
        </li>
      </ul>

      <p className="rate">
        Response rate {summary.responseRate.percent}% —{" "}
        {summary.responseRate.respondedHouseholds} of{" "}
        {summary.responseRate.invitedHouseholds} households have answered.
      </p>

      <h2>Guest list</h2>

      <form className="controls" method="get">
        <input
          type="search"
          name="q"
          defaultValue={filter.query ?? ""}
          placeholder="Search households, guests or messages"
          aria-label="Search the guest list"
        />
        <select
          name="status"
          defaultValue={statuses?.join(",") ?? ""}
          aria-label="Filter by answer"
        >
          <option value="">All answers</option>
          <option value="YES">Coming</option>
          <option value="MAYBE">Maybe</option>
          <option value="NO">Not coming</option>
          <option value="PENDING">No answer yet</option>
        </select>
        <button type="submit">Apply</button>
        <a className="export" href={exportHref} download>
          Export CSV
        </a>
      </form>

      <p className="sub">
        Showing {filter.matchedHouseholds} of {summary.households.invited}{" "}
        households.
      </p>

      {households.length === 0 ? (
        <p className="card empty">No households match that.</p>
      ) : (
        households.map((row) => (
          <Household key={row.invitationId} row={row} timezone={event.timezone} />
        ))
      )}

      {event.generalLinkToken ? (
        <>
          <h2>General link</h2>
          <div className="card">
            <p className="field">
              Anyone with this link can answer — each household that does
              becomes a row above.
            </p>
            <CopyLink
              path={`/invite/${event.generalLinkToken}`}
              label="Copy general link"
            />
          </div>
        </>
      ) : null}
    </Shell>
  );
}
