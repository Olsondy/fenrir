#!/usr/bin/env bash
# List a parent issue's open sub-issues with stage, role and open blockers.
# Usage: frontier.sh <parent-issue> [owner/repo]
# Output: one TSV row per open sub-issue:
#   number  stage  role  ready(yes/no)  open_blockers  title
set -euo pipefail
parent="${1:?usage: frontier.sh <parent-issue> [owner/repo]}"
repo="${2:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"

gh api --paginate "repos/$repo/issues/$parent/sub_issues" \
  -q '.[] | select(.state=="open") | [.number, ([.labels[].name] | join(",")), .title] | @tsv' |
while IFS=$'\t' read -r num labels title; do
  open_blockers=$(gh api --paginate "repos/$repo/issues/$num/dependencies/blocked_by" \
    -q '[.[] | select(.state=="open") | "#\(.number)"] | join(",")')
  stage=$(tr ',' '\n' <<<"$labels" | grep '^sop:' | head -1 || true)
  role=$(tr ',' '\n' <<<"$labels" | grep '^role:' | head -1 || true)
  ready=no
  if [[ ",$labels," == *",ready-for-agent,"* && -z "$open_blockers" ]]; then ready=yes; fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$num" "${stage:--}" "${role:--}" "$ready" "${open_blockers:--}" "$title"
done
