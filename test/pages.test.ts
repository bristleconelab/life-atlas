import { describe, expect, it } from 'vitest';
import {
  assignSlugs, withUzNames, latinLike, esc, jsonLd, model, placePage, recordedIn, recordsByGroup, setSources, sitemap, slugify, speciesName, speciesPage,
  type PlaceRow, type SpeciesRow,
} from '../pages/build';

const sp = (o: Partial<SpeciesRow>): SpeciesRow => ({
  key: 1, wikidata: 'Q1', links: 10, sci: 'Panthera leo', labelEn: 'lion', labelUz: 'Arslon', vernacular: 'lion',
  article: 'https://en.wikipedia.org/wiki/Lion', image: 'PZ lion pride.jpg', phylumKey: 44, classKey: 359,
  class: 'Mammalia', order: 'Carnivora', family: 'Felidae', records: 17606, years: [1893, 2026],
  countries: [['ZA', 5188], ['KE', 3490], ['DE', 147]], redlist: 'VU',
  wiki: { title: 'Lion', extract: 'The lion is a large cat.', url: 'https://en.wikipedia.org/wiki/Lion' },
  photo: { thumb: 'https://upload.wikimedia.org/x/640px-PZ.jpg', page: 'https://commons.wikimedia.org/wiki/File:PZ.jpg', artist: 'A. Person', licence: 'CC BY-SA 4.0' },
  ...o,
});
const place = (o: Partial<PlaceRow>): PlaceRow => ({
  iso: 'KE', gbifTitle: 'Kenya', labelEn: 'Kenya', labelUz: 'Keniya', wikidata: 'Q114', lat: 0.5, lon: 37.9,
  records: 1_000_000, years: [1850, 2026], classes: { 212: 800000, 359: 50000 }, phyla: { 44: 860000, 52: 2000 }, ...o,
});

