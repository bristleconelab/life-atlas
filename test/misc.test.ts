import { describe, expect, it } from 'vitest';
import { pickSeaName, speciesQuery } from '../src/api';
import { formatHash, parseHash } from '../src/state';
import { articleTitle, commonsFile, commonsThumb, parseWikidata, pickName, taxonInfo, taxonRow, TAXON_SHARDS } from '../src/wiki';
import { plantNameShards, taxaShards } from '../pages/build';

describe('url state', () => {
  it('round-trips place, species and layer', () => {
    const s = { at: { lat: 22.52, lon: 69.61 }, sp: 105847, looked: true };
    expect(parseHash(formatHash(s))).toEqual(s);
  });
  it('ignores junk', () => {
    expect(parseHash('#at=999,1&sp=-3&layer=x')).toEqual({});
    expect(formatHash({})).toBe('');
  });
});

describe('wikidata', () => {
  it('reads file names and article titles', () => {
    expect(commonsFile('http://commons.wikimedia.org/wiki/Special:FilePath/Whale%20shark%20Georgia%20aquarium.jpg')).toBe('Whale shark Georgia aquarium.jpg');
    expect(commonsThumb('A b.jpg', 360)).toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/9/96/A_b.jpg/500px-A_b.jpg');
    expect(articleTitle('https://en.wikipedia.org/wiki/Whale_shark')).toBe('Whale_shark');
  });
  it('never shows the scientific name as the common name', () => {
    expect(pickName({ label: { value: 'Rhincodon typus' }, commonEn: { value: 'whale shark' } }, 'Rhincodon typus')).toBe('Whale shark');
    expect(pickName({ common: { value: 'kit akula' } }, 'Rhincodon typus')).toBe('Kit akula');
    expect(pickName({ label: { value: 'Rhincodon typus' } }, 'Rhincodon typus')).toBeUndefined();
    expect(pickName({ label: { value: 'Species code: Hs' }, labelEn: { value: 'Halophila stipulacea' } }, 'Halophila stipulacea')).toBeUndefined();
  });
  it('parses SPARQL bindings', () => {
    const m = parseWikidata([{ aphia: { value: '105847' }, image: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/X.jpg' }, labelEn: { value: 'whale shark' } }]);
    expect(m.get(105847)).toEqual({ name: 'Whale shark', image: 'X.jpg', article: undefined, articleLang: undefined, sci: undefined });
  });
});

describe('sea names', () => {
  it('prefers the most specific water body and adds the ocean', () => {
    const r = [
      { preferredGazetteerName: 'Gujarat', placeType: 'State' },
      { preferredGazetteerName: 'Indian Ocean', placeType: 'IHO Sea Area' },
      { preferredGazetteerName: 'Gulf of Kutch', placeType: 'Gulf' },
      { preferredGazetteerName: 'Northern Arabian Sea', placeType: 'General Sea Area' },
    ];
    expect(pickSeaName(r)).toEqual({ name: 'Gulf of Kutch, Indian Ocean', land: false });
    expect(pickSeaName([{ preferredGazetteerName: 'Indian Ocean', placeType: 'IHO Sea Area' }])).toEqual({ name: 'Indian Ocean', land: false });
    expect(pickSeaName([])).toBeNull();
  });
  it('prefers a named sea over the ocean (real Great Barrier Reef answer, trimmed)', () => {
    const r = ['Great Barrier Reef|Reef', 'Queensland|State', 'South Pacific Ocean|IHO Sea Area', 'Pacific Ocean|Ocean', 'Coral Sea|IHO Sea Area', 'Central Indo-Pacific|Realm']
      .map((s) => { const [preferredGazetteerName, placeType] = s.split('|'); return { preferredGazetteerName, placeType }; });
    expect(pickSeaName(r)).toEqual({ name: 'Great Barrier Reef, Coral Sea', land: false });
  });
  it('names inland seas such as the Caspian (typed Lake, real answer trimmed)', () => {
    const r = ['Turkmen Exclusive Economic Zone|EEZ', 'Caspian Sea|Lake', 'Asia|Continent']
      .map((s) => { const [preferredGazetteerName, placeType] = s.split('|'); return { preferredGazetteerName, placeType }; });
    expect(pickSeaName(r)).toEqual({ name: 'Caspian Sea', land: false });
  });
  it('says land when only land places match (real inland Arabia answer, trimmed)', () => {
    const r = ['Saudi Arabia|Nation', 'Asia|Continent', 'Central Indo-Pacific|General Sea Area']
      .map((s) => { const [preferredGazetteerName, placeType] = s.split('|'); return { preferredGazetteerName, placeType }; });
    expect(pickSeaName(r)).toEqual({ name: 'Saudi Arabia', land: true });
  });
});

describe('species query', () => {
  it('declares its prefixes (QLever needs them) and refuses odd language codes', () => {
    const qy = speciesQuery([105847, 137206], 'uz');
    expect(qy).toContain('PREFIX wdt:');
    expect(qy).toContain('"105847" "137206"');
    expect(qy).toContain('LANG(?cn) = "uz"');
    expect(speciesQuery([1], 'x") } DROP')).toContain('LANG(?cn) = "en"');
  });
  it('prefers the English label over an English common name', () => {
    expect(pickName({ labelEn: { value: 'long-finned pilot whale' }, commonEn: { value: 'Atlantic Pilot Whale' } }, 'Globicephala melas')).toBe('Long-finned pilot whale');
  });
});

describe('commons thumbnails', () => {
  it('md5 matches RFC 1321 / Python hashlib', async () => {
    const { md5 } = await import('../src/md5');
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5('Amphiprion_bicinctus_(Red_Sea_anemonefish)_–_ägypten.jpg')).toBe('bd9abb13dc61e2804e4c4ae31eb373e2');
    expect(md5('x'.repeat(100))).toBe('aed563ecafb4bcc5654c597a421547b2');
  });
  it('builds the CDN path at a standard width, with the redirect as fallback', async () => {
    const { commonsThumbs, standardWidth } = await import('../src/wiki');
    expect(standardWidth(360)).toBe(500);
    expect(standardWidth(330)).toBe(330);
    const [cdn, fb] = commonsThumbs('Whale shark Georgia aquarium.jpg', 330);
    expect(cdn).toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/f/f1/Whale_shark_Georgia_aquarium.jpg/330px-Whale_shark_Georgia_aquarium.jpg');
    expect(fb).toContain('Special:FilePath/Whale_shark_Georgia_aquarium.jpg?width=330');
    expect(commonsThumbs('Map.svg', 120)[0]).toMatch(/\/120px-Map\.svg\.png$/);
    expect(commonsThumbs('clip.webm', 120)).toHaveLength(1);
  });
});

import { capWeight, fadePolarOverlays, fadeRows, gbifTileZY } from '../src/polecap';
describe('capWeight', () => {
  it('is full cap colour on the pole-side row and fades to the imagery over the fade rows', () => {
    expect(capWeight(0, 256, 'top')).toBe(1);
    expect(capWeight(6, 256, 'top')).toBeCloseTo(0.5);
    expect(capWeight(12, 256, 'top')).toBe(0);
    expect(capWeight(255, 256, 'bottom')).toBe(1);
    expect(capWeight(100, 256, 'bottom')).toBe(0);
  });
  it('keeps the fade about the same width in latitude at every zoom', () => {
    expect([0, 1, 2, 3, 4, 5].map((z) => fadeRows(z))).toEqual([12, 24, 48, 96, 192, 256]);
    expect(fadeRows(1, 512)).toBe(48);
  });
});

describe('polar overlay fade', () => {
  it('sends only the top and bottom rows of GBIF density tiles through the fade', () => {
    const u = (z: number, x: number, y: number) => `https://api.gbif.org/v2/map/occurrence/density/${z}/${x}/${y}@1x.png?srs=EPSG:3857&taxonKey=1`;
    expect(gbifTileZY(u(3, 5, 7))).toEqual({ z: 3, y: 7 });
    expect(fadePolarOverlays(u(3, 5, 0), 'Tile')?.url.startsWith('polefade://')).toBe(true);
    expect(fadePolarOverlays(u(3, 5, 7), 'Tile')?.url.startsWith('polefade://')).toBe(true);
    expect(fadePolarOverlays(u(3, 5, 4), 'Tile')).toBeUndefined();
    expect(fadePolarOverlays('https://tiles.openfreemap.org/x', 'Tile')).toBeUndefined();
  });
});

describe('species name from Wikidata', () => {
  it('prefers the English Wikipedia title to a random English common name', async () => {
    const { pickName } = await import('../src/wiki');
    const v = (x: string) => ({ value: x });
    expect(pickName({ labelEn: v('Danaus plexippus'), articleEn: v('https://en.wikipedia.org/wiki/Monarch_butterfly'), commonEn: v('Common tiger wanderer') }, 'Danaus plexippus')).toBe('Monarch butterfly');
    expect(pickName({ label: v('Danaus plexippus'), common: v('Common tiger wanderer'), articleEn: v('https://en.wikipedia.org/wiki/Monarch_butterfly') }, 'Danaus plexippus', 'en')).toBe('Monarch butterfly');
    expect(pickName({ label: v('Ilvirs'), labelEn: v('snow leopard') }, 'Panthera uncia')).toBe('Ilvirs');
    expect(pickName({ articleEn: v('https://en.wikipedia.org/wiki/Brant_(goose)') }, 'Branta bernicla')).toBe('Brant');
  });
});

describe('areas in the link', () => {
  it('round-trips squares, GADM regions and drawn shapes', () => {
    for (const area of [{ kind: 'square', precision: 4 }, { kind: 'gadm', id: 'KEN.30_1' }, { kind: 'shape', rings: [[[69.1, 41.2], [69.5, 41.2], [69.5, 41.5]], [[70, 40], [71, 40], [71, 41]]] }] as import('../src/state').AreaRef[]) {
      const s = parseHash(formatHash({ at: { lat: 41.3, lon: 69.3 }, area }));
      expect(s.area).toEqual(area);
    }
    expect(formatHash({ at: { lat: 1, lon: 2 }, area: { kind: 'square', precision: 3 } })).toBe('#at=1.00,2.00');
  });
  it('keeps the name of a drawn or protected area', () => {
    const s = parseHash(formatHash({ at: { lat: 1, lon: 2 }, area: { kind: 'shape', rings: [[[1, 1], [2, 1], [2, 2]]] }, label: 'Serengeti National Park' }));
    expect(s.label).toBe('Serengeti National Park');
  });
  it('ignores a broken area', () => {
    expect(parseHash('#at=1,2&area=g:<script>').area).toBeUndefined();
    expect(parseHash('#at=1,2&area=p:1,2;3').area).toBeUndefined();
  });
});

describe('the kingdom in the link', () => {
  it('keeps plants and leaves animals out', () => {
    expect(parseHash(formatHash({ kingdom: 'plants', at: { lat: 1, lon: 2 } })).kingdom).toBe('plants');
    expect(formatHash({ at: { lat: 1, lon: 2 } })).not.toContain('k=');
  });
});

describe("the site's own taxon files", () => {
  const cols = (o: Partial<Record<'sci' | 'image' | 'labelEn' | 'labelUz' | 'titleEn' | 'titleUz' | 'commonEn', string>>) =>
    ['7', o.sci ?? '', o.image ?? '', o.labelEn ?? '', o.labelUz ?? '', o.titleEn ?? '', o.titleUz ?? '', o.commonEn ?? ''];
  it('packs names, photo and articles, and unpacks them in each language', () => {
    const row = taxonRow(cols({ sci: 'Canis lupus', image: 'Eurasian wolf 2.jpg', labelEn: 'grey wolf', labelUz: 'Boʻri', titleEn: 'Wolf', titleUz: 'Boʻri' }));
    expect(taxonInfo(row, 'en')).toEqual({ sci: 'Canis lupus', image: 'Eurasian wolf 2.jpg', name: 'Grey wolf', article: 'https://en.wikipedia.org/wiki/Wolf', articleLang: 'en' });
    expect(taxonInfo(row, 'uz')).toMatchObject({ name: 'Boʻri', article: 'https://uz.wikipedia.org/wiki/Bo%CA%BBri', articleLang: 'uz' });
  });
  it('never uses the scientific name as an everyday name', () => {
    const row = taxonRow(cols({ sci: 'Viburnum opulus', image: 'V.jpg', labelUz: 'Viburnum opulus', titleEn: '=' }));
    expect(row).toEqual(['Viburnum opulus', 'V.jpg', 0, 0, 1]);
    expect(taxonInfo(row, 'uz')).toMatchObject({ name: undefined, article: 'https://en.wikipedia.org/wiki/Viburnum_opulus' });
  });
  it('takes the article title, then a common name, and stores a title equal to the name once', () => {
    expect(taxonRow(cols({ sci: 'Pinus caribaea', titleEn: 'Caribbean pine' }))).toEqual(['Pinus caribaea', 0, 'Caribbean pine', 0, 'Caribbean pine'].map((x, i) => (i === 4 ? 2 : x)));
    expect(taxonRow(cols({ sci: 'Aus bus', titleEn: '=', commonEn: 'blue thing' }))).toEqual(['Aus bus', 0, 'Blue thing', 0, 1]);
  });
  it('puts each taxon in its shard', () => {
    const shards = taxaShards(['key\tsci\timage\tlabelEn\tlabelUz\ttitleEn\ttitleUz\tcommonEn', `${TAXON_SHARDS + 5}\tAus bus\tA.jpg\t\t\t\t\t`, ''].join('\n'));
    expect(shards).toHaveLength(TAXON_SHARDS);
    expect(shards[5]).toEqual({ [TAXON_SHARDS + 5]: ['Aus bus', 'A.jpg'] });
    expect(plantNameShards('key\tsci\n9\tCus dus\n')[9]).toEqual({ 9: 'Cus dus' });
  });
});
