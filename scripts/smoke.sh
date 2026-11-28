#!/usr/bin/env bash
# Installs the package and Troupe into an empty folder and runs the README's quick start as
# written, on each Node line the package supports, in Docker, so nothing from this repo leaks in.
# Passes when the quick start prints the scripted run's report. As Troupe's smoke-published.sh.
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

# The README's first ts block under "## Quick start", as written. It's TypeScript, which Node runs
# by stripping its types, as it does from 22.18.
quickstart="$(awk '/^## Quick start/{s=1} s&&/^```ts/{c=1;next} c&&/^```/{exit} c' README.md)"
if [[ -z "$quickstart" ]]; then
  echo "No quick start found in README.md" >&2
  exit 1
fi

for node in "${node_versions[@]}"; do
  echo "== Node $node, $spec, $troupe"
  docker run --rm -i ${mount[@]+"${mount[@]}"} -e SPEC="$spec" -e TROUPE="$troupe" \
    -e QUICKSTART="$quickstart" -e EXPECTED="$expected" \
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
SCRIPT
done
echo "The quick start works on Node ${node_versions[*]}."
