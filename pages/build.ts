// Static pages for search engines and links: one per well-known animal (/animals/<slug>/) and plant
// (/plants/<slug>/, from data/pages/plants.json when present), one per country
// (/places/<slug>/), two index pages and the sitemap. The globe lives at / and keeps places and species in the URL
// hash, which search engines do not index; these pages give each species and country a real URL with real content,
// and link into the globe. Input: data/pages/{species,places}.json from scripts/fetch_pages_data.py. Run by the
// Vite plugin in vite.config.ts after the app build; pure helpers are tested in test/pages.test.ts.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALL_GROUPS, GROUPS, groupKeys, groupOfKeys, PLANT_GROUPS, WILD_BASIS, type GroupId, type Kingdom } from '../src/taxa.ts';
import { commonsThumbs, latinLike, taxonRow, TAXON_SHARDS, taxonShard, type TaxonRow } from '../src/wiki.ts';
export { latinLike };
import { createHash } from 'node:crypto';

const WILD_QS = WILD_BASIS.map((b) => `basisOfRecord=${b}`).join('&');
/** Changes whenever pages.css does: the stylesheet URL busts browser and CDN caches. */
const CSS_VERSION = createHash('sha256').update(readFileSync(new URL('./pages.css', import.meta.url))).digest('hex').slice(0, 10);

export const SITE = 'https://life.bristleconelab.org';

// ---------- input ----------
export interface SpeciesRow {
  key: number; wikidata: string; links: number; sci: string; labelEn: string | null; labelUz: string | null;
  vernacular: string | null; article: string | null; image: string | null;
  phylumKey: number | null; classKey: number | null; orderKey?: number | null; class: string | null; order: string | null; family: string | null;
  /** records in the wild (no fossils, no zoo animals); `seen`: of those, sightings (human or machine observations) */
  records: number; seen?: number; years: [number, number] | null; countries: [string, number][]; redlist: string | null;
  wiki: { title: string; extract: string; url: string } | null;
  photo: { thumb: string | null; page: string | null; artist: string; licence: string } | null;
}
export interface PlaceRow {
  iso: string; gbifTitle: string | null; labelEn: string | null; labelUz: string | null; wikidata: string | null;
  lat: number | null; lon: number | null; records: number; years: [number, number] | null;
  classes: Record<string, number>; orders?: Record<string, number>; phyla: Record<string, number>;
}

// ---------- pure helpers ----------
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Text and attribute values for HTML. */
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
/** JSON for a <script type="application/ld+json"> block: no "</script>" can close it early. */
export const jsonLd = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c');
const fmt = (n: number) => n.toLocaleString('en-US');
const REGION = new Intl.DisplayNames(['en'], { type: 'region' });
/** Everyday English name of an ISO 3166 code ("China", not "People's Republic of China"). */
export const regionName = (iso: string, fallback = iso) => { try { const n = REGION.of(iso); return n && n !== iso ? n : fallback; } catch { return fallback; } };

