#!/usr/bin/env bash
# Checks that the installed CLI ships the agent guide this skill points to.
# Read-only: no network, no writes.
set -u
dir=$(dirname "$0")
grep -q '^name: prismage-cli' "$dir/SKILL.md" || { echo "FAIL frontmatter"; exit 1; }
command -v prismage >/dev/null || { echo "prismage not available"; exit 2; }
topics=$(prismage guide --json 2>/dev/null) || { echo "FAIL installed CLI lacks 'prismage guide'; update it"; exit 1; }
fail=0
for topic in $(node -e 'console.log(JSON.parse(process.argv[1]).topics.join(" "))' "$topics"); do
  [ -n "$(prismage guide "$topic")" ] || { echo "FAIL empty guide topic: $topic"; fail=1; }
done
[ $fail = 0 ] && echo "OK"
exit $fail
