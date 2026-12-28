#!/bin/sh
set -eu
# zwt-guard: pre-push

remote_name="${1:-}"
remote_url="${2:-}"

stdin_buf=""
if [ ! -t 0 ]; then
  stdin_buf="$(cat)"
fi

if [ "${ZWT_GUARD_BYPASS:-0}" != "1" ]; then
  expected_email="$(git config --get zwt.guard.expectedEmail 2>/dev/null || true)"
  if [ -n "$expected_email" ]; then
    ident="$(git var GIT_AUTHOR_IDENT)"
    actual_email="${ident#*<}"
    actual_email="${actual_email%%>*}"
    if [ "$actual_email" != "$expected_email" ]; then
      printf '%s\n' "zwt guard (pre-push): author email ${actual_email} does not match expected ${expected_email}" >&2
      printf '%s\n' "fix: git config user.email ${expected_email}, or re-run zwt guard install after changing zwt.toml" >&2
      printf '%s\n' "bypass: ZWT_GUARD_BYPASS=1 git push ..." >&2
      exit 1
    fi
  fi

  expected_remote="$(git config --get zwt.guard.expectedRemote 2>/dev/null || true)"
  if [ -n "$expected_remote" ] && [ -n "$remote_url" ]; then
    case "$remote_url" in
      *"$expected_remote"*) ;;
      *)
        printf '%s\n' "zwt guard (pre-push): remote '${remote_name}' (${remote_url}) does not match expected '${expected_remote}'" >&2
        printf '%s\n' "fix: check git remote -v or update expect_remote in zwt.toml and re-run zwt guard install" >&2
        printf '%s\n' "bypass: ZWT_GUARD_BYPASS=1 git push ..." >&2
        exit 1
        ;;
    esac
  fi

  base_branch="$(git config --get zwt.guard.baseBranch 2>/dev/null || true)"
  if [ -n "$base_branch" ] && [ -n "$stdin_buf" ]; then
    protected_ref="refs/heads/${base_branch}"
    blocked="$(printf '%s\n' "$stdin_buf" | while IFS=' ' read -r _local_ref _local_sha remote_ref _remote_sha; do
      if [ "$remote_ref" = "$protected_ref" ]; then
        printf '%s\n' "$remote_ref"
        break
      fi
    done)"
    if [ -n "$blocked" ]; then
      printf '%s\n' "zwt guard (pre-push): refusing direct push to protected base branch '${base_branch}' (${remote_name})" >&2
      printf '%s\n' "fix: push a feature branch and open a pull request" >&2
      printf '%s\n' "bypass: ZWT_GUARD_BYPASS=1 git push ..." >&2
      exit 1
    fi
  fi
fi

chained="$(dirname "$0")/pre-push.zwt-chained"
if [ -x "$chained" ]; then
  if [ -n "$stdin_buf" ]; then
    printf '%s\n' "$stdin_buf" | "$chained" "$@"
    exit $?
  fi
  exec "$chained" "$@"
fi
exit 0
