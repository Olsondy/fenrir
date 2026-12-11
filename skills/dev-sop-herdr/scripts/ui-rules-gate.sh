#!/usr/bin/env bash
# Decide whether the award-tier frontend fallback may run in a repo.
# Usage: ui-rules-gate.sh [repo-dir]
# Prints:  award_tier=<on|off>  reason=<...>  then one evidence line per signal.
# Exit 0 always; the first line is the decision.
#
#   strong signal (project has its own UI rules)      -> off
#   only weak signals (tokens / component library)    -> on, constrained to existing tokens/components
#   no signal                                         -> on
#   .dev-sop/config.yaml  ui.award_tier: on|off       -> explicit override, wins
#   (the legacy .agents/dev-sop.yaml is read when .dev-sop/config.yaml is missing)
set -uo pipefail
repo="${1:-.}"
cd "$repo" || { echo "award_tier=off reason=repo-not-found"; exit 0; }

prune=(-path ./node_modules -prune -o -path ./.git -prune -o -path ./.worktree -prune -o -path ./.next -prune -o -path ./dist -prune -o -path ./build -prune -o)
strong=(); weak=()

# Explicit override in the project profile.
profile=""
for f in .dev-sop/config.yaml .agents/dev-sop.yaml; do
  if [[ -f "$f" ]]; then profile="$f"; break; fi
done
if [[ -n "$profile" ]]; then
  ov=$(grep -E '^[[:space:]]*award_tier:[[:space:]]*(on|off)' "$profile" | head -1 | sed -E 's/.*award_tier:[[:space:]]*(on|off).*/\1/')
  if [[ -n "$ov" ]]; then echo "award_tier=$ov reason=profile-override"; echo "evidence: $profile"; exit 0; fi
fi

# Strong: dedicated design / UI rule documents.
while IFS= read -r f; do strong+=("doc:$f"); done < <(
  find . "${prune[@]}" -type f \( -iname 'DESIGN.md' -o -iname 'UI_DESIGN.md' -o -iname 'STYLEGUIDE.md' -o -iname 'STYLE_GUIDE.md' \
    -o -iname '*design-system*.md' -o -iname 'BRAND*.md' \) -print 2>/dev/null | grep -v '/prototypes/' | head -5)
for d in docs/design docs/ui design-system .storybook; do [[ -e "$d" ]] && strong+=("dir:$d"); done

# Strong: agent rule files with a UI section (heading that names UI/design rules).
for f in AGENTS.md CLAUDE.md .cursorrules .github/copilot-instructions.md; do
  [[ -f "$f" ]] || continue
  if grep -Eiq '^#{1,4} .*(UI|design system|设计规范|界面|视觉|frontend style|前端规范)' "$f"; then strong+=("rules-section:$f"); fi
done

# Weak: tokens or a component library without written rules.
for f in components.json tokens.json design-tokens.json tailwind.config.js tailwind.config.ts theme.ts src/theme.ts; do
  [[ -f "$f" ]] && weak+=("config:$f")
done
while IFS= read -r f; do weak+=("css-vars:$f"); done < <(
  find . "${prune[@]}" -type f -name '*.css' -print 2>/dev/null | grep -v '/prototypes/' | xargs grep -l -E '^\s*--[a-z][a-z0-9-]*:' 2>/dev/null | head -3)

if ((${#strong[@]})); then
  echo "award_tier=off reason=project-ui-rules"
elif ((${#weak[@]})); then
  echo "award_tier=on reason=tokens-only constraint=reuse-existing-tokens-and-components"
else
  echo "award_tier=on reason=no-ui-rules"
fi
for e in "${strong[@]+"${strong[@]}"}"; do echo "strong: $e"; done
for e in "${weak[@]+"${weak[@]}"}"; do echo "weak: $e"; done
