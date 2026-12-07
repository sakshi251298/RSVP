import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { listFamilies } from "@/services/families";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createFamilyAction } from "./actions";
import { Field, Notice, Problem } from "./fields";
import { memberCountLabel } from "./member-count";

/**
 * The households a host maintains.
 *
 * Every read on this page goes through `listFamilies(user.id)`, which scopes
 * its own query by owner. There is no fetch here that does not carry the
 * caller's id — the existence of somebody else's household is itself private.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your households",
  robots: { index: false, follow: false },
};

export default async function FamiliesPage({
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
  if (!user) redirect(`/signin?next=${encodeURIComponent("/host/families")}`);

  const families = await listFamilies(user.id);
  const error = one("error");

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-2xl font-semibold">Your households</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        A household is the unit of invitation: invite one and everybody in it
        hears about the event, and the household answers once.
      </p>

      {error === "name" ? <Problem>A household needs a name.</Problem> : null}
      {error === "missing" ? (
        <Problem>
          That household no longer exists, or it is not one of yours.
        </Problem>
      ) : null}
      {error === "forbidden" ? (
        <Problem>
          Your account is not permitted to keep households. Nothing you typed
          was wrong.
        </Problem>
      ) : null}
      {one("deleted") ? (
        <Notice takeFocus>
          The household and its member list have been deleted.
        </Notice>
      ) : null}

      <Card className="mt-8 gap-4 py-5">
        <CardHeader>
          {/*
            An `h2`, where this was a `CardTitle`. `CardTitle` renders an `h3`,
            and the only heading above it is this page's `h1` — so the outline
            jumped a level, on the ladder a screen-reader user climbs to find
            this form at all. The level is the semantics; the size is the
            class, and it is unchanged.
          */}
          <h2 className="text-lg font-semibold">New household</h2>
        </CardHeader>
        <CardContent>
          <form
            action={createFamilyAction}
            className="flex flex-col gap-4 sm:flex-row sm:items-end"
          >
            <Field
              className="sm:flex-1"
              label="Household name"
              name="name"
              required
              maxLength={200}
              autoComplete="off"
              placeholder="The Patels"
              hint="Whatever this household is called between you — it is what the guest list will show."
            />
            <Button type="submit">Create household</Button>
          </form>
        </CardContent>
      </Card>

      <h2 className="mt-10 text-lg font-semibold">
        {families.length === 1 ? "1 household" : `${families.length} households`}
      </h2>

      {families.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Nothing here yet. Add a household above, then add the people in it —
          you only do that once, and every invitation after that reaches all of
          them.
        </p>
      ) : (
        <ul className="mt-4 flex list-none flex-col gap-3 p-0">
          {families.map((family) => (
            <li key={family.id}>
              <Card className="gap-2 py-4">
                <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
                  <CardTitle>
                    <Link
                      className="text-foreground underline-offset-4 hover:underline"
                      href={`/host/families/${family.id}`}
                    >
                      {family.name}
                    </Link>
                  </CardTitle>
                  <Badge variant="muted">
                    {memberCountLabel(
                      family.activeMemberCount,
                      family.memberCount,
                    )}
                  </Badge>
                </CardHeader>
                {family.activeMemberCount > 0 ? (
                  <CardContent className="text-sm text-muted-foreground">
                    {family.members
                      .filter((m) => m.isActive)
                      .map((m) => m.name)
                      .join(", ")}
                  </CardContent>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
