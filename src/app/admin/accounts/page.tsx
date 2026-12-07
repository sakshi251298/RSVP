import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { can } from "@/auth/permissions";
import { USER_ROLES } from "@/db/schema";
import { listAccounts, type AccountView } from "@/services/accounts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice, Problem } from "@/app/host/families/fields";
import { SelectField } from "@/app/host/events/fields";
import { assignRoleAction } from "./actions";

/**
 * Who has an account, and what they may do.
 *
 * ## What this page is not
 *
 * It is not a view of the service's data. It lists **accounts** — the people
 * who signed up — and nothing about anybody's households, family members,
 * events or guest lists, because no role in this application grants access to
 * those. An administrator here can see that a person exists and change what
 * kind of account they have; they cannot see who is in that person's family.
 * That is not an omission to be filled in later: see the long note in
 * `auth/permissions` before adding a column to this table.
 *
 * ## The gating here is cosmetic
 *
 * Every read goes through `listAccounts(user.id)`, which runs the role gate
 * itself and refuses with `FORBIDDEN`. The page does not decide; it renders
 * what it was given. The `can(...)` call below decides only whether to *draw*
 * a control — and the control's action re-checks on the server, because a form
 * that was not drawn is not a lock.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

const PATH = "/admin/accounts";

export default async function AccountsPage({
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
  if (!user) redirect(`/signin?next=${encodeURIComponent(PATH)}`);

  const result = await listAccounts(user.id);

  /**
   * A refusal, not a 404 and not a redirect.
   *
   * The caller is signed in and this is a real page at a path that is the same
   * for everybody, so pretending it does not exist would only leave them
   * guessing. It names no account and does not say who *does* have access —
   * there is nothing to learn here beyond "not you".
   */
  if (!result.ok) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
        <h1 className="text-2xl font-semibold">Accounts</h1>
        <Problem>
          This page is not available to your account.
        </Problem>
      </main>
    );
  }

  const accounts = result.value;
  const mayAssign = can(user.role, "accounts:assign-role");
  const error = one("error");
  const changed = one("changed");

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-2xl font-semibold">Accounts</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Everyone who has signed up, and what their account may do. Changing a
        role takes effect on that person&rsquo;s next request.
      </p>

      {changed ? (
        <Notice takeFocus>{changed} now has a new role.</Notice>
      ) : null}
      {error === "forbidden" ? (
        <Problem>Your account is not permitted to change roles.</Problem>
      ) : null}
      {error === "not_found" ? (
        <Problem>That account no longer exists.</Problem>
      ) : null}
      {error === "cannot_change_own_role" ? (
        <Problem>
          You cannot change your own role. Ask another administrator.
        </Problem>
      ) : null}
      {error === "invalid" ? (
        <Problem>That is not a role this service has.</Problem>
      ) : null}

      {mayAssign ? null : (
        <Notice>
          You can see this list but not change it. Assigning a role needs an
          administrator.
        </Notice>
      )}

      <h2 className="mt-10 text-lg font-semibold">
        {accounts.length === 1 ? "1 account" : `${accounts.length} accounts`}
      </h2>

      <ul className="mt-4 flex list-none flex-col gap-3 p-0">
        {accounts.map((account) => (
          <li key={account.id}>
            <AccountCard
              account={account}
              isSelf={account.id === user.id}
              mayAssign={mayAssign}
            />
          </li>
        ))}
      </ul>
    </main>
  );
}

/**
 * One account.
 *
 * The role control is drawn when the viewer may assign roles **and** the row
 * is not their own — the second condition because `assignRole` refuses a
 * self-change outright, and offering a control that is certain to be refused
 * is worse than not offering one. The reason is written on the row rather than
 * left as a silent absence.
 */
function AccountCard({
  account,
  isSelf,
  mayAssign,
}: {
  account: AccountView;
  isSelf: boolean;
  mayAssign: boolean;
}) {
  return (
    <Card className="gap-2 py-4">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle className="text-base font-medium">
          {account.email}
          {isSelf ? (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              (you)
            </span>
          ) : null}
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="muted">{account.role}</Badge>
          {account.emailVerified ? null : (
            <Badge variant="muted">Unconfirmed address</Badge>
          )}
        </div>
      </CardHeader>

      {account.displayName ? (
        <CardContent className="text-sm text-muted-foreground">
          {account.displayName}
        </CardContent>
      ) : null}

      {mayAssign && !isSelf ? (
        <CardContent>
          {/*
            A plain form with a real submit button and no `onSubmit`: it posts
            and works with JavaScript turned off, like every other form in this
            project. The account id travels in a hidden field and is proof of
            nothing — the action re-reads the caller from the cookie and the
            service runs the gate.
          */}
          <form
            action={assignRoleAction}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <input type="hidden" name="userId" value={account.id} />
            {/*
              Both controls name the account they act on.

              This page is one row per registered address, and every row used
              to carry a select labelled "Role" and a button reading "Change
              role" — correct markup, with a real `label[for]` and a unique
              id, and unusable in a control list: forty accounts read as forty
              identical pairs. The row is the context a sighted administrator
              reads; this is that row, said. SC 2.4.6.

              The address is appended inside the label rather than replacing
              it, so the visible word "Role" is still the start of the
              accessible name and the button's visible words are still inside
              its own (SC 2.5.3). Changing the wrong person's role is not a
              typo — it is a privilege grant.
            */}
            <SelectField
              className="sm:flex-1"
              id={`role-${account.id}`}
              label={
                <>
                  Role<span className="sr-only"> for {account.email}</span>
                </>
              }
              name="role"
              options={USER_ROLES}
              value={account.role}
            />
            <Button
              type="submit"
              variant="outline"
              aria-label={`Change role for ${account.email}`}
            >
              Change role
            </Button>
          </form>
        </CardContent>
      ) : null}

      {mayAssign && isSelf ? (
        <CardContent className="text-sm text-muted-foreground">
          You cannot change your own role. Ask another administrator.
        </CardContent>
      ) : null}
    </Card>
  );
}