/** URL slug: ASCII, lowercase, words joined by hyphens ("Grey wolf" -> "grey-wolf", "Côte d'Ivoire" -> "cote-d-ivoire"). */
export function slugify(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’ʻ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Everyday English name, first letter capital: Wikidata's label, unless it only repeats the scientific name or carries
 *  a bracketed note (Branta bernicla's label was "ensis (bird)"); then the Wikipedia title without its "(goose)"
 *  part; then GBIF's vernacular name, which is often a list ("Common wasp, Common yellow jacket"): the entry the
 *  Wikipedia summary uses, else the first; else the scientific name. */
/** Names that follow GBIF's taxon, where Wikidata's label names only part of it. GBIF's Felis silvestris includes the
 *  African wildcat (F. s. lybica): its 60 Kenyan records are real wildcats, not "European wildcats". */
export const NAME_FIX: Record<string, string> = { 'Felis silvestris': 'Wildcat', 'Cucurbita maxima': 'Winter squash' }; // Wikidata: "Pumkin"
/** Old page addresses of renamed species, redirected (Cloudflare Pages _redirects) so links and search results hold. */
export const RENAMED: Record<string, string> = { '/animals/european-wildcat/': '/animals/wildcat/', '/plants/pumkin/': '/plants/winter-squash/' };
/** Country records shown false on inspection, left off the country lists. Whale shark in Antarctica: all 16 records are
 *  satellite-tag positions at 62-64° S in the Weddell Sea from one dataset (Ningaloo Outlook Whale Shark tracking,
 *  12495db0-7564-4a7c-bce2-2501efe4fc21), checked 2026-11-27; whale sharks live in warm seas. */
export const NOT_IN: Record<string, string[]> = { 'Rhincodon typus': ['AQ'] };

export function speciesName(r: Pick<SpeciesRow, 'labelEn' | 'sci' | 'wiki' | 'vernacular'>): string {
  if (NAME_FIX[r.sci]) return NAME_FIX[r.sci];
  const sci = r.sci.toLowerCase();
  const genus = sci.split(' ')[0];
  // not the scientific name, nor a spelling of it (Wikidata "Herpestes edwardsii" for GBIF "Herpestes edwardsi")
  // (a one-word name may be the genus itself: the caracal is Caracal caracal)
  const binomialLike = (x: string) => { const w = x.toLowerCase().split(' '); return w.length >= 2 && w[0] === genus; };
  const ok = (x: string | null | undefined): x is string => !!x && x.toLowerCase() !== sci && !binomialLike(x) && !/^\d/.test(x);
  const clean = (x: string) => x.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').trim();
  const fromList = (v: string | null) => {
    const parts = (v ?? '').split(/\s*,\s*/).map(clean).filter(ok);
    const text = (r.wiki?.extract ?? '').toLowerCase();
    return parts.find((p) => text.includes(p.toLowerCase())) ?? parts[0];
  };
  const label = r.labelEn && !/[([]/.test(r.labelEn) ? r.labelEn : null;
  const title = r.wiki?.title ? clean(r.wiki.title) : null;
  const pick = [label, title, fromList(r.vernacular)].find(ok) ?? r.sci;
  return pick.charAt(0).toUpperCase() + pick.slice(1);
}

/** Unique slugs: the name's slug, or name + scientific name where two species share a name. */
export function assignSlugs<T>(rows: T[], name: (r: T) => string, fallback: (r: T) => string): Map<T, string> {
  const count = new Map<string, number>();
  for (const r of rows) count.set(slugify(name(r)), (count.get(slugify(name(r))) ?? 0) + 1);
  const out = new Map<T, string>();
  const used = new Set<string>();
  for (const r of rows) {
    let s = slugify(name(r));
    if (!s || count.get(s)! > 1 || used.has(s)) s = [s, slugify(fallback(r))].filter(Boolean).join('-');
    let t = s, i = 2;
    while (used.has(t)) t = `${s}-${i++}`;
    used.add(t);
    out.set(r, t);
  }
  return out;
}

/** Sightings of a species in a country that count it as an animal of that country. `countries` holds only sightings
 *  in the wild (human and machine observations: no fossils, zoo animals or museum specimens, which are often filed
 *  where the museum is). A country needs SEEN_MIN of them (10: six snow leopard "sightings" in the United States were
 *  zoo exhibits), and either SEEN_SHARE of the species' sightings or
 *  SEEN_MANY: a handful of strays in a country full of observers does not make a resident. */
export const SEEN_MIN = 10, SEEN_SHARE = 0.001, SEEN_MANY = 50;
/** Species whose sightings are nearly all farm or household animals: on their own pages, not on country lists
 *  (a water buffalo or a llama is not an animal "of" the country it is kept in). */
export const DOMESTIC = new Set(['Bubalus bubalis', 'Cavia porcellus', 'Bombyx mori', 'Lama glama', 'Vicugna pacos', 'Camelus dromedarius', 'Gallus gallus', 'Equus africanus']);
/** Who sent a species' few records in a country (scripts/check_country_sources.py): GBIF key -> ISO2 -> [sightings,
 *  datasets (3 = 3 or more), machine-observation share, first dataset], and the tracking studies among those datasets
 *  (dataset key -> title). Empty when the file is missing. */
export type Sources = Record<string, Record<string, [number, number, number, string]>>;
export interface SourcesFile { pairs: Sources; tracking: Record<string, string> }
let SOURCES: Sources = {}, TRACKING: Record<string, string> = {};
export function setSources(f: SourcesFile | Sources) {
  const file = 'pairs' in f ? f as SourcesFile : { pairs: f as Sources, tracking: {} };
  SOURCES = file.pairs; TRACKING = file.tracking ?? {};
}
/** One tracking study sent every record and all are tag positions: the fixes of a few tagged animals, or a position
 *  error (the whale shark "in Antarctica"), not a resident. Camera traps, eDNA and one survey's sightings stay: WCS
 *  Cambodia camera traps are the leopard's Cambodian records, one survey may be an island endemic's only record. */
export function singleTagSource(key: number | undefined, iso: string): boolean {
  const s = key != null ? SOURCES[String(key)]?.[iso] : undefined;
  return !!s && s[1] === 1 && s[2] >= 0.99 && s[3] in TRACKING;
}
/** Uzbek names: Wikidata's unless it is the Latin name, else data/names/uz.json (checked by hand; Wikidata had a real
 *  one for 7 % of the plants). */
export function withUzNames<T extends { sci: string; labelUz: string | null }>(rows: T[], names: Record<string, string>): T[] {
  return rows.map((r) => {
    const real = r.labelUz && !latinLike(r.labelUz, r.sci) ? r.labelUz : null;
    const uz = real ?? names[r.sci] ?? null;
    return uz === r.labelUz ? r : { ...r, labelUz: uz };
  });
}
export function recordedIn(r: Pick<SpeciesRow, 'countries' | 'seen' | 'sci'> & { key?: number }, iso: string): number {
  if (DOMESTIC.has(r.sci) || NOT_IN[r.sci]?.includes(iso) || singleTagSource(r.key, iso)) return 0;
  const n = r.countries.find(([c]) => c === iso)?.[1] ?? 0;
  return n >= SEEN_MIN && (n >= SEEN_MANY || n >= SEEN_SHARE * (r.seen ?? 0)) ? n : 0;
}

/** Animal records per kind from a country's class and phylum counts. */
export function recordsByGroup(p: Pick<PlaceRow, 'classes' | 'orders' | 'phyla' | 'records'>): { id: GroupId; records: number }[] {
  const all: Record<string, number> = { ...p.classes, ...(p.orders ?? {}), ...p.phyla }; // keys are unique across ranks
  const kinds = GROUPS.filter((g) => g.gbif).map((g) => ({ id: g.id, records: groupKeys(g).reduce((a, k) => a + (all[String(k)] ?? 0), 0) }));
  // everything else: sponges, tunicates, rotifers and records known only above class
  kinds.push({ id: 'other', records: Math.max(0, p.records - kinds.reduce((a, g) => a + g.records, 0)) });
  return kinds
    .filter((g) => g.records > 0).sort((a, b) => b.records - a.records);
}

export const IUCN: Record<string, string> = {
  EX: 'Extinct', EW: 'Extinct in the wild', CR: 'Critically endangered', EN: 'Endangered', VU: 'Vulnerable',
  NT: 'Near threatened', LC: 'Least concern', DD: 'Data deficient',
};
const THREAT = new Set(['CR', 'EN', 'VU']);
const LABEL = Object.fromEntries(ALL_GROUPS.map((g) => [g.id, g.label])) as Record<GroupId, string>;

// ---------- the model the templates use ----------
export interface Species extends SpeciesRow { name: string; slug: string; group: GroupId; kind: Kingdom; path: string }
export interface Place extends PlaceRow { name: string; slug: string; species: { sp: Species; n: number }[]; plants: { sp: Species; n: number }[] }

/** The pages of one kingdom: names, groups, one page per everyday name, slugs under /animals/ or /plants/. */
function kindPages(rows: SpeciesRow[], kind: Kingdom): Species[] {
  const all = rows.map((r) => ({ ...r, name: speciesName(r), group: groupOfKeys(r.classKey, r.phylumKey, r.orderKey, kind), slug: '', kind, path: '' }));
  const best = new Map<string, (typeof all)[number]>();
  for (const r of all) { const k = r.name.toLowerCase(); if (!best.has(k) || best.get(k)!.records < r.records) best.set(k, r); }
  const named = all.filter((r) => best.get(r.name.toLowerCase()) === r);
  const ss = assignSlugs(named, (r) => r.name, (r) => r.sci);
  return named.map((r) => ({ ...r, slug: ss.get(r)!, path: `/${kind}/${ss.get(r)!}/` }));
}

export function model(speciesRows: SpeciesRow[], placeRows: PlaceRow[], plantRows: SpeciesRow[] = []) {
  const all = speciesRows.map((r) => ({ ...r, name: speciesName(r), group: groupOfKeys(r.classKey, r.phylumKey, r.orderKey), slug: '', kind: 'animals' as Kingdom, path: '' }));
  // two backbone keys under one everyday name (Torgos tracheliotos / tracheliotus): one page, the better recorded
  const best = new Map<string, (typeof all)[number]>();
  for (const r of all) { const k = r.name.toLowerCase(); if (!best.has(k) || best.get(k)!.records < r.records) best.set(k, r); }
  const named = all.filter((r) => best.get(r.name.toLowerCase()) === r);
  const ss = assignSlugs(named, (r) => r.name, (r) => r.sci);
  const species: Species[] = named.map((r) => ({ ...r, slug: ss.get(r)!, path: `/animals/${ss.get(r)!}/` }));
  const plants = kindPages(plantRows, 'plants');
  const pnamed = placeRows.map((p) => ({ ...p, name: regionName(p.iso, p.labelEn ?? p.gbifTitle ?? p.iso), slug: '', species: [] as { sp: Species; n: number }[], plants: [] as { sp: Species; n: number }[] }));
  const ps = assignSlugs(pnamed, (p) => p.name, (p) => p.iso);
  const places: Place[] = pnamed.map((p) => ({ ...p, slug: ps.get(p)! }));
  const byIso = new Map(places.map((p) => [p.iso, p]));
  for (const sp of species) for (const [iso] of sp.countries) {
    const n = recordedIn(sp, iso);
    if (n) byIso.get(iso)?.species.push({ sp, n });
  }
  for (const sp of plants) for (const [iso] of sp.countries) {
    const n = recordedIn(sp, iso);
    if (n) byIso.get(iso)?.plants.push({ sp, n });
  }
  // best known first (Wikipedia editions), not most recorded: one camera-trap study made the suni Kenya's "top" mammal
  for (const p of places) { p.species.sort((a, b) => b.sp.links - a.sp.links || b.n - a.n); p.plants.sort((a, b) => b.sp.links - a.sp.links || b.n - a.n); }
  return { species, plants, places, byIso };
}
type Model = ReturnType<typeof model>;

// ---------- templates ----------
/** A photo URL at about `width` px and a fallback (Commons serves no thumbnail wider than the file: the fallback is the
 *  640 px or full file the Commons API named; iNaturalist photos have one size). */
const photoOf = (sp: Species, width: number): [string, string] | null => {
  const remote: [string, string] | null = sp.image ? [commonsThumbs(sp.image, width)[0], sp.photo?.thumb ?? commonsThumbs(sp.image, width)[1]]
    : sp.photo?.thumb ? [sp.photo.thumb, sp.photo.thumb] : null;
  // cards: the site's own 320 px copy when there is one (fast), the original source as the fallback
  return remote && width <= 330 && OWN_PHOTOS.has(sp.key) ? [`/data/photos/${sp.key}.webp`, remote[0]] : remote;
};
let OWN_PHOTOS = new Set<number>();
const img = (p: [string, string], attrs: string) =>
  `<img src="${esc(p[0])}"${p[1] !== p[0] ? ` onerror="if(this.src!=='${esc(p[1])}')this.src='${esc(p[1])}'"` : ''} ${attrs}>`;

const ICON = {
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
  paw: '<circle cx="7" cy="9" r="1.8"/><circle cx="11" cy="6" r="1.8"/><circle cx="15" cy="6.5" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M8 17c0-3 2-5.5 4.5-5.5S17 14 17 17c0 2-2 2.5-4.5 1.6C10 19.5 8 19 8 17z"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  leaf: '<path d="M12 21v-9"/><path d="M12 14c-4 0-7-2.5-7.5-7 4.5 0 7.5 2.5 7.5 7z"/><path d="M12 12c.5-4.5 3.5-7 8-7 0 4.5-3.5 7-8 7z"/>',
};
const navLink = (href: string, label: string, icon: string, here: boolean) =>
  `<a href="${href}"${here ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${esc(label)}</a>`;

function layout(o: { title: string; description: string; path: string; image?: string | null; ld: unknown[]; crumbs: [string, string][]; body: string }) {
  const url = SITE + o.path;
  const crumbLd = { '@type': 'BreadcrumbList', itemListElement: o.crumbs.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE + path })) };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
<link rel="canonical" href="${esc(url)}">
<meta name="theme-color" content="#14261c">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Life Atlas">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(o.image ?? SITE + '/og-image.jpg')}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/static/pages.css?v=${CSS_VERSION}">
<script type="application/ld+json">${jsonLd({ '@context': 'https://schema.org', '@graph': [...o.ld, crumbLd] })}</script>
</head>
<body>
<div class="shell">
<aside class="rail">
<a class="brand" href="/"><img src="/brand/life-atlas-logo-dark.svg" alt="Life Atlas" width="104" height="35"></a>
<nav class="rail-nav" aria-label="Life Atlas">
${navLink('/', 'Open the globe', ICON.globe, false)}
${navLink('/animals/', 'Animals', ICON.paw, o.crumbs[1]?.[1] === '/animals/')}
${navLink('/plants/', 'Plants', ICON.leaf, o.crumbs[1]?.[1] === '/plants/')}
${navLink('/places/', 'Countries', ICON.flag, o.crumbs[1]?.[1] === '/places/')}
</nav>
<a class="powered" href="https://github.com/bristleconelab"><img src="/brand/bristleconelab-mark-light-128.png" alt="" width="24" height="24"><span>by <b>bristlecone lab</b></span></a>
</aside>
<div class="sheet">
<main>
<nav class="crumbs" aria-label="Breadcrumb">${o.crumbs.map(([name, path], i) => (i === o.crumbs.length - 1 ? `<span aria-current="page">${esc(name)}</span>` : `<a href="${esc(path)}">${esc(name)}</a>`)).join(' <span aria-hidden="true">›</span> ')}</nav>
${o.body}
</main>
<footer><p>Life Atlas is an open atlas of animal and plant life built on <a href="https://www.gbif.org">GBIF</a> and <a href="https://www.wikidata.org">Wikidata</a>. Records show where people found an animal or a plant, not a census. Code: <a href="https://github.com/bristleconelab/life-atlas">github.com/bristleconelab/life-atlas</a> (MIT). Part of <a href="https://github.com/bristleconelab">bristlecone lab</a>.</p></footer>
</div>
</div>
</body>
</html>
`;
}

function card(sp: Species, note?: string) {
  const ph = photoOf(sp, 330);
  return `<li><a class="card" href="${sp.path}"><span class="ph g-${sp.group}">${ph ? img(ph, 'alt="" loading="lazy" width="330" height="220"') : ''}</span><span class="nm">${esc(sp.name)}</span><span class="sci">${esc(sp.sci)}</span>${note ? `<span class="nt">${esc(note)}</span>` : ''}</a></li>`;
}

/** Records on a world map: NASA Blue Marble with GBIF's density squares on top, both as 2 x 2 zoom-1 tiles (GBIF
 *  answers 204, an empty image, where there are no records: hidden instead of a broken-image icon); the CSS
 *  crops the map at about 79° S (87 % of the Mercator square): emperor penguin colonies reach 78° S, below that
 *  Antarctica's interior would fill a fifth of the map. */
function rangeMap(taxonKey: number, alt: string) {
  const tiles = (src: (x: number, y: number) => string, cls: string) =>
    `<span class="${cls}">${[[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => `<img src="${esc(src(x, y))}" alt="" loading="lazy" width="256" height="256" onerror="this.style.visibility='hidden'">`).join('')}</span>`;
  const gibs = (x: number, y: number) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/1/${y}/${x}.jpeg`;
  const gbif = (x: number, y: number) => `https://api.gbif.org/v2/map/occurrence/density/1/${x}/${y}@1x.png?srs=EPSG:3857&bin=square&squareSize=32&style=classic-noborder.poly&${WILD_QS}&taxonKey=${taxonKey}`;
  return `<figure class="map" role="img" aria-label="${esc(alt)}">${tiles(gibs, 'base')}${tiles(gbif, 'dots')}</figure>`;
}

export function speciesPage(sp: Species, m: Model): string {
  const red = sp.redlist && IUCN[sp.redlist];
  const nCountries = sp.countries.length;
  const top = sp.countries.slice(0, 12).map(([iso, n]) => ({ p: m.byIso.get(iso), iso, n }));
  const topNames = top.slice(0, 3).map((t) => t.p?.name ?? regionName(t.iso));
  const pool = sp.kind === 'plants' ? m.plants : m.species;
  const plant = sp.kind === 'plants', Kind = plant ? 'Plants' : 'Animals';
  const related = pool.filter((o) => o !== sp && o.family && o.family === sp.family).slice(0, 8);
  const more = related.length < 8 ? pool.filter((o) => o !== sp && !related.includes(o) && o.order && o.order === sp.order).slice(0, 8 - related.length) : [];
  const kin = [...related, ...more];
  const lineage = [LABEL[sp.group], sp.family && `family ${sp.family}`, sp.order && `order ${sp.order}`].filter(Boolean).join(' · ');
  const description = `Where the ${sp.name.toLowerCase() === sp.sci.toLowerCase() ? sp.sci : `${sp.name} (${sp.sci})`} has been recorded: ${fmt(sp.records)} records from ${nCountries} ${nCountries === 1 ? 'country' : 'countries'}${topNames.length ? `, most from ${topNames.join(', ')}` : ''}.${red ? ` IUCN Red List: ${red}.` : ''} Map, photo and facts.`;
  const ph = photoOf(sp, 640);
  const hero = ph?.[0] ?? null;
  const ld = [
    {
      '@type': 'WebPage', '@id': `${SITE}${sp.path}`, url: `${SITE}${sp.path}`, name: `${sp.name} (${sp.sci})`,
      description, isPartOf: { '@type': 'WebSite', name: 'Life Atlas', url: `${SITE}/` },
      about: {
        '@type': 'Taxon', name: sp.sci, alternateName: [sp.name, sp.labelUz].filter((x) => x && x !== sp.sci), taxonRank: 'species',
        parentTaxon: sp.family ? { '@type': 'Taxon', name: sp.family, taxonRank: 'family' } : undefined,
        sameAs: [`https://www.gbif.org/species/${sp.key}`, `https://www.wikidata.org/wiki/${sp.wikidata}`, sp.wiki?.url].filter(Boolean),
      },
      primaryImageOfPage: hero && sp.photo ? { '@type': 'ImageObject', contentUrl: hero, creditText: sp.photo.artist, license: sp.photo.page ?? undefined, acquireLicensePage: sp.photo.page ?? undefined } : undefined,
    },
  ];
  const body = `<article class="species">
<header class="hero">
${ph ? `<figure class="photo g-${sp.group}">${img(ph, `alt="${esc(`${sp.name}, ${sp.sci}`)}" width="640" height="427"`)}<figcaption>Photo: ${sp.photo?.page ? `<a href="${esc(sp.photo.page)}">${esc(sp.photo.artist)}, ${esc(sp.photo.licence)}${sp.image ? '' : ', iNaturalist'}</a>` : 'Wikimedia Commons'}</figcaption></figure>` : ''}
<div class="head">
<h1>${esc(sp.name)}</h1>
${sp.name !== sp.sci ? `<p class="latin">${esc(sp.sci)}</p>` : ''}
<p class="lineage">${esc(lineage)}</p>
${red ? `<p><span class="iucn iucn-${esc(sp.redlist)}">${esc(red)}</span> on the IUCN Red List</p>` : ''}
${sp.labelUz ? `<p class="uz" lang="uz">Oʻzbekcha: ${esc(sp.labelUz)}</p>` : ''}
<p><a class="btn" href="/#${plant ? 'k=plants&' : ''}sp=${sp.key}">See where it lives on the globe</a></p>
</div>
</header>
${sp.wiki?.extract ? `<section><h2>About</h2><p class="extract">${esc(sp.wiki.extract)}</p><p class="fine">From <a href="${esc(sp.wiki.url)}">Wikipedia</a>, CC BY-SA 4.0.</p></section>` : ''}
<section>
<h2>Where it has been recorded</h2>
${rangeMap(sp.key, `World map of ${sp.name} records`)}
<dl class="facts"><div><dt>Records</dt><dd>${fmt(sp.records)}</dd></div><div><dt>Countries</dt><dd>${fmt(nCountries)}</dd></div>${sp.years ? `<div><dt>Recorded</dt><dd>${sp.years[0]}–${sp.years[1]}</dd></div>` : ''}</dl>
${top.length ? `<h3>Most records come from</h3><ol class="countries">${top.map((t) => `<li>${t.p ? `<a href="/places/${t.p.slug}/">${esc(t.p.name)}</a>` : esc(regionName(t.iso))} <span>${fmt(t.n)}</span></li>`).join('')}</ol>` : ''}
<p class="fine">${plant
  ? `Records are places where people found and reported the plant, from <a href="https://www.gbif.org/species/${sp.key}">GBIF</a>; fossils and plants in botanic garden collections are left out; herbarium specimens count, crops and garden plants are recorded where people grow them, and well-studied countries have far more.`
  : `Records are places where people found and reported the animal, from <a href="https://www.gbif.org/species/${sp.key}">GBIF</a>; fossils and zoo animals are left out; museum specimens and tracking studies count, and well-studied countries have far more.`} Squares on the map: brighter means more records.</p>
</section>
${kin.length ? `<section><h2>Related ${plant ? 'plants' : 'animals'}</h2><ul class="cards">${kin.map((o) => card(o)).join('')}</ul></section>` : ''}
</article>`;
  return layout({
    title: `${sp.name}${sp.name !== sp.sci ? ` (${sp.sci})` : ''}: where it lives, map and facts | Life Atlas`, description,
    path: sp.path, image: hero, ld, body,
    crumbs: [['Life Atlas', '/'], [Kind, `/${sp.kind}/`], [LABEL[sp.group], `/${sp.kind}/#${sp.group}`], [sp.name, sp.path]],
  });
}

export function placePage(p: Place): string {
  const groups = recordsByGroup(p);
  const max = Math.max(1, ...groups.map((g) => g.records));
  const byGroup = new Map<GroupId, { sp: Species; n: number }[]>();
  for (const x of p.species) byGroup.set(x.sp.group, [...(byGroup.get(x.sp.group) ?? []), x]);
  const threatened = p.species.filter((x) => x.sp.redlist && THREAT.has(x.sp.redlist));
  const famous = p.species.slice(0, 4).map((x) => x.sp.name.toLowerCase());
  const description = `Animals recorded in ${p.name}: ${fmt(p.records)} GBIF records${p.species.length ? `, including ${p.species.length} well-known species such as the ${famous.join(', ')}` : ''}. Photos, maps and where nobody has looked yet.`;
  const at = p.lat != null && p.lon != null ? `/#at=${p.lat.toFixed(2)},${p.lon.toFixed(2)}` : '/';
  const ld = [{
    '@type': 'WebPage', '@id': `${SITE}/places/${p.slug}/`, url: `${SITE}/places/${p.slug}/`, name: `Animals of ${p.name}`, description,
    isPartOf: { '@type': 'WebSite', name: 'Life Atlas', url: `${SITE}/` },
    about: { '@type': 'Country', name: p.name, identifier: p.iso, sameAs: p.wikidata ? `https://www.wikidata.org/wiki/${p.wikidata}` : undefined },
  }];
  const sections = GROUPS.filter((g) => byGroup.get(g.id)?.length).map((g) => {
    const list = byGroup.get(g.id)!;
    const shown = list.slice(0, 12);
    const rest = list.slice(12);
    return `<section id="${g.id}"><h2>${esc(g.label)} <span class="n">${list.length}</span></h2><ul class="cards">${shown.map((x) => card(x.sp, `${fmt(x.n)} records here`)).join('')}</ul>${rest.length ? `<p class="also">Also: ${rest.map((x) => `<a href="/animals/${x.sp.slug}/">${esc(x.sp.name)}</a>`).join(', ')}.</p>` : ''}</section>`;
  }).join('\n');
  const body = `<article class="place">
<header class="phead">
<h1>Animals of ${esc(p.name)}</h1>
${p.labelUz ? `<p class="uz" lang="uz">Oʻzbekcha: ${esc(p.labelUz)} hayvonlari</p>` : ''}
<p class="lede">${fmt(p.records)} records of animals in ${esc(p.name)} on GBIF${p.years ? `, from ${p.years[0]} to ${p.years[1]}` : ''}. ${p.species.length ? `Below are the ${p.species.length} best-known animals recorded here.` : ''}</p>
<p><a class="btn" href="${esc(at)}">Explore ${esc(p.name)} on the globe</a></p>
</header>
${groups.length ? `<section><h2>Records by kind of animal</h2><ul class="bars">${groups.map((g) => `<li><span class="lb">${esc(LABEL[g.id])}</span><span class="br"><span class="g-${g.id}" style="width:${Math.max(0.5, (100 * g.records) / max).toFixed(1)}%"></span></span><span class="v">${fmt(g.records)}</span></li>`).join('')}</ul><p class="fine">Record counts show where people looked and what they looked for, not only what is common: birds are recorded far more than insects.</p></section>` : ''}
${threatened.length ? `<section><h2>Threatened animals recorded here</h2><p>${threatened.map((x) => `<a href="/animals/${x.sp.slug}/">${esc(x.sp.name)}</a> <span class="iucn iucn-${esc(x.sp.redlist)}">${esc(IUCN[x.sp.redlist!])}</span>`).join(' · ')}</p></section>` : ''}
${sections}
${p.plants.length ? `<section id="plants"><h2>Plants recorded here <span class="n">${p.plants.length}</span></h2><ul class="cards">${p.plants.slice(0, 12).map((x) => card(x.sp, `${fmt(x.n)} records here`)).join('')}</ul>${p.plants.length > 12 ? `<p class="also">Also: ${p.plants.slice(12).map((x) => `<a href="${x.sp.path}">${esc(x.sp.name)}</a>`).join(', ')}.</p>` : ''}<p class="fine">Best-known plants first. Crops and garden plants are recorded where people grow them.</p></section>` : ''}
<p class="fine">A species is listed when ${esc(p.name)} has at least 10 sightings of it in the wild (and at least 0.1 % of all its sightings, or 50), so strays, escapes and zoo animals do not count; farm animals are left out. For every animal ever recorded in a spot, open the globe and click it.</p>
</article>`;
  return layout({
    title: `Animals of ${p.name}: species, photos and maps | Life Atlas`, description, path: `/places/${p.slug}/`, ld, body,
    crumbs: [['Life Atlas', '/'], ['Countries', '/places/'], [p.name, `/places/${p.slug}/`]],
  });
}

const THREATENED_CODES = new Set(['CR', 'EN', 'VU']);
/** A filter box over an index page's list (and, for animals, "threatened only"): a few lines of inline script; the
 *  page stays a plain list without it. */
function FILTER(placeholder: string, threat: boolean): string {
  return `<form class="filter" role="search" onsubmit="return false"><input id="f" type="search" placeholder="${esc(placeholder)}" aria-label="Filter the list" autocomplete="off">${threat ? '<label><input id="fr" type="checkbox"> Threatened only</label>' : ''}<span id="fn" aria-live="polite"></span></form>
<script>(()=>{const f=document.getElementById('f'),r=document.getElementById('fr'),n=document.getElementById('fn'),li=[...document.querySelectorAll('.names li')];
const run=()=>{const q=f.value.trim().toLowerCase(),t=r&&r.checked;let k=0;for(const x of li){const ok=(!q||x.textContent.toLowerCase().includes(q)||(x.dataset.s||'').includes(q))&&(!t||x.dataset.r);x.hidden=!ok;if(ok)k++;}
for(const s of document.querySelectorAll('section[id]'))s.hidden=!s.querySelector('li:not([hidden])');n.textContent=q||t?k+' shown':'';};f.addEventListener('input',run);if(r)r.addEventListener('change',run);})();</script>`;
}

export function animalsIndex(m: Model): string {
  const sections = GROUPS.map((g) => {
    const list = m.species.filter((s) => s.group === g.id).sort((a, b) => a.name.localeCompare(b.name));
    return list.length ? `<section id="${g.id}"><h2>${esc(g.label)} <span class="n">${list.length}</span></h2><ul class="names">${list.map((s) => `<li data-s="${esc(s.sci.toLowerCase())}"${s.redlist && THREATENED_CODES.has(s.redlist) ? ' data-r="1"' : ''}><a href="/animals/${s.slug}/">${esc(s.name)}</a></li>`).join('')}</ul></section>` : '';
  }).join('\n');
  const body = `<h1>Animals</h1><p class="lede">${fmt(m.species.length)} of the world's best-known animal species, each with where it has been recorded, a photo and facts. For any other animal, search on <a href="/">the globe</a>.</p>
${FILTER('Filter: lion, owl, Panthera…', true)}
<p class="jump">${GROUPS.filter((g) => m.species.some((s) => s.group === g.id)).map((g) => `<a href="#${g.id}">${esc(g.label)}</a>`).join(' · ')}</p>
${sections}`;
  return layout({
    title: 'Animals: where the best-known species live | Life Atlas',
    description: `Where ${fmt(m.species.length)} well-known animals live, from lions to puffins: maps of their records, photos, Red List status and the countries they are recorded in.`,
    path: '/animals/', ld: [{ '@type': 'CollectionPage', url: `${SITE}/animals/`, name: 'Animals' }], body,
    crumbs: [['Life Atlas', '/'], ['Animals', '/animals/']],
  });
}

export function plantsIndex(m: Model): string {
  const sections = PLANT_GROUPS.map((g) => {
    const list = m.plants.filter((s) => s.group === g.id).sort((a, b) => a.name.localeCompare(b.name));
    return list.length ? `<section id="${g.id}"><h2>${esc(g.label)} <span class="n">${list.length}</span></h2><ul class="names">${list.map((s) => `<li data-s="${esc(s.sci.toLowerCase())}"${s.redlist && THREATENED_CODES.has(s.redlist) ? ' data-r="1"' : ''}><a href="${s.path}">${esc(s.name)}</a></li>`).join('')}</ul></section>` : '';
  }).join('\n');
  const body = `<h1>Plants</h1><p class="lede">${fmt(m.plants.length)} of the world's best-known plant species, each with where it has been recorded, a photo and facts. For any other plant, search on <a href="/#k=plants">the globe</a>.</p>
${FILTER('Filter: oak, baobab, Quercus…', true)}
<p class="jump">${PLANT_GROUPS.filter((g) => m.plants.some((s) => s.group === g.id)).map((g) => `<a href="#${g.id}">${esc(g.label)}</a>`).join(' · ')}</p>
${sections}`;
  return layout({
    title: 'Plants: where the best-known species grow | Life Atlas',
    description: `Where ${fmt(m.plants.length)} well-known plants grow, from oaks to orchids: maps of their records, photos, Red List status and the countries they are recorded in.`,
    path: '/plants/', ld: [{ '@type': 'CollectionPage', url: `${SITE}/plants/`, name: 'Plants' }], body,
    crumbs: [['Life Atlas', '/'], ['Plants', '/plants/']],
  });
}

export function placesIndex(m: Model): string {
  const list = [...m.places].sort((a, b) => a.name.localeCompare(b.name));
  const body = `<h1>Animals by country</h1><p class="lede">Which animals have been recorded in each of ${list.length} countries and territories, from GBIF.</p>
${FILTER('Filter: Kenya, Brazil…', false)}
<ul class="names">${list.map((p) => `<li><a href="/places/${p.slug}/">${esc(p.name)}</a> <span>${fmt(p.records)}</span></li>`).join('')}</ul>`;
  return layout({
    title: 'Animals by country: which animals live where | Life Atlas',
    description: `Animals recorded in each of ${list.length} countries and territories: well-known species with photos, threatened animals, and records by kind of animal.`,
    path: '/places/', ld: [{ '@type': 'CollectionPage', url: `${SITE}/places/`, name: 'Animals by country' }], body,
    crumbs: [['Life Atlas', '/'], ['Countries', '/places/']],
  });
}

/** Names and the site's own photo for the well-known animals, so the globe's tiles need no Wikidata lookup and no
 *  Wikimedia download for them: { key: [name, Uzbek name or "", scientific name, photo credit or "", licence, page,
 *  IUCN Red List code or "", records worldwide] }. The record count uses the globe's own filter (wild records with a
 *  clean position), so "mostly found here" needs no GBIF request for these species.
 *  `hasPhoto(key)`: public/data/photos/<key>.webp exists (scripts/fetch_photos.py). */
export function knownIndex(m: Model, hasPhoto: (key: number) => boolean): string {
  const out: Record<number, [string, string, string, string, string, string, string, number]> = {};
  for (const s of [...m.species, ...m.plants]) {
    const p = hasPhoto(s.key) && s.photo ? s.photo : null;
    out[s.key] = [s.name, s.labelUz ?? '', s.sci, p ? `${p.artist}${s.image ? '' : ', iNaturalist'}` : '', p?.licence ?? '', p?.page ?? '', s.redlist ?? '', s.records];
  }
  return JSON.stringify(out);
}

export function sitemap(m: Model, lastmod: string): string {
  const urls = ['/', '/animals/', '/places/', ...(m.plants.length ? ['/plants/'] : []), ...m.species.map((s) => s.path), ...m.plants.map((s) => s.path), ...m.places.map((p) => `/places/${p.slug}/`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(SITE + u)}</loc><lastmod>${esc(lastmod)}</lastmod></url>`).join('\n')}
</urlset>
`;
}

/** data/names/taxa.tsv (scripts/fetch_taxa_index.py) cut into TAXON_SHARDS files: the globe loads only those its tiles need. */
export function taxaShards(tsv: string): Record<string, TaxonRow>[] {
  const out: Record<string, TaxonRow>[] = Array.from({ length: TAXON_SHARDS }, () => ({}));
  for (const line of tsv.split('\n').slice(1)) {
    if (!line) continue;
    const cols = line.split('\t'), row = taxonRow(cols);
    if (row.length > 1) out[taxonShard(Number(cols[0]))][cols[0]] = row;
  }
  return out;
}

/** data/names/plants.tsv: the plants that have only a scientific name. */
export function plantNameShards(tsv: string): Record<string, string>[] {
  const out: Record<string, string>[] = Array.from({ length: TAXON_SHARDS }, () => ({}));
  for (const line of tsv.split('\n').slice(1)) {
    const [key, sci] = line.split('\t');
    if (sci) out[taxonShard(Number(key))][key] = sci;
  }
  return out;
}

// ---------- writing ----------
const FONTS = [
  ['node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', 'bricolage.woff2'],
  ['node_modules/@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2', 'serif-italic.woff2'],
  ['node_modules/@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2', 'serif.woff2'],
];

/** Write every page into `out` (the build's dist/). Returns how many pages were written, 0 if there is no data. */
export function writePages(root: string, out: string): number {
  const sp = join(root, 'data/pages/species.json'), pl = join(root, 'data/pages/places.json');
  if (!existsSync(sp) || !existsSync(pl)) return 0;
  const S = JSON.parse(readFileSync(sp, 'utf8')) as { fetched: string; rows: SpeciesRow[] };
  const P = JSON.parse(readFileSync(pl, 'utf8')) as { fetched: string; rows: PlaceRow[] };
  const src = join(root, 'data/pages/country_sources.json');
  setSources(existsSync(src) ? JSON.parse(readFileSync(src, 'utf8')) as SourcesFile : {});
  const pf = join(root, 'data/pages/plants.json');
  const PL = existsSync(pf) ? JSON.parse(readFileSync(pf, 'utf8')) as { rows: SpeciesRow[] } : { rows: [] };
  const nf = join(root, 'data/names/uz.json');
  const uz = existsSync(nf) ? JSON.parse(readFileSync(nf, 'utf8')) as Record<string, string> : {};
  const m = model(withUzNames(S.rows, uz), P.rows, withUzNames(PL.rows, uz));
  OWN_PHOTOS = new Set([...m.species, ...m.plants].filter((x) => existsSync(join(root, 'public/data/photos', `${x.key}.webp`))).map((x) => x.key));
  const put = (path: string, text: string) => { const f = join(out, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
  for (const s of [...m.species, ...m.plants]) put(`${s.path.slice(1)}index.html`, speciesPage(s, m));
  for (const p of m.places) put(`places/${p.slug}/index.html`, placePage(p));
  put('animals/index.html', animalsIndex(m));
  if (m.plants.length) put('plants/index.html', plantsIndex(m));
  put('places/index.html', placesIndex(m));
  put('sitemap.xml', sitemap(m, S.fetched));
  put('data/known.json', knownIndex(m, (key) => existsSync(join(root, 'public/data/photos', `${key}.webp`))));
  const tf = join(root, 'data/names/taxa.tsv');
  if (existsSync(tf)) taxaShards(readFileSync(tf, 'utf8')).forEach((rows, i) => put(`data/taxa/${i}.json`, JSON.stringify(rows)));
  const nt = join(root, 'data/names/plants.tsv');
  if (existsSync(nt)) plantNameShards(readFileSync(nt, 'utf8')).forEach((rows, i) => put(`data/taxa/p${i}.json`, JSON.stringify(rows)));
  put('_redirects', Object.entries(RENAMED).map(([from, to]) => `${from} ${to} 301`).join('\n') + '\n');
  put('data/places.json', JSON.stringify(Object.fromEntries(m.places.map((p) => [p.iso, p.slug]))));
  mkdirSync(join(out, 'static'), { recursive: true });
  copyFileSync(join(root, 'pages/pages.css'), join(out, 'static/pages.css'));
  for (const [from, to] of FONTS) copyFileSync(join(root, from), join(out, 'static', to));
  return m.species.length + m.plants.length + m.places.length + 2 + (m.plants.length ? 1 : 0);
}
