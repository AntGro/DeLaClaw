#!/usr/bin/env bash
# Regenerate every canonical screenshot replica under screenshots/.
#
# The version painted into the replicas' footer is pinned in
# scripts/data/replica-version.txt so routine version bumps do
# not churn twenty files; this script refreshes the pin to the
# current VERSION first, so a deliberate regeneration — a content
# change, or a release — paints the current version. For an
# ordinary version bump, do not run this: the freshness tests
# compare against the pinned renders and stay green.
set -euo pipefail
cd "$(dirname "$0")/.."

grep '^latest=' VERSION | cut -d= -f2 > scripts/data/replica-version.txt

for g in lists todos habits today calendar memory settings revision revision-text; do
  node "scripts/generate-$g-svg.js"
done
node scripts/generate-revision-text-svg.js --dataset showcase --out screenshots/revision-text-plain.svg
for g in lists todos habits today calendar memory settings revision revision-text; do
  node "scripts/generate-$g-svg.js" --width 402 --height 820 --out "screenshots/$g-iphone.svg"
done
node scripts/generate-revision-text-svg.js --dataset showcase --width 402 --height 820 --out screenshots/revision-text-plain-iphone.svg
for g in lists todos habits today calendar memory; do
  node "scripts/generate-$g-svg.js" --scroll
done
node scripts/generate-today-svg.js --scroll --width 402 --height 820 --out screenshots/today-scroll-iphone.svg
node scripts/generate-tour-svg.js
node scripts/generate-tour-svg.js --script scripts/data/tour-svg-phone.json --out screenshots/tour-iphone.svg
node scripts/generate-revision-text-svg.js --animate --out screenshots/revision-text-anim.svg
node scripts/generate-revision-text-svg.js --animate --width 402 --height 820 --out screenshots/revision-text-anim-iphone.svg
