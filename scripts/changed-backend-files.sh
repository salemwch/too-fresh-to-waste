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
