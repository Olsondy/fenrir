# Ticket protocol

Tickets are GitHub Issues. Project triage labels (`ready-for-agent`, `ready-for-human`, `needs-info`, …) keep their meaning; the SOP adds two label families.

## Labels

| Label | Meaning |
| --- | --- |
| `role:frontend` / `role:backend` | Implementer role. UI tickets that need a prototype also get `needs-prototype`. |
| `needs-prototype` | Ticket starts at `sop:design`. |
| `sop:design` | Prototype in progress or queued |
| `sop:design-gate` | Prototype waiting for the host's approval |
| `sop:build` | Implementation queued / in progress |
| `sop:review` | Cross review in progress |
| `sop:rework` | Review requested changes; back to implementer |
| `sop:accept` | Reviews passed; waiting merge + closeout |

Exactly one `sop:*` stage label per open ticket. Only the host changes stage labels.

Create missing labels once per repo (outward-facing; confirm with the user first):

```bash
for l in sop:design sop:design-gate sop:build sop:review sop:rework sop:accept role:frontend role:backend needs-prototype; do
  gh label create "$l" --color ededed 2>/dev/null || true
done
```

## Relationships (gh)

Sub-issue and blocked-by endpoints take the issue's REST numeric `id`, not its number:

```bash
id() { gh api "repos/$REPO/issues/$1" -q .id; }
gh api -X POST "repos/$REPO/issues/<parent>/sub_issues" -F sub_issue_id="$(id <child>)"
gh api -X POST "repos/$REPO/issues/<child>/dependencies/blocked_by" -F issue_id="$(id <blocker>)"
```

Read back with `scripts/frontier.sh <parent>` after publishing; the text `## Blocked by` list in each body must match the native edges.

## Markers

Every SOP comment starts with one HTML marker line so the host can parse it with `gh issue view N --json comments`:

```
<!-- sop:dispatch role=frontend agent=fe-142 branch=feat/142-like-reading cycle=1 -->
<!-- sop:report role=frontend agent=fe-142 commit=abc1234 cycle=1 -->
<!-- sop:review role=review agent=rv-142 verdict=passed|needs_changes cycle=1 -->
<!-- sop:gate stage=design verdict=approved|rejected by=host -->
<!-- sop:merge by=human|host|review commit=<merge sha> -->
<!-- sop:notify stage=accept -->
```

## Report

Implementer and design reports (`sop:report`) must contain:

```markdown
<!-- sop:report role=<role> agent=<name> commit=<sha or none> cycle=<C> -->
## Result
What was delivered, mapped to each acceptance criterion.
## Changes
Branch, commits, files or prototype path.
## Verification
Commands actually run and their results. "not run" is allowed with a reason.
## Open questions
Anything needing a human decision, or "none".
```

Review comments (`sop:review`) contain `## Verdict`, `## Findings` (each: file:line, severity, what breaks), and for the `review` role `## Verification` with commands and results.

The host rejects a report that lacks any section, claims tests it did not run, or references a commit not on the ticket branch.

## Agent final line

Every dispatched agent ends its turn with exactly one line on screen, so the host can also detect completion from the pane:

```
SOP-DONE #<issue> <role> <passed|needs_changes|submitted|blocked> cycle=<C>
```

`<C>` is the cycle from the dispatch prompt. A reused implementer pane keeps earlier cycles' lines in its scrollback, so the host matches the current cycle, and the ticket marker stays the source of truth.