describe('static pages: helpers', () => {
  it('makes ASCII slugs', () => {
    expect(slugify('Grey wolf')).toBe('grey-wolf');
    expect(slugify("Côte d'Ivoire")).toBe('cote-divoire');
    expect(slugify('Oʻzbekiston')).toBe('ozbekiston');
  });
  it('picks an everyday name and never repeats the scientific one', () => {
    expect(speciesName(sp({}))).toBe('Lion');
    expect(speciesName(sp({ sci: 'Sus scrofa', labelEn: 'Sus scrofa', wiki: { title: 'Wild boar', extract: '', url: '' } }))).toBe('Wild boar');
    expect(speciesName(sp({ sci: 'Panthera onca', labelEn: 'Panthera onca', wiki: { title: 'Jaguar (animal)', extract: '', url: '' } }))).toBe('Jaguar');
    expect(speciesName(sp({ sci: 'Xus yus', labelEn: null, wiki: null, vernacular: null }))).toBe('Xus yus');
    expect(speciesName(sp({ sci: 'Branta bernicla', labelEn: 'ensis (bird)', wiki: { title: 'Brant (goose)', extract: '', url: '' } }))).toBe('Brant');
    expect(speciesName(sp({ sci: 'Arctocephalus forsteri', labelEn: 'Arctocephalus forsteri', vernacular: 'South american fur seal, New Zealand fur seal',
      wiki: { title: 'Arctocephalus forsteri', extract: 'The New Zealand fur seal is a species of fur seal.', url: '' } }))).toBe('New Zealand fur seal');
    expect(speciesName(sp({ sci: 'Squatina squatina', labelEn: 'Squatina squatina', vernacular: 'Angelshark, Monkfish [shark]', wiki: null }))).toBe('Angelshark');
    expect(speciesName(sp({ sci: 'Caracal caracal', labelEn: 'Caracal', wiki: null }))).toBe('Caracal');
    expect(speciesName(sp({ sci: 'Herpestes edwardsi', labelEn: 'Herpestes edwardsii', wiki: { title: 'Indian grey mongoose', extract: '', url: '' } }))).toBe('Indian grey mongoose');
  });
  it('makes one page for two keys under one name, the better recorded', () => {
    const m = model([sp({ key: 1, sci: 'Torgos tracheliotos', labelEn: 'Lappet-faced vulture', records: 50 }), sp({ key: 2, sci: 'Torgos tracheliotus', labelEn: 'Lappet-faced vulture', records: 900 })], []);
    expect(m.species.map((s) => [s.key, s.slug])).toEqual([[2, 'lappet-faced-vulture']]);
  });
  it('keeps slugs unique: a shared name gets the scientific name too', () => {
    const rows = [{ n: 'Common eider', s: 'Somateria mollissima' }, { n: 'Puffin', s: 'Fratercula arctica' }, { n: 'Puffin', s: 'Fratercula corniculata' }];
    const m = assignSlugs(rows, (r) => r.n, (r) => r.s);
    expect(rows.map((r) => m.get(r))).toEqual(['common-eider', 'puffin-fratercula-arctica', 'puffin-fratercula-corniculata']);
  });
  it('counts a country by sightings in the wild: a few, and either a share of the species or many', () => {
    // countries hold wild sightings only (no zoo animals, fossils or museum specimens): see fetch_pages_data.py
    const lion = sp({ seen: 16834, countries: [['KE', 3490], ['IN', 60], ['DE', 4], ['US', 12]] });
    expect(recordedIn(lion, 'KE')).toBe(3490);
    expect(recordedIn(lion, 'IN')).toBe(60); // >= 50 sightings
    expect(recordedIn(lion, 'DE')).toBe(0); // fewer than 10
    expect(recordedIn(lion, 'US')).toBe(0); // 12 of 16,834: strays or escapes
    // a little-watched country keeps its common animals: 30 of 9,000 sightings is 0.33 %
    expect(recordedIn(sp({ seen: 9000, countries: [['UZ', 30]] }), 'UZ')).toBe(30);
    expect(recordedIn(sp({ sci: 'Lama glama', seen: 9000, countries: [['PE', 3000]] }), 'PE')).toBe(0); // kept, not native
    // one tracking study, all tag positions: off the list; one survey of human sightings, or one camera-trap
    // study (machine observations too): stays
    setSources({ pairs: { 7: { AQ: [16, 1, 1, 'tags'], SC: [18, 1, 0, 'survey'], KH: [29, 1, 1, 'traps'] } }, tracking: { tags: 'Whale shark tracking' } });
    const ws = sp({ key: 7, seen: 15000, countries: [['AQ', 16], ['SC', 18], ['KH', 29]] });
    expect(recordedIn(ws, 'AQ')).toBe(0);
    expect(recordedIn(ws, 'SC')).toBe(18);
    expect(recordedIn(ws, 'KH')).toBe(29);
    // the first full run's file held the pairs alone: without tracking titles nothing is dropped
    setSources({ 7: { AQ: [16, 1, 1, 'tags'] } });
    expect(recordedIn(ws, 'AQ')).toBe(16);
    setSources({});
  });
  it('fills Uzbek names Wikidata lacks, never over a Wikidata name', () => {
    const rows = [{ sci: 'Citrullus lanatus', labelUz: null }, { sci: 'Zea mays', labelUz: 'Makkajoʻxori' }, { sci: 'Abies alba', labelUz: null }];
    expect(withUzNames(rows, { 'Citrullus lanatus': 'Tarvuz', 'Zea mays': 'Boshqa' }).map((r) => r.labelUz)).toEqual(['Tarvuz', 'Makkajoʻxori', null]);
    // a Latin name passed off as Uzbek is dropped, and the file's name takes its place
    const latin = [{ sci: 'Cucurbita maxima', labelUz: 'Cucurbita maksima' }, { sci: 'Viburnum opulus', labelUz: 'Viburnum opulus' }, { sci: 'Rosa alba', labelUz: 'Rosa × alba' }];
    expect(withUzNames(latin, { 'Cucurbita maxima': 'Yirik mevali qovoq' }).map((r) => r.labelUz)).toEqual(['Yirik mevali qovoq', null, null]);
    expect(latinLike('Olovli salamandra', 'Salamandra salamandra')).toBe(false);
    expect(latinLike('Darlingtoniya', 'Darlingtonia californica')).toBe(false);
  });
  it('sums a country\'s class, order and phylum counts into kinds of animal', () => {
    expect(recordsByGroup(place({}))).toEqual([{ id: 'birds', records: 800000 }, { id: 'other', records: 148000 }, { id: 'mammals', records: 50000 }, { id: 'molluscs', records: 2000 }]);
    expect(recordsByGroup(place({ orders: { 1153: 700, 587: 300 } })).find((g) => g.id === 'fish')).toEqual({ id: 'fish', records: 1000 });
  });
  it('escapes HTML and cannot close a JSON-LD script early', () => {
    expect(esc('<b>"Tom" & Jerry\'s</b>')).toBe('&lt;b&gt;&quot;Tom&quot; &amp; Jerry&#39;s&lt;/b&gt;');
    expect(jsonLd({ a: '</script><script>x' })).not.toContain('</script>');
  });
});

