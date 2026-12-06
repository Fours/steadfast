#!/usr/bin/env bash
# Installs the package and Troupe into an empty folder and runs the README's four quick starts as
# written, on each Node line the package supports, in Docker, so nothing from this repo leaks in.
# Passes when the quick start prints the scripted run's report, the long runs quick start's run
# compacts twice, crashes and finishes, the evals quick start's reports say its case matched and
# held on every seed, then left its recording where the change is, and the cluster quick start's
# 30 runs all complete across a graceful leave. As Troupe's smoke-published.sh.
#
# Usage: scripts/smoke.sh [version]          (default: package.json's version, from npm)
#        scripts/smoke.sh path/to/package.tgz (an `npm pack` tarball, before publishing)
set -euo pipefail

cd "$(dirname "$0")/.."
version="${1:-$(node -p "require('./package.json').version")}"
mount=()
spec="@kylewillett/steadfast@$version"
if [[ "$version" == *.tgz ]]; then
  mount=(-v "$(cd "$(dirname "$version")" && pwd)/$(basename "$version"):/pkg.tgz:ro")
  spec=/pkg.tgz
fi
# The Troupe a user would get with the package: the newest the peer range allows.
troupe="@kylewillett/troupe@$(node -p "require('./package.json').peerDependencies['@kylewillett/troupe']")"
# Keep in step with ci.yml's matrix. The latest of each line, as CI uses.
node_versions=(22 24 26)
expected='completed Payments is timing out. Roll back its last deploy.'
long_expected='completed: 100 pages read, 2 compactions'
# Lines the evals quick start's two reports must hold. Whole lines, so a partial match fails.
evals_expected='| 4211 | matched | pass | 0 | 100 seeds, 0 failures |
- **4211** left its recording at step 2: read_log returned a different result. It needs recording again, with a live run.
1 to record again, 0 failures'
cluster_expected='30 of 30 completed'

# The README's first ts block under a heading, as written. It's TypeScript, which Node runs by
# stripping its types, as it does from 22.18.
first_ts_block() {
  local block
  block="$(awk -v h="## $1" '$0==h{s=1} s&&/^```ts/{c=1;next} c&&/^```/{exit} c' README.md)"
  if [[ -z "$block" ]]; then
    echo "No ts block found under \"## $1\" in README.md" >&2
    exit 1
  fi
  printf '%s\n' "$block"
}
quickstart="$(first_ts_block 'Quick start')"
long="$(first_ts_block 'Long runs')"
evals="$(first_ts_block 'Evals on replay')"
cluster="$(first_ts_block 'Runs across nodes')"

for node in "${node_versions[@]}"; do
  echo "== Node $node, $spec, $troupe"
  docker run --rm -i ${mount[@]+"${mount[@]}"} -e SPEC="$spec" -e TROUPE="$troupe" \
    -e QUICKSTART="$quickstart" -e EXPECTED="$expected" \
    -e LONG="$long" -e LONG_EXPECTED="$long_expected" \
    -e EVALS="$evals" -e EVALS_EXPECTED="$evals_expected" \
    -e CLUSTER="$cluster" -e CLUSTER_EXPECTED="$cluster_expected" \
    "node:$node-slim" bash -s <<'SCRIPT'
set -euo pipefail
mkdir /app && cd /app
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund "$SPEC" "$TROUPE"
printf '%s\n' "$QUICKSTART" > main.ts
node --version
out="$(node main.ts)"
echo "main.ts printed: $out"
[[ "$out" == "$EXPECTED" ]]
printf '%s\n' "$LONG" > long.ts
out="$(node long.ts)"
echo "long.ts printed: $out"
[[ "$out" == "$LONG_EXPECTED" ]]
printf '%s\n' "$EVALS" > evals.ts
out="$(node evals.ts)"
printf 'evals.ts printed:\n%s\n' "$out"
while IFS= read -r line; do
  grep -qxF -- "$line" <<<"$out" || { echo "evals.ts didn't print: $line" >&2; exit 1; }
done <<<"$EVALS_EXPECTED"
printf '%s\n' "$CLUSTER" > cluster.ts
out="$(node cluster.ts)"
echo "cluster.ts printed: $out"
[[ "$out" == "$CLUSTER_EXPECTED" ]]
SCRIPT
done
echo "All four quick starts work on Node ${node_versions[*]}."
