"""Where a country is on an animal's list on the strength of few records, who sent them.

A species is listed in a country with as few as 10 sightings (pages/build.ts recordedIn). Most such pairs are real; some
are one dataset's errors: all 16 "whale shark in Antarctica" records were satellite-tag positions at 62-64 S from one
tracking study (2026-11-27). For every listed pair with fewer than MAX_N sightings this asks GBIF how many datasets sent
them and what share are machine observations (tags, sensors), and writes

  data/pages/country_sources.json   { "<GBIF key>": { "<ISO2>": [sightings, datasets (3 = 3 or more), machine share,
                                                                  first dataset key] } }

pages/build.ts leaves a country off a species' list when one dataset sent every record there and they are all machine
observations. Single-dataset human sightings stay: one survey can be the only record of an island endemic.

Incremental: a pair already in the file is asked again only when its sighting count changed by more than 20 %.

usage: python3 -I scripts/check_country_sources.py --data data/pages/species.json --out data/pages/country_sources.json --cache DIR
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_pages_data import SEEN, Fetcher  # noqa: E402

# the listing rule of pages/build.ts (recordedIn): keep the two in step
SEEN_MIN, SEEN_SHARE, SEEN_MANY = 10, 0.001, 50
MAX_N = 200


def listed(row, n):
    return n >= SEEN_MIN and (n >= SEEN_MANY or n >= SEEN_SHARE * (row.get('seen') or 0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--cache', required=True)
    a = ap.parse_args()
    rows = json.load(open(a.data, encoding='utf-8'))['rows']
    old = json.load(open(a.out, encoding='utf-8')) if os.path.exists(a.out) else {}
    f = Fetcher(a.cache)
    pairs = [(r, iso, n) for r in rows for iso, n in r['countries'] if listed(r, n) and n < MAX_N]
    out, asked, kept = {}, 0, 0

    def save():
        tmp = a.out + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as fh:
            json.dump(out, fh, separators=(',', ':'), sort_keys=True)
        os.replace(tmp, a.out)

    for i, (r, iso, n) in enumerate(pairs):
        key = str(r['key'])
        prev = old.get(key, {}).get(iso)
        if prev and abs(prev[0] - n) <= 0.2 * max(prev[0], 1):
            out.setdefault(key, {})[iso] = prev
            kept += 1
            continue
        res = f.gbif('occurrence/search', {**SEEN, 'taxonKey': r['key'], 'country': iso, 'limit': 0,
                                           'facet': ['datasetKey', 'basisOfRecord'], 'facetLimit': 3}) or {}
        fac = {x['field']: x['counts'] for x in res.get('facets', [])}
        ds = fac.get('DATASET_KEY', [])
        total = res.get('count') or 0
        machine = next((x['count'] for x in fac.get('BASIS_OF_RECORD', []) if x['name'] == 'MACHINE_OBSERVATION'), 0)
        out.setdefault(key, {})[iso] = [total, len(ds), round(machine / total, 3) if total else 0, ds[0]['name'] if ds else '']
        asked += 1
        if (i + 1) % 1000 == 0:
            print(f'{i + 1}/{len(pairs)} pairs ({asked} asked, {kept} kept)', flush=True)
            save()
    save()
    one = sum(1 for v in out.values() for x in v.values() if x[1] == 1)
    drop = sum(1 for v in out.values() for x in v.values() if x[1] == 1 and x[2] >= 0.99)
    print(f'done: {len(pairs)} pairs, {asked} asked; one dataset: {one}; one dataset and all machine (dropped): {drop}', flush=True)


if __name__ == '__main__':
    sys.exit(main())