describe('static pages: output', () => {
  const m = model([sp({ seen: 16834, countries: [['ZA', 5188], ['KE', 3490], ['DE', 9]] }), sp({ key: 2, sci: 'Acinonyx jubatus', labelEn: 'cheetah', wikidata: 'Q2', countries: [['KE', 900]], records: 1000, seen: 950, redlist: 'VU' })], [place({}), place({ iso: 'DE', labelEn: 'Federal Republic of Germany', labelUz: null })]);
  const lion = m.species[0];
  const html = speciesPage(lion, m);
  it('a species page has its name, canonical URL, escaped data, links to countries and the globe', () => {
    expect(html).toContain('<h1>Lion</h1>');
    expect(html).toContain('<link rel="canonical" href="https://life.bristleconelab.org/animals/lion/">');
    expect(html).toContain('href="/places/kenya/"');
    expect(html).toContain('href="/#sp=1"');
    expect(html).toContain('Vulnerable');
    expect(html).toContain('href="/animals/cheetah/"'); // related: same family
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)![1]);
    expect(ld['@graph'][0].about.name).toBe('Panthera leo');
  });
  it('a country page lists its animals, not strays, under its everyday name', () => {
    const ke = placePage(m.places[0]);
    expect(ke).toContain('<h1>Animals of Kenya</h1>');
    expect(ke).toContain('href="/animals/lion/"');
    expect(ke).toContain('href="/#at=0.50,37.90"');
    expect(placePage(m.places[1])).not.toContain('href="/animals/lion/"');
    expect(m.places[1].slug).toBe('germany'); // Intl.DisplayNames, not Wikidata's "Federal Republic of Germany"
  });
  it('the sitemap lists the home page, both indexes and every page once', () => {
    const xml = sitemap(m, '2026-11-26');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((x) => x[1]);
    expect(locs).toContain('https://life.bristleconelab.org/');
    expect(locs).toContain('https://life.bristleconelab.org/animals/lion/');
    expect(locs).toContain('https://life.bristleconelab.org/places/germany/');
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs.length).toBe(3 + m.species.length + m.places.length);
  });
});

describe('static pages: country names', () => {
  it('names a country without a page from its ISO code', async () => {
    const { regionName } = await import('../pages/build');
    expect(regionName('BW')).toBe('Botswana');
    expect(regionName('XX')).toBe('XX');
  });
});

describe('static pages: README numbers match the data', () => {
  it('names as many animal and country pages as data/pages holds', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    if (!existsSync('data/pages/species.json')) return; // a checkout without page data builds the globe only
    const rows = (f: string) => (JSON.parse(readFileSync(f, 'utf8')) as { rows: never[] }).rows;
    const m = model(rows('data/pages/species.json'), rows('data/pages/places.json'));
    const readme = readFileSync('README.md', 'utf8');
    expect(readme).toContain(`${m.species.length.toLocaleString('en-US')} animals`);
    expect(readme).toContain(`${m.places.length.toLocaleString('en-US')} countries and territories`);
  });
});

describe('static pages: plants', () => {
  const baobab = sp({ key: 5406695, sci: 'Adansonia digitata', labelEn: 'African baobab', vernacular: 'baobab', phylumKey: 7707728, classKey: 220,
    class: 'Magnoliopsida', order: 'Malvales', family: 'Malvaceae', records: 12830, countries: [['KE', 400], ['ZA', 900]], redlist: null,
    wiki: { title: 'Adansonia digitata', extract: 'The African baobab is a tree.', url: 'https://en.wikipedia.org/wiki/Adansonia_digitata' } });
  const m = model([sp({})], [place({})], [baobab]);
  it('gives plants their own address, kind and country section', () => {
    expect(m.plants[0].path).toBe('/plants/african-baobab/');
    expect(m.plants[0].group).toBe('broadleaf');
    const html = speciesPage(m.plants[0], m);
    expect(html).toContain('<link rel="canonical" href="https://life.bristleconelab.org/plants/african-baobab/">');
    expect(html).toContain('href="/#k=plants&sp=5406695"');
    const kenya = placePage(m.places[0]);
    expect(kenya).toContain('Plants recorded here');
    expect(kenya).toContain('href="/plants/african-baobab/"');
  });
  it('lists plant pages in the sitemap', () => {
    const xml = sitemap(m, '2026-11-28');
    expect(xml).toContain('https://life.bristleconelab.org/plants/');
    expect(xml).toContain('https://life.bristleconelab.org/plants/african-baobab/');
  });
});
