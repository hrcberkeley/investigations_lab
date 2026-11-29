#!/usr/bin/env bash
# Fetch the GDELT source-country lookup and prune it to what Query Forge needs.
#
# The published file has five rows per domain (the top five countries that
# outlet mentions). Only the highest-count row is an origin estimate; the
# rest are just countries the outlet covers a lot. Keeping all five would
# file the BBC as French. So we keep rank 1 and drop the rest, which also
# cuts the file to roughly a fifth of its size.
#
# GDELT's origin sends no CORS header, so the output of this script must be
# uploaded to YOUR OWN server, at the same path the app expects:
#   queryforge/data/gdelt-news-outlets-by-country.csv
# Once it's same-origin with the app, there is no CORS problem at all —
# this is a same-origin static-file fetch like any other asset on the page.
#
# Usage:  ./build-gdelt.sh          (run from the queryforge directory,
#                                    or copy data/*.csv to your server after)

set -euo pipefail

SRC="https://blog.gdeltproject.org/wp-content/uploads/2021-news-outlets-by-countrycode-2015-2021.csv"
OUT="data/gdelt-news-outlets-by-country.csv"

mkdir -p data

echo "Downloading GDELT source-country lookup…"
curl -fSL "$SRC" -o /tmp/gdelt-raw.csv

RAW_ROWS=$(( $(wc -l < /tmp/gdelt-raw.csv) - 1 ))
echo "  $RAW_ROWS rows"

echo "Keeping the top-ranked country per domain…"
python3 - "$OUT" <<'PY'
import csv, sys

out_path = sys.argv[1]
top = {}

with open('/tmp/gdelt-raw.csv', newline='', encoding='utf-8', errors='replace') as f:
    for row in csv.DictReader(f):
        d = (row.get('domain') or '').strip()
        c = (row.get('countrycode') or '').strip().upper()
        if not d or not c:
            continue
        try:
            n = int(row.get('cnt') or 0)
        except ValueError:
            n = 0
        # Highest count wins. Do not trust the file's ordering.
        if d not in top or n > top[d][1]:
            top[d] = (c, n)

with open(out_path, 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(['domain', 'countrycode', 'cnt'])
    for d in sorted(top):
        c, n = top[d]
        w.writerow([d, c, n])

print(f"  {len(top)} unique domains written to {out_path}")

from collections import Counter
counts = Counter(c for c, _ in top.values())
print("  top countries:", ', '.join(f"{c}={n}" for c, n in counts.most_common(8)))

# Sidecar of per-country totals. The country picker needs to know which
# countries this file covers and how well, and parsing 3.9 MB of CSV just
# to populate a dropdown is a bad trade on a phone. Keys stay in GDELT's
# own FIPS codes — the app owns the translation to alpha-2, so the
# mapping lives in exactly one place.
import json, os
counts_path = os.path.join(os.path.dirname(out_path), 'gdelt-country-counts.json')
with open(counts_path, 'w', encoding='utf-8') as f:
    json.dump(dict(sorted(counts.items())), f, indent=0, sort_keys=True)
print(f"  {len(counts)} country totals written to {counts_path}")
PY

rm -f /tmp/gdelt-raw.csv
echo ""
echo "Done. Now upload BOTH files to your own server:"
echo "  https://osinv.org/queryforge/$OUT"
echo "  https://osinv.org/queryforge/data/gdelt-country-counts.json"
echo "Query Forge fetches them same-origin from there — no CORS issue once they're on your domain."
echo "The counts file is what fills the country picker; without it the app still"
echo "works, but has to parse the whole CSV to do it."
