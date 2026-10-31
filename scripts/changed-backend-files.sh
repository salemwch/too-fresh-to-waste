# Sourced by scripts/mutate-changed.sh.
#
# changed_backend_files REPO BASE: the backend source files of REPO changed
# since its merge base with BASE (committed, staged, unstaged, untracked), one
# per line, relative to apps/food-waste-backend. Specs, migrations, modules,
# DTOs and schemas are left out. Returns 2, having said why, when there is no
# merge base: comparing the working tree alone would leave the branch's
# commits silently unmutated.
changed_backend_files() {
  local merge_base
  merge_base=$(git -C "$1" merge-base "$2" HEAD 2>/dev/null) || {
    echo "mutate-changed: no merge base with $2 (run: git fetch origin master, or set MUTATE_BASE)" >&2
    return 2
  }
  # R: a file renamed and edited on the branch is listed under its new name.
  {
    git -C "$1" diff --name-only --diff-filter=AMR "$merge_base"
    git -C "$1" diff --name-only --diff-filter=AMR
    git -C "$1" ls-files --others --exclude-standard
  } \
    | grep -E '^apps/food-waste-backend/src/.*\.ts$' \
    | grep -vE '(\.spec|\.test|\.d)\.ts$|/__tests__/|/database/migrations/|\.(module|dto|schema)\.ts$' \
    | sort -u | sed 's#^apps/food-waste-backend/##'
  return 0
}

# changed_line_ranges REPO BASE FILE...: Stryker mutate patterns for only the
# lines each FILE (relative to apps/food-waste-backend) changed since its merge
# base with BASE, committed or not: `file:start-end`, one per changed hunk, one
# per line (Stryker unions the ranges of one file). An untracked file is new
# throughout, so it is given whole. A hunk that only deletes lines has nothing
# left to mutate and gives no range; a file with no changed line gives none.
# Returns 2, having said why, when there is no merge base.
changed_line_ranges() {
  local repo="$1" base="$2" merge_base file
  shift 2
  merge_base=$(git -C "$repo" merge-base "$base" HEAD 2>/dev/null) || {
    echo "mutate-changed: no merge base with $base (run: git fetch origin master, or set MUTATE_BASE)" >&2
    return 2
  }
  for file in "$@"; do
    if ! git -C "$repo" ls-files --error-unmatch "apps/food-waste-backend/$file" >/dev/null 2>&1; then
      echo "$file"
      continue
    fi
    git -C "$repo" diff -U0 --no-color --no-ext-diff "$merge_base" -- "apps/food-waste-backend/$file" \
      | awk -v file="$file" '
          /^@@ / {
            split($3, plus, ",")
            start = substr(plus[1], 2) + 0
            count = (plus[2] == "") ? 1 : plus[2] + 0
            if (count > 0) print file ":" start "-" (start + count - 1)
          }'
  done
  return 0
}
