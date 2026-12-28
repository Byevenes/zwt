#!/bin/sh
set -eu
# zwt-guard: pre-commit

if [ "${ZWT_GUARD_BYPASS:-0}" != "1" ]; then
  expected="$(git config --get zwt.guard.expectedEmail 2>/dev/null || true)"
  if [ -n "$expected" ]; then
    ident="$(git var GIT_AUTHOR_IDENT)"
    actual="${ident#*<}"
    actual="${actual%%>*}"
    if [ "$actual" != "$expected" ]; then
      printf '%s\n' "zwt guard (pre-commit): author email ${actual} does not match expected ${expected}" >&2
      printf '%s\n' "fix: git config user.email ${expected}, commit with that email, or re-run zwt guard install after changing zwt.toml" >&2
      printf '%s\n' "bypass: ZWT_GUARD_BYPASS=1 git commit ..." >&2
      exit 1
    fi
  fi
fi

chained="$(dirname "$0")/pre-commit.zwt-chained"
if [ -x "$chained" ]; then
  exec "$chained" "$@"
fi
exit 0
