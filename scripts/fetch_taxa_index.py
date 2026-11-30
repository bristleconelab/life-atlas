#!/usr/bin/env python3
"""Fetch names and photos for every taxon Wikidata links to GBIF (data/names/taxa.tsv; pages/build.ts cuts it into the
small files the site loads, public data/taxa/<shard>.json).

Why: tiles used to wait for a live Wikidata query before showing a name or photo, and Wikidata's public services often
hang (2026-11-30: 15 s timeouts and a 502; the first names came after 23 s). A handful of bulk queries once a month
replace it. Rows: taxa with a GBIF id (P846) that have a photo (P18) or an everyday name; an old name's item takes its
accepted taxon's facts (P12765), as the live query does.

Plants also get data/names/plants.tsv, the scientific names of the plant species not in taxa.tsv (a place's endemics
mostly have neither photo nor everyday name): without it each tile asks GBIF for its name, one request per species.

usage: python3 -I scripts/fetch_taxa_index.py --out data/names
"""
import argparse
import os
import re
import sys
import time
import urllib.parse
import urllib.request

UA = 'life-atlas-taxa/1.0 (+https://github.com/bristleconelab/life-atlas)'
QLEVER = 'https://qlever.dev/api/wikidata'
PREFIX = '''PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
'''
COLS = ['key', 'sci', 'image', 'labelEn', 'labelUz', 'titleEn', 'titleUz', 'commonEn']
# ?item's facts; names only where they are not just the scientific name (most labels are). "@en@rdfs:label" is QLever's
# one-language index: a LANG() filter over every label runs into its 30 s limit.
FACTS = {
    'image': '?item wdt:P18 ?v',
    'labelEn': '?item @en@rdfs:label ?v . ?item wdt:P225 ?s FILTER(STR(?v) != STR(?s))',
    'labelUz': '?item @uz@rdfs:label ?v . ?item wdt:P225 ?s FILTER(STR(?v) != STR(?s))',
    'commonEn': '?item wdt:P1843 ?v FILTER(LANG(?v) = "en")',
    'titleEn': '?v schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/>',
    'titleUz': '?v schema:about ?item ; schema:isPartOf <https://uz.wikipedia.org/>',
    'sci': '?item wdt:P225 ?v',
}
# an accepted taxon's facts come first (the live query prefers them), then the item's own
MATCHES = ['?i wdt:P846 ?g ; wdt:P12765 ?item', '?item wdt:P846 ?g']


def query(name, text):
    body = urllib.parse.urlencode({'query': PREFIX + text}).encode()
    for attempt in range(6):
        try:
            req = urllib.request.Request(QLEVER, data=body, headers={'User-Agent': UA, 'Accept': 'text/tab-separated-values'})
            t = time.time()
            with urllib.request.urlopen(req, timeout=600) as r:
                lines = r.read().decode('utf-8').split('\n')
            rows = [x.split('\t') for x in lines[1:] if x]
            bad = next((x for x in rows if len(x) != 2), None)  # QLever reports a timeout in the body, after HTTP 200
            if bad is not None or lines[0] != '?g\t?v':
                raise ValueError(f'broken answer: {str(bad or lines[0])[:200]}')
            print(f'{name}: {len(rows)} rows, {time.time() - t:.0f} s', flush=True)
            return rows
        except Exception as e:  # noqa: BLE001 - busy public service: wait and try again
            print(f'{name}: {e}; retry', flush=True)
            time.sleep(20 * (attempt + 1))
    sys.exit(f'{name}: QLever did not answer')


def value(x):
    m = re.match(r'^"(.*)"(?:@[\w-]+|\^\^.*)?$', x, re.S)
    if m:
        return m[1].replace('\\"', '"').replace('\\\\', '\\')
    return x[1:-1] if x.startswith('<') else x


def clean(col, v):
    if col == 'image':
        v = urllib.parse.unquote(v.rsplit('/Special:FilePath/', 1)[-1]).replace('_', ' ')
        return None if re.search(r'\.(svg|gif|pdf|djvu|stl|webm|ogv)$', v, re.I) else v
    if col.startswith('title'):
        v = urllib.parse.unquote(v.rsplit('/wiki/', 1)[-1]).replace('_', ' ')
    v = re.sub(r'\s+', ' ', v).strip()
    return v or None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='data/names')
    a = ap.parse_args()
    data = {}
    for col, facts in FACTS.items():
        done = set()
        for match in MATCHES:
            got = {}
            for g, v in query(col, f'SELECT ?g ?v WHERE {{ {match} . {facts} }}'):
                g = value(g)
                if not g.isdigit() or int(g) in done:
                    continue
                g = int(g)
                if col == 'sci' and g not in data:
                    continue  # a name alone: GBIF answers that itself
                v = clean(col, value(v))
                # several values: the first in alphabetical order, so a refresh changes only what changed
                if v is not None and (g not in got or v < got[g]):
                    got[g] = v
            for g, v in got.items():
                data.setdefault(g, {})[col] = v
            done |= got.keys()
        print(f'  {col}: {len(done)}; {len(data)} taxa so far', flush=True)
    keep = {g: d for g, d in data.items() if d.get('sci') and (d.get('image') or any(d.get(c) for c in ('labelEn', 'labelUz', 'commonEn')) or
            (d.get('titleEn') and d['titleEn'] != d['sci']))}
    os.makedirs(a.out, exist_ok=True)
    out = os.path.join(a.out, 'taxa.tsv')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\t'.join(COLS) + '\n')
        for g in sorted(keep):
            d = keep[g]
            for c in ('titleEn', 'titleUz'):
                if d.get(c) == d['sci']:
                    d[c] = '='
            if d.get('labelEn') or d.get('titleEn', '=') != '=':
                d.pop('commonEn', None)  # never shown: the label or the article's title comes first (pickName)
            f.write('\t'.join([str(g)] + [d.get(c, '') for c in COLS[1:]]) + '\n')
    print(f'{len(keep)} taxa, {sum(1 for d in keep.values() if d.get("image"))} with a photo, {os.path.getsize(out) / 1e6:.1f} MB')
    names = {}
    for g, v in query('plants', 'SELECT DISTINCT ?g ?v WHERE { ?i wdt:P171+ wd:Q756 . ?i wdt:P846 ?g ; wdt:P105 wd:Q7432 ; wdt:P225 ?v }'):
        g, v = value(g), clean('sci', value(v))
        if g.isdigit() and int(g) not in keep and v and (int(g) not in names or v < names[int(g)]):
            names[int(g)] = v
    out = os.path.join(a.out, 'plants.tsv')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('key\tsci\n')
        f.writelines(f'{g}\t{names[g]}\n' for g in sorted(names))
    print(f'{len(names)} plant names, {os.path.getsize(out) / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
