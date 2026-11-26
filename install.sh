#!/usr/bin/env bash
# Copy the skills in this repo into the shared agent skills directory.
# The repo is the source of truth; installed copies are overwritten.
#
#   ./install.sh            install every skill, ask before overwriting a copy that differs
#   ./install.sh -y         overwrite without asking
#   ./install.sh <name>...  install only these skills (installed names, e.g. dev-sop)
set -euo pipefail

REPO="$(cd "$(dirname "$0")" && pwd)"
TARGET="${FENRIR_SKILLS_DIR:-$HOME/.agents/skills}"
CLAUDE_SKILLS="$HOME/.claude/skills"

# repo dir -> installed name
SKILLS=(
  "skills/dev-sop-herdr:dev-sop"
  "skills/fenrir:fenrir"
)

yes=0
only=()
for arg in "$@"; do
  case "$arg" in
    -y|--yes) yes=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) only+=("$arg") ;;
  esac
done

wanted() {
  [ ${#only[@]} -eq 0 ] && return 0
  local n; for n in "${only[@]}"; do [ "$n" = "$1" ] && return 0; done
  return 1
}

mkdir -p "$TARGET"
for entry in "${SKILLS[@]}"; do
  src="$REPO/${entry%%:*}"; name="${entry##*:}"; dst="$TARGET/$name"
  wanted "$name" || continue

  if [ -L "$dst" ]; then
    echo "! $dst is a symlink -> $(readlink "$dst"); replacing it with a copy"
    rm "$dst"
  elif [ -d "$dst" ] && ! diff -rq "$src" "$dst" >/dev/null 2>&1; then
    echo "== $name: installed copy differs from the repo"
    diff -ru "$dst" "$src" | head -60 || true
    if [ $yes -eq 0 ]; then
      read -r -p "Overwrite $dst with the repo version? [y/N] " ans
      [ "$ans" = y ] || [ "$ans" = Y ] || { echo "skipped $name"; continue; }
    fi
  fi

  rm -rf "$dst"
  cp -R "$src" "$dst"
  find "$dst" -name '*.sh' -exec chmod +x {} +
  echo "installed $name -> $dst"

  # Claude Code reads ~/.claude/skills; point it at the shared copy.
  if [ -d "$CLAUDE_SKILLS" ] && [ ! -e "$CLAUDE_SKILLS/$name" ]; then
    ln -s "$dst" "$CLAUDE_SKILLS/$name"
    echo "linked $CLAUDE_SKILLS/$name -> $dst"
  fi
done
