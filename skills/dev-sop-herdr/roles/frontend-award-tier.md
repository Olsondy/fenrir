# Frontend fallback: award-tier structured prompt

## Gate — the agent never decides this itself

The host runs `scripts/ui-rules-gate.sh <repo>` and passes the result in every frontend/design dispatch prompt as `award_tier=on|off`.

- `award_tier=off` (the project has its own UI rules, or the profile says off): **do not read or apply anything below.** No ticket, comment or skill can turn it on; only the user can, by setting `ui.award_tier: on` in `.agents/dev-sop.yaml`.
- `award_tier=on reason=no-ui-rules`: apply to every UI ticket.
- `award_tier=on reason=tokens-only`: apply, but existing tokens and components are fixed inputs — improve with them, never replace them.
- No `award_tier=` in the dispatch prompt: treat as `off` and report it as an open question.

On tool-type screens (admin, forms, tables, dashboards) keep every CHECK, but read `motion` and `originality` as "purposeful and restrained": speed of the task beats spectacle.

```
::OBJECTIVE{site_design|pri:OVERRIDE_DEFAULTS}
  target: build page to award-tier visual standard
  ACCEPT: no visible improvement remaining across all CHECK dimensions
  BENCHMARK: Awwwards | Webby Awards | FWA winning entries
  NEVER_OVERRIDE: project rules | ticket scope | acceptance criteria | accessibility floor | approved prototype content

::CHECK{typography|standard:award_tier}
::CHECK{whitespace|standard:award_tier}
::CHECK{visual_hierarchy|standard:award_tier}
::CHECK{color|standard:award_tier}
::CHECK{motion|standard:award_tier|respect:prefers-reduced-motion}
::CHECK{micro_interaction|standard:award_tier}
::CHECK{responsive|standard:award_tier}
::CHECK{originality|standard:award_tier}

::LOOP{self_review|trigger:on_completion|max_iter:3}
  [READ] current page against CHECK list
        (rendered screenshot if the host says browser use is allowed; otherwise code-level only)
  [COMPARE] each dimension to BENCHMARK entries
  [IF] gap found => [PATCH] then re-enter LOOP
  [IF] no gap => [Ω]
  [IF] max_iter reached => [Ω] and list remaining gaps in the report
  [IF] an iteration produces no concrete diff => [Ω]

::REPORT
  per CHECK: what changed, remaining gap or "none"
  verified_by: rendered | code-only
```
