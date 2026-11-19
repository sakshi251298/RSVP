# Issue tracker: Jira

Issues for this repo live in Jira, reached through the Atlassian MCP connector.

| | |
|---|---|
| Site | `https://sakshipatel2598.atlassian.net` |
| Cloud ID | `e5e41fae-c13e-4ea4-9b51-9980d2aa0125` |
| Project | `KAN` — "RSVP 1" (software, team-managed) |
| Issue types | `Epic` (10008), `Story` (10011), `Task` (10010), `Subtask` (10009) |

The site also holds `RSVP` and `SUP`, both **service-desk** projects. Despite
its name, `RSVP` is a JSM queue, not the development project. Engineering work
goes in `KAN`.

## Conventions

- An Epic groups a feature; Stories hang off it via the parent field
- The spec lives alongside the Epic (description, or a linked Confluence page)
- Triage state is the Jira **Labels** field — see `triage-labels.md`
- Conversation history lives in Jira comments

## When a skill says "publish to the issue tracker"

Draft first, publish second. Write the tickets as markdown under
`.scratch/<feature-slug>/` and let the user read them, then create them with
`createJiraIssue` once approved. Never create issues in Jira unreviewed — a
spec of any size turns into dozens of tickets, and deleting them afterwards is
far more work than reading them beforehand.

## When a skill says "fetch the relevant ticket"

`getJiraIssue` by key, or `searchJiraIssuesUsingJql` to find it.

## Connector notes

- Pass the **site URL** as `cloudId`, not the UUID. The UUID has returned
  `404 Site temporarily unavailable` where the URL succeeded on the same call.
- The connector needs OAuth via `/mcp`. Claude cannot start that flow.

## PRs as a request surface

Off.
