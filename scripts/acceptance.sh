#!/usr/bin/env bash
# Package acceptance test (npm run test:acceptance):
#   1. build and pack the package (npm pack runs the build through prepack);
#   2. audit the tarball's contents;
#   3. run scripts/acceptance-workspace.sh against the tarball in a separate temporary
#      workspace OUTSIDE this checkout (that script never refers to the checkout);
#   4. with ACCEPTANCE_DOCKER=1, also run step 3 inside Linux containers (Node 20 and
#      22) that contain only the tarball and the script, with no checkout at all.
#
# Needs network access to the npm registry for zod (and vitest), unless cached.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd -P)"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/os-pack.XXXXXX")"
OUT="$(cd "$OUT" && pwd -P)"
trap 'rm -rf "$OUT"' EXIT

echo "Packing…"
(cd "$REPO" && npm pack --silent --pack-destination "$OUT" > "$OUT/pack.log")
TGZ="$(ls "$OUT"/orchestration-studio-*.tgz)"
echo "Packed $(basename "$TGZ")"

echo "Auditing…"
(cd "$REPO" && npx tsx scripts/audit-package.ts "$TGZ")

# The workspace test runs from a copy of the script, in a directory outside the checkout.
cp "$REPO/scripts/acceptance-workspace.sh" "$OUT/"
(cd "$OUT" && bash ./acceptance-workspace.sh "$TGZ" "$REPO")

if [ "${ACCEPTANCE_DOCKER:-0}" = "1" ]; then
  for image in ${ACCEPTANCE_IMAGES:-node:20-bookworm node:22-bookworm}; do
    echo
    echo "=== Linux container: $image (tarball and script only) ==="
    docker run --rm -v "$OUT:/pkg:ro" -w /root "$image" \
      bash -c "cp /pkg/acceptance-workspace.sh /pkg/$(basename "$TGZ") /root/ && bash /root/acceptance-workspace.sh /root/$(basename "$TGZ")"
  done
fi
