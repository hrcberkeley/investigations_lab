#!/usr/bin/env bash
# Regenerate the canonical country table inside index.html.
#
# Every database Query Forge talks to names countries differently: Wikidata
# uses QIDs, Media Cloud ISO 3166-1 alpha-3, GDELT FIPS 10-4, the university
# registry alpha-2. Hand-maintaining four parallel lists is what kept the
# country dropdown stuck at ~40 entries. So we keep ONE table, keyed on
# alpha-2, carrying every other code as a column, and let each adapter
# translate on the way out.
#
# The table is generated from Wikidata itself — P297 (alpha-2), P298
# (alpha-3), P901 (FIPS 10-4) — so it is sourced, not remembered. It is
# spliced straight into the HTML because Query Forge is a single file that
# has to work off a thumb drive; a separate countries.json would mean the
# picker couldn't render without a network round-trip.
#
# Usage:  ./build-countries.sh          (run from the queryforge directory)

set -euo pipefail

HTML="index.html"
ENDPOINT="https://query.wikidata.org/sparql"
UA="QueryForge-build/1.0 (https://osinv.org/queryforge)"

[ -f "$HTML" ] || { echo "Run this from the directory holding $HTML" >&2; exit 1; }

echo "Querying Wikidata for ISO 3166 / FIPS code mappings…"
curl -fsS -m 120 -X POST "$ENDPOINT" \
  -H 'Accept: application/sparql-results+json' \
  -H "User-Agent: $UA" \
  --data-urlencode 'query=
    SELECT ?c ?cLabel ?iso2 ?iso3 ?fips WHERE {
      ?c wdt:P297 ?iso2 .
      OPTIONAL { ?c wdt:P298 ?iso3 }
      OPTIONAL { ?c wdt:P901 ?fips }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
    }' -o /tmp/qf-countries-raw.json

python3 - "$HTML" <<'PY'
import json, re, sys

html_path = sys.argv[1]

# ── Overrides ──
# Wikidata hangs the ISO code on the sovereign state, which is not always the
# entity outlets are actually filed under. The Netherlands is the standing
# example: P297 "NL" sits on Q29999 (Kingdom of the Netherlands), but Dutch
# newspapers carry P17 = Q55. Querying the kingdom returns almost nothing.
# Every other country in the previously hand-checked list agreed with the ISO
# holder, so this list should stay short. Add to it only with evidence.
WD_OVERRIDE = {'NL': 'Q55'}

# P901 is missing or stale for a few countries that GDELT does emit.
FIPS_OVERRIDE = {'NL': 'NL', 'RS': 'RB'}

# Shorter names where Wikidata's label is the formal one.
RENAME = {'CN': 'China', 'BS': 'Bahamas', 'GM': 'Gambia',
          'NL': 'Netherlands', 'CD': 'DR Congo', 'CG': 'Republic of the Congo'}

# What people type that isn't in the name or any code column.
ALIAS = {
    'US': 'usa america united states of america', 'GB': 'uk britain england scotland wales',
    'AE': 'uae dubai abu dhabi', 'NL': 'holland dutch', 'KR': 'korea',
    'KP': 'korea dprk', 'CZ': 'czechia', 'TR': 'turkiye', 'MM': 'burma',
    'CI': "cote d'ivoire", 'CV': 'cabo verde', 'SZ': 'swaziland',
    'MK': 'macedonia', 'TL': 'east timor', 'CD': 'congo kinshasa zaire',
    'CG': 'congo brazzaville', 'VA': 'holy see', 'RU': 'russian federation',
    'LA': 'lao', 'SY': 'syrian arab republic', 'IR': 'persia',
}

rows = {}
for b in json.load(open('/tmp/qf-countries-raw.json'))['results']['bindings']:
    iso2 = b['iso2']['value'].strip().upper()
    if len(iso2) != 2:
        continue
    name = b['cLabel']['value']
    if re.fullmatch(r'Q\d+', name):       # unlabelled item — skip, it'd be unpickable
        continue
    e = rows.setdefault(iso2, {'iso2': iso2, 'name': name, 'iso3': '', 'fips': '', 'wd': ''})
    e['wd'] = b['c']['value'].rsplit('/', 1)[-1]
    if 'iso3' in b: e['iso3'] = b['iso3']['value'].strip().upper()
    if 'fips' in b: e['fips'] = b['fips']['value'].strip().upper()

for iso2, qid in WD_OVERRIDE.items():
    if iso2 in rows: rows[iso2]['wd'] = qid
for iso2, fips in FIPS_OVERRIDE.items():
    if iso2 in rows: rows[iso2]['fips'] = fips
for iso2, name in RENAME.items():
    if iso2 in rows: rows[iso2]['name'] = name
for iso2, alias in ALIAS.items():
    if iso2 in rows: rows[iso2]['alias'] = alias

if len(rows) < 200:
    sys.exit(f'Only {len(rows)} countries came back — refusing to write a truncated table.')

dupes = [f for f in ('iso3', 'fips')
         for v in [[r[f] for r in rows.values() if r[f]]]
         if len(v) != len(set(v))]
if dupes:
    sys.exit(f'Duplicate codes in column(s) {dupes} — the join key would be ambiguous.')

# Compact array-of-arrays: 259 objects of five keys is a lot of repeated
# key text to ship in a single-file app. The reader expands it at startup.
order = sorted(rows.values(), key=lambda r: r['name'])
lines = ['const COUNTRY_ROWS = [']
for r in order:
    cells = [r['iso2'], r['name'], r['iso3'], r['fips'], r['wd'], r.get('alias', '')]
    while cells and cells[-1] == '':
        cells.pop()
    lines.append('  ' + json.dumps(cells, ensure_ascii=False) + ',')
lines.append('];')
block = '\n'.join(lines)

html = open(html_path, encoding='utf-8').read()
start = '/* ── COUNTRIES:GENERATED ── */'
end   = '/* ── /COUNTRIES:GENERATED ── */'
if start not in html or end not in html:
    sys.exit(f'Markers {start} … {end} not found in {html_path}.')

head, rest = html.split(start, 1)
_, tail = rest.split(end, 1)
open(html_path, 'w', encoding='utf-8').write(
    head + start + '\n' + block + '\n' + end + tail)

print(f'  {len(rows)} countries written into {html_path}')
missing = [r['iso2'] for r in order if not r['fips']]
print(f'  no FIPS code (invisible to GDELT): {len(missing)} — {" ".join(missing)}')
PY

rm -f /tmp/qf-countries-raw.json
echo "Done."
