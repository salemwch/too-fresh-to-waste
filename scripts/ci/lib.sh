# Shared helpers for the scripts in scripts/ci. POSIX sh, sourced, not run.
#
# run_step runs one gate inside a GitLab collapsible log section and records
# whether it passed. It never stops the script: a job runs every gate and then
# fails once at the end, so one pipeline shows every broken gate instead of
# only the first. `finish` prints the table and sets the exit status.

ci_failed=''
ci_table=''

run_step() {
  ci_name=$1
  shift
  ci_id=$(printf '%s' "$ci_name" | tr -c 'A-Za-z0-9_.-' '_')
  ci_start=$(date +%s)
  printf '\033[0Ksection_start:%s:%s\r\033[0K== %s\n' "$ci_start" "$ci_id" "$ci_name"
  if "$@"; then
    ci_status=PASS
  else
    ci_status=FAIL
    ci_failed="$ci_failed
  - $ci_name"
  fi
  ci_end=$(date +%s)
  printf '\033[0Ksection_end:%s:%s\r\033[0K' "$ci_end" "$ci_id"
  ci_table="$ci_table
$(printf '%-4s %5ss  %s' "$ci_status" "$((ci_end - ci_start))" "$ci_name")"
}

finish() {
  printf '\nStep results:%s\n' "$ci_table"
  if [ -n "$ci_failed" ]; then
    printf '\nFailed:%s\n' "$ci_failed"
    exit 1
  fi
}
