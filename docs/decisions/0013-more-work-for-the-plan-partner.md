# ADR 0013: More work for the plan partner, one send-back rule

- Status: accepted
- Date: 2026-12-26
- Amended by: [ADR 0014](0014-sub-tickets.md) (the split is part of both plans)
- Amends: [ADR 0012](0012-lite-and-full.md) (prototypes at both levels, findings at `full`)
- Issue: [#89](https://github.com/Olsondy/fenrir/issues/89)

## Context

The plan partner, a second vendor, wrote one independent plan at `full` and was then done. Nobody but the host checked the merged plan before the user signed it off, and the user saw one prototype, so there was nothing to choose from.

At `full`, every finding went back to the worker. In the run for [#82](https://github.com/Olsondy/fenrir/issues/82) the corrections took 48 minutes of worker time, against 36 minutes for the first attempts.

## Decision

The rules are in the [skill](../../skills/fenrir/SKILL.md) (§3.2 to §3.4, §4.4) and the [role packet](../../skills/fenrir/roles/plan-partner.md).

### A second prototype, at both levels

- Whenever a run has a prototype, the partner makes one too. The user picks one or asks for parts of both; the host then makes one final prototype. `plan.md` names the reference for the build and the review.
- The partner sees neither the host's prototype nor a draft the host was given. Otherwise its version would only follow the first.
- Its final message is the HTML file, which the host saves unchanged. The partner cannot write files, and it may be unable to run shell commands.

### A review of the merged plan, at `full`

- The partner checks the merged plan once, in a new session. The user sees each finding at sign-off with what the host did about it and why any was rejected. The user judges the result, so a second round would add time and no new view.
- The prototypes come after this review, because a finding can change the views they show.
- The review carries no verdict in the event log. `fenrir mark merge` reads the latest verdict of a run, which has to be that of a code review.

### A missing contribution does not stop the run

When the partner's prototype or plan review fails or is unusable, it gets one more try. After that the run goes on with what the host has, and the sign-off message says so. Both are additions to work that the host has done anyway. The independent plan is not: when it fails again, the host still asks the user.

The second try is not recorded as `rework`. At `lite` that would use up the one automatic send-back of the run.

### One rule for send-backs

`full` sends back what `lite` sends back, by the rule in §4.4 of the skill. The PR lists all other findings for the user. The reviewer's verdict follows the same rule, which the host puts into the prompt. The limits on how often work goes back and the number of review cycles stay as they are.

## Consequences

- A `full` run waits for the partner once more before sign-off. The second prototype is made while the host makes its own.
- A project that has its own copy of the partner's packet must add the two new jobs to it. `fenrir doctor` warns when a copy differs from the built-in packet.
- More small findings stay open at `full` until the user decides at the merge.

## Alternatives considered

- **Let the partner write the prototype file.** It would need write permission in its sandbox for one file.
- **Show the partner the host's prototype and ask for improvements.** Cheaper, but the user would get variations of one design.
- **Repeat the plan review until nothing is found.** Each round costs time before the user sees anything.
