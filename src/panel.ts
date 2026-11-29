// The side panel: "Who lives here" for a clicked square, a species page and two species side by side. Data arrives
// in stages, so each view renders a skeleton first and fills in names, photos and credits as they come back. Each view
// owns an AbortController: opening another view cancels the requests of the one before.
import * as api from './api';
import { h, fmt, loadPhoto, download } from './dom';
import { bboxToWkt, formatLatLon, geohash, geohashBounds, outerRings, ringsAreaKm2, ringsBox, ringsToWkt, type BBox, type Ring } from './geo';
import type { AreaRef } from './state';
import {
  ALL_GROUPS, countByGroup, groupsFor, interleaveGroups, groupOfKeys, KINGDOM_NAME, kingdomOfName, rankSpecies, THREATENED, verticalRange, ZONES,
  type GroupId, type Kingdom, type Taxon,
} from './taxa';
import { articleTitle, commonsAudio, commonsThumbs, type WikiInfo } from './wiki';
import { monthChart, monthsFromFacet, renderJourneys, seasonLine, type JourneyHost } from './journeys';
import type { Shot } from './lightbox';
import { isSaved, toggleSaved } from './saved';
import { silhouette } from './silhouettes';
import { chao1, formatLength, formatLife, formatMass, parseTraits, rangeOverlap, toCsv, type Traits } from './science';
import { t as tx, tn, lang } from './i18n'; // t is the view token here, tr a Traits
import { GROUP_LABEL, IUCN_LABEL } from './labels';

const PAGE = 36;
/** Species whose photos are looked up before the first screen is drawn, so it can lead with ones that have a photo. */
const PREFETCH = 72;
export const FEW_RECORDS = 1000;
/** "Mostly found here": at least this share of a species' worldwide records lie in the area. */
const HERE_SHARE = 0.5;
const ext = { target: '_blank', rel: 'noopener' };
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type RangeMode = { key: number; mode: 'all' | 'then' | 'now' | 'a' | 'b' | 'years'; from?: number; to?: number };
export interface PanelHost {
  showSquare(b: BBox | Ring[] | null): void;
  /** Let the reader draw an area on the globe; null if they cancel. */
  drawArea(): Promise<Ring | null>;
  fitBox(b: [number, number, number, number]): void;
  /** Cells where both compared species are recorded (null clears). */
  showOverlap(fc: GeoJSON.FeatureCollection | null): void;
  /** Species ranges as GBIF map tiles; several at once for then/now and side by side. */
  showRanges(r: RangeMode[]): void;
  flyTo(lon: number, lat: number, zoom?: number): void;
  setHash(s: { at?: { lat: number; lon: number }; area?: AreaRef; label?: string; sp?: number; vs?: number }): void;
  opened(open: boolean): void;
  focusSearch(placeholder: string): void;
  journeys: JourneyHost;
  /** A species of the other kingdom was opened (search, link): the switch and the record layer follow it. */
  useKingdom(k: Kingdom): void;
}

/** What a tile or a page needs about a species, from Wikidata, GBIF and iNaturalist. */
interface Known { name?: string; sci?: string; image?: string; photo?: api.Photo; article?: string; articleLang?: string; redlist?: string }

export class Panel {
  private token = 0;
  private place: { lat: number; lon: number; area?: AreaRef; label?: string; outline?: BBox | Ring[]; where?: api.Where; name?: string } | null = null;
  private species: { id: number; name: string } | null = null;
  private cleanups: (() => void)[] = [];
  private ctl = new AbortController();
  private lang = api.readerLanguage();
  private known = new Map<number, Known>();
  /** Share of each species' worldwide records that lie in the current area ("mostly found here"). */
  private share: Map<number, number> | null = null;
  /** IUCN category by GBIF key, from the threatened-only filter (badges on tiles). */
  private red = new Map<number, string>();
  comparingFrom: number | null = null;
  /** End "compare with…": the search box goes back to its own placeholder. */
  stopCompare() {
    this.comparingFrom = null;
    const input = document.querySelector<HTMLInputElement>('#search');
    if (input) input.placeholder = tx(input.dataset.placeholder ?? 'Animal or place');
  }

  private runCleanups() { for (const c of this.cleanups.splice(0)) c(); }

  constructor(private root: HTMLElement, private body: HTMLElement, private host: PanelHost) {
    root.querySelector('.panel-close')?.addEventListener('click', () => { this.stopCompare(); this.close(); });
  }

  get isOpen() { return !this.root.hidden; }
  /** The place the panel lists now (not a species page), to list it again for the other kingdom. */
  get placeShown(): { lat: number; lon: number; area?: AreaRef; label?: string } | null {
    return this.isOpen && !this.species && this.place ? { lat: this.place.lat, lon: this.place.lon, area: this.place.area, label: this.place.label } : null;
  }
  rememberPlace(lat: number, lon: number, area?: AreaRef, label?: string) { this.place = { lat, lon, area, label }; }

  close(writeHash = true) {
    this.token++;
    this.ctl.abort();
    this.runCleanups();
    this.place = null;
    this.species = null;
    this.root.hidden = true;
    this.host.showSquare(null);
    this.host.showRanges([]);
    this.host.showOverlap(null);
    if (writeHash) this.host.setHash({});
    this.host.opened(false);
  }

  private open(): { t: number; signal: AbortSignal } {
    this.ctl.abort();
    this.ctl = new AbortController();
    this.runCleanups();
    this.host.showOverlap(null); // only the compare view draws it
    this.root.hidden = false;
    this.host.opened(true);
    this.body.replaceChildren();
    this.body.scrollTop = 0;
    return { t: ++this.token, signal: this.ctl.signal };
  }

  // ---------------- Who lives here ----------------
  async showPlace(lat: number, lon: number, area: AreaRef = { kind: 'square', precision: 3 }, label?: string) {
    const from = this.species;
    const { t, signal } = this.open();
    this.species = null;
    this.host.showRanges([]);
    this.host.setHash({ at: { lat, lon }, area, label });

    // the area: a geohash square around the point, a GADM region (GBIF filters by its id) or a drawn shape
    let where: api.Where, areaText: string, outline: BBox | Ring[] | null = null;
    const title = h('h2', { class: 'place-title', text: label ?? formatLatLon(lat, lon) });
    const sub = h('p', { class: 'place-sub', text: formatLatLon(lat, lon) });
    sub.hidden = true;
    if (area.kind === 'square') {
      const box = geohashBounds(geohash(lon, lat, area.precision));
      const kmNS = Math.round((box.north - box.south) * 111.3);
      const kmEW = Math.round((box.east - box.west) * 111.3 * Math.cos((((box.south + box.north) / 2) * Math.PI) / 180)); // at the square's middle
      where = { geometry: bboxToWkt(box) };
      areaText = tx('the outlined square, about {0} by {1} km', kmEW, kmNS);
      outline = box;
    } else if (area.kind === 'gadm') {
      where = { gadmGid: area.id };
      areaText = label ?? area.id;
      const level = (area.id.match(/\./g) ?? []).length;
      api.gbifRegion(area.id, signal).then((r) => {
        if (t !== this.token) return;
        title.textContent = r.name;
        sub.textContent = [r.type && tx(r.type), ...r.higher.slice().reverse()].filter(Boolean).join(', ');
        sub.hidden = !sub.textContent;
      }).catch(() => {});
      api.regionOutline(lat, lon, level, signal).then((g) => {
        if (t !== this.token || !g) return;
        const rings = outerRings(g, 12, 1200);
        const b = ringsBox(rings);
        if (this.place) this.place.outline = rings;
        this.host.showSquare(rings);
        if (b) this.host.fitBox([b.west, b.south, b.east, b.north]);
      });
    } else {
      where = { geometry: ringsToWkt(area.rings) ?? '' };
      areaText = tx('the outlined area, about {0} km²', fmt(Math.round(ringsAreaKm2(area.rings))));
      outline = area.rings;
      if (!label) title.textContent = tx('Your area');
    }
    this.place = { lat, lon, area, label, outline: outline ?? undefined, where };
    this.host.showSquare(outline);

    const nav = from ? h('button', { class: 'back', text: tx('Back to {0}', from.name), on: { click: () => this.showSpecies(from.id) } }) : null;
    const areaRow = this.areaChooser(lat, lon, area, signal, t);
    const pageLink = h('p', { class: 'country-link', attrs: { hidden: '' } });
    const summary = h('p', { class: 'summary', text: tx('Finding species recorded here…') });
    this.body.append(...[nav, h('header', { class: 'place-head' }, title, sub), areaRow, pageLink, summary].filter((x): x is HTMLElement => !!x));
    if (area.kind !== 'gadm') {
      api.placeName(lat, lon, this.lang, signal).then(async (n) => {
        if (!n || t !== this.token) return;
        if (area.kind === 'square' || label) { if (!label) title.textContent = n.name; else sub.textContent = n.name; sub.hidden = false; }
        if (n.cc && api.currentKingdom() === 'animals') this.linkCountry(pageLink, n.cc, n.name.split(', ').at(-1) ?? n.cc);
      });
    } else if (/^[A-Z]{3}$/.test(area.id)) {
      api.gbifRegion(area.id, signal).then(() => api.placeName(lat, lon, this.lang, signal)).then((n) => { if (n?.cc && t === this.token && api.currentKingdom() === 'animals') this.linkCountry(pageLink, n.cc, n.name.split(', ').at(-1) ?? n.cc); }).catch(() => {});
    }

    const tell = (n: number, rec: number) => {
      summary.textContent = tx('{0} recorded in {1}, from {2} records.', api.currentKingdom() === 'plants' ? tn(n, '{0} plant species', '{0} plant species') : tn(n, '{0} animal species', '{0} animal species'), area.kind === 'gadm' ? title.textContent ?? areaText : areaText, fmt(rec));
    };
    // The all-animals answer comes first: the count shows while the kinds are still sorting.
    const sorting = h('div', { class: 'sorting' },
      h('p', { class: 'fine', text: tx('Sorting them by kind…') }),
      h('ul', { class: 'mosaic' }, ...Array.from({ length: 6 }, () => h('li', { class: 'tile-skeleton', attrs: { 'aria-hidden': 'true' } }))));
    const early = (c: api.Checklist) => {
      if (t !== this.token || !c.list.length) return;
      tell(c.list.length, c.records);
      this.body.append(sorting);
    };

    let list: Taxon[], records: number, cut: GroupId[];
    try {
      const r = await api.gbifChecklist(where, signal, early);
      list = rankSpecies(r.list); records = r.records; cut = r.cut;
    } catch (e) {
      if (t !== this.token) return;
      sorting.remove();
      summary.textContent = tx('The species list did not load. GBIF may be busy; try the same spot again in a moment.');
      summary.classList.add('error');
      this.body.append(h('button', { class: 'btn', text: tx('Try again'), on: { click: () => this.showPlace(lat, lon, area, label) } }));
      console.warn(e);
      return;
    }
    if (t !== this.token) return;
    if (!list.length) {
      summary.textContent = area.kind === 'square' ? tx('Nothing of this kind has been recorded in this square yet. Switch on "Where people have looked" to find well-studied ground.') : tx('Nothing of this kind has been recorded in this area yet.');
      return;
    }
    sorting.remove();
    tell(list.length, records);
    const survey = this.body.appendChild(this.surveyBox(list, cut, where, signal, t));
    if (cut.length) survey.before(h('p', { class: 'fine', text: tx('{0}: more than 3,000 species on record here; the list shows the 3,000 most recorded.', cut.map((g) => GROUP_LABEL[g]).join(', ')) }));
    if (records < FEW_RECORDS && area.kind === 'square') this.body.append(h('p', { class: 'callout', text: tx('Few people have looked here. Most of what lives in this square has never been recorded, so this list is only a start.') }));

    const counts = countByGroup(list);
    let mixed = interleaveGroups(list);
    let active: GroupId | 'all' = 'all';
    const chips = h('div', { class: 'chips', attrs: { role: 'group', 'aria-label': tx('Filter by kind') } });
    const grid = h('ul', { class: 'mosaic' });
    const more = h('button', { class: 'btn more', text: tx('Show more') });
    // find in this list, and threatened only: both narrow whatever the kind chips show
    let query = '', onlyThreat = false, threat: Map<number, string> | null = null, looking = 0;
    let onlyHere = false, share: Map<number, number> | null = null, unchecked = 0, counting = false, progress = '';
    const find = h('input', { class: 'list-find', attrs: { type: 'search', placeholder: tx('Find in this list'), 'aria-label': tx('Find a species in this list'), autocomplete: 'off', spellcheck: 'false' } }) as HTMLInputElement;
    const threatBtn = h('button', { class: 'chip threat', attrs: { 'aria-pressed': 'false' }, text: tx('Threatened only') });
    const hereBtn = h('button', { class: 'chip here', attrs: { 'aria-pressed': 'false', title: tx('Species with at least half of all their GBIF records from this area') }, text: tx('Mostly found here') });
    const listNote = h('p', { class: 'fine list-note', attrs: { 'aria-live': 'polite' } });
    const nameOf = (x: Taxon) => { const k = this.known.get(x.key); return `${k?.name ?? ''} ${k?.sci ?? ''}`.toLowerCase(); };
    const base = () => {
      let shown = active === 'all' ? mixed : list.filter((x) => x.group === active);
      if (onlyThreat && threat) shown = shown.filter((x) => threat!.has(x.key));
      if (onlyHere && share) shown = shown.filter((x) => (share!.get(x.key) ?? 0) >= HERE_SHARE && x.records >= 3).sort((a, b) => b.records - a.records); // best known first: the giant tortoise before an insect seen 20 times
      if (query) shown = shown.filter((x) => nameOf(x).includes(query));
      return shown;
    };
    // names for the whole list, in batches, so "find" can match animals not shown yet (the site's own index answers
    // the well-known ones at once; Wikidata the rest)
    const lookAll = async () => {
      const my = ++looking;
      const pool = active === 'all' ? list : list.filter((x) => x.group === active);
      const todo = pool.filter((x) => !this.known.has(x.key));
      for (let i = 0; i < todo.length && my === looking && t === this.token; i += 240) {
        listNote.textContent = tx('Looking up names: {0} of {1}…', fmt(Math.min(i + 240, todo.length)), fmt(todo.length));
        await this.lookup(todo.slice(i, i + 240), signal).catch(() => {});
        if (my === looking && t === this.token) render();
      }
      if (my === looking && t === this.token) listNote.textContent = '';
    };
    let timer = 0;
    find.addEventListener('input', () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => { query = find.value.trim().toLowerCase(); render(); if (query) void lookAll(); else listNote.textContent = ''; }, 220);
    });
    threatBtn.addEventListener('click', async () => {
      onlyThreat = !onlyThreat;
      threatBtn.setAttribute('aria-pressed', String(onlyThreat));
      if (onlyThreat && !threat) {
        listNote.textContent = tx('Finding the threatened species here…');
        threat = await api.gbifThreatenedIn(where, signal).catch(() => null);
        if (t !== this.token) return;
        if (!threat) { listNote.textContent = tx('The Red List did not load; try again.'); onlyThreat = false; threatBtn.setAttribute('aria-pressed', 'false'); return; }
        for (const [k, c] of threat) this.red.set(k, c);
        listNote.textContent = '';
      }
      render();
    });
    hereBtn.addEventListener('click', async () => {
      onlyHere = !onlyHere;
      hereBtn.setAttribute('aria-pressed', String(onlyHere));
      if (onlyHere && !counting && (!share || unchecked)) {
        // only species with at least 3 records here can show (see base()): no need to count the rest worldwide. The
        // best-known first, and the list redraws after each batch: in a whole country (Kenya, 6,700 species, about 45
        // requests) the familiar endemics show within seconds while the rest are still being counted.
        const keys = list.filter((x) => x.records >= 3).sort((a, b) => b.records - a.records).map((x) => x.key);
        const recs = new Map(list.map((x) => [x.key, x.records]));
        const shareOf = (g: Map<number, number>) => new Map([...g].filter(([k]) => recs.has(k)).map(([k, n]) => [k, Math.min(1, recs.get(k)! / Math.max(1, n))]));
        counting = true;
        let drawn = 0;
        const own = await api.knownIndex(import.meta.env.BASE_URL);
        const known = new Map(keys.filter((k) => typeof own[k]?.[7] === 'number').map((k) => [k, own[k][7]!]));
        const global = await api.gbifGlobalCounts(keys, signal, (n, sofar) => {
          if (t !== this.token) return;
          // redraw at most every 2.5 s while counting: the first answers show, without the list flickering
          if (sofar.size && Date.now() - drawn > 2500) { drawn = Date.now(); share = shareOf(sofar); this.share = share; if (onlyHere) render(); }
          progress = n < keys.length ? tx('Counting their records worldwide: {0} of {1}…', fmt(n), fmt(keys.length)) : '';
          listNote.textContent = [onlyHere && share ? noteFor() : '', progress].filter(Boolean).join(' ');
        }, known).catch(() => null);
        counting = false; progress = '';
        if (t !== this.token) return;
        if (!global || !global.size) { listNote.textContent = tx('The worldwide counts did not load; try again.'); onlyHere = false; hereBtn.setAttribute('aria-pressed', 'false'); return; }
        unchecked = keys.filter((k) => !global.has(k)).length;
        share = shareOf(global); this.share = share;
        listNote.textContent = '';
      }
      render();
    });
    const noteFor = (n = base().length) => [tx('{0} with at least half of all their records worldwide from here: found mostly here, or recorded mostly here.', tn(n, '{0} species', '{0} species')),
      unchecked && !counting ? tx('GBIF was busy: {0} could not be checked; switch the filter off and on to try them again.', tn(unchecked, '{0} species', '{0} species')) : ''].filter(Boolean).join(' ');
    const render = () => {
      const shown = base();
      if (onlyHere && share) listNote.textContent = [noteFor(shown.length), progress].filter(Boolean).join(' ');
      if (onlyThreat && threat) listNote.textContent = tx('{0} (IUCN: critically endangered, endangered or vulnerable).', tn(shown.length, '{0} threatened species', '{0} threatened species'));
      grid.replaceChildren();
      if (!shown.length) grid.append(h('li', { class: 'mosaic-empty', text: query ? tx('Nothing in this list matches. Names are still being looked up for some.') : tx('None here.') }));
      let n = 0;
      const page = () => {
        const slice = shown.slice(n, n + PAGE);
        n += slice.length;
        this.fillTiles(t, grid, slice, signal);
        more.hidden = n >= shown.length;
        more.textContent = tx('Show more ({0} left)', fmt(shown.length - n));
      };
      more.onclick = page;
      page();
    };
    const chip = (id: GroupId | 'all', label: string, n: number) => {
      const b = h('button', { class: 'chip', text: `${label} ${fmt(n)}`, attrs: { 'aria-pressed': String(id === active) } });
      b.addEventListener('click', () => {
        active = id;
        chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
        render();
      });
      return b;
    };
    chips.append(chip('all', tx('All'), list.length));
    for (const g of groupsFor(api.currentKingdom())) if (counts.get(g.id)) chips.append(chip(g.id, GROUP_LABEL[g.id], counts.get(g.id)!));
    for (let i = 0; i < 6; i++) grid.append(h('li', { class: 'tile-skeleton', attrs: { 'aria-hidden': 'true' } }));
    const csv = h('button', { class: 'btn small quiet', text: tx('Download the list (CSV)') });
    csv.addEventListener('click', async () => {
      csv.disabled = true;
      const label = csv.textContent;
      // names for every row: Wikidata in batches of 240, then GBIF itself (background queue) for those it lacks
      for (let i = 0; i < list.length && !signal.aborted; i += 240) {
        csv.textContent = tx('Preparing names… {0} of {1}', fmt(Math.min(i + 240, list.length)), fmt(list.length));
        await this.lookup(list.slice(i, i + 240), signal).catch(() => {});
      }
      const nameless = list.filter((x) => !this.known.get(x.key)?.sci).map((x) => x.key);
      for (let i = 0; i < nameless.length && !signal.aborted; i += 8) {
        csv.textContent = tx('Preparing names… {0} of {1} from GBIF', fmt(i), fmt(nameless.length));
        await Promise.all(nameless.slice(i, i + 8).map(async (k) => {
          const sp = await api.gbifSpecies(k, signal, true).catch(() => null);
          if (sp) this.known.set(k, { ...(this.known.get(k) ?? {}), sci: sp.canonicalName ?? sp.scientificName });
        }));
      }
      csv.textContent = label;
      csv.disabled = false;
      if (signal.aborted) return;
      const rows = [['gbif_key', 'scientific_name', 'common_name', 'group', 'records_in_area', 'gbif_url'],
        ...list.map((x) => [x.key, this.known.get(x.key)?.sci ?? '', this.known.get(x.key)?.name ?? '', ALL_GROUPS.find((g) => g.id === x.group)!.label, x.records, `https://www.gbif.org/species/${x.key}`])];
      download(`fauna-${area.kind === 'gadm' ? area.id : `${lat.toFixed(2)}_${lon.toFixed(2)}`}.csv`, toCsv(rows), 'text/csv');
    });
    this.share = null;
    this.body.append(h('div', { class: 'list-tools' }, find, threatBtn, hereBtn), listNote, chips, grid, more,
      h('p', { class: 'fine', text: tx('The mixed view takes each kind in turn and leads with species that have a photo; insects, spiders and worms take a turn less often, because they would fill the screen. Record counts reflect where people looked and what they looked for, not only what is common.') }),
      h('div', { class: 'btn-row export' }, csv),
      h('p', { class: 'fine cite', text: tx('Cite: ') + `GBIF.org (${new Date().toISOString().slice(0, 10)}) GBIF Occurrence Search, ${KINGDOM_NAME[api.currentKingdom()]}, ${Object.entries(where).map(([k, v]) => `${k}=${v}`).join(', ')}, https://www.gbif.org` }));
    more.hidden = true;

    const head = mixed.slice(0, PREFETCH);
    // the site's own index answers in milliseconds: order by it and draw at once; when it covers few of the first
    // tiles (a place of little-known animals), give Wikidata a moment too
    const own = await api.knownIndex(import.meta.env.BASE_URL);
    const ownShare = head.filter((x) => own[x.key]?.[3]).length / Math.max(1, head.length);
    await Promise.race([this.lookup(head, signal), new Promise((r) => setTimeout(r, ownShare >= 0.25 ? 0 : 4000))]);
    if (t !== this.token) return;
    const hasPhoto = (x: Taxon) => !!(this.known.get(x.key)?.image || this.known.get(x.key)?.photo);
    mixed = [...head.filter(hasPhoto), ...head.filter((x) => !hasPhoto(x)), ...mixed.slice(PREFETCH)];
    render();
  }

  /** Which area the list covers: a smaller or larger square around the point, the district, province or country it
   *  lies in (GADM, from GBIF's geocoder), or an area the reader draws. */
  private areaChooser(lat: number, lon: number, area: AreaRef, signal: AbortSignal, t: number): HTMLElement {
    const row = h('div', { class: 'area-row', attrs: { role: 'group', 'aria-label': tx('Area') } });
    const opt = (text: string, ref: AreaRef | 'draw', on: boolean, title?: string) => {
      const b = h('button', { class: `chip area${ref === 'draw' ? ' draw' : ''}`, text, attrs: { 'aria-pressed': String(on), ...(title ? { title } : {}) } });
      b.addEventListener('click', async () => {
        if (ref !== 'draw') { if (!on) this.showPlace(lat, lon, ref); return; }
        const ring = await this.host.drawArea();
        if (!ring) return;
        const b2 = ringsBox([ring])!;
        this.showPlace((b2.south + b2.north) / 2, (b2.west + b2.east) / 2, { kind: 'shape', rings: [ring] });
      });
      return b;
    };
    const sq = (p: 3 | 4) => area.kind === 'square' && area.precision === p;
    row.append(h('span', { class: 'area-lbl', text: tx('Area') }),
      opt(tx('Square, 40 km'), { kind: 'square', precision: 4 }, sq(4)),
      opt(tx('Square, 150 km'), { kind: 'square', precision: 3 }, sq(3)));
    const regions = h('span', { class: 'area-regions' });
    row.append(regions, opt(tx('Draw an area'), 'draw', area.kind === 'shape', tx('Click the globe to set corners, double-click to finish')));
    api.gbifRegions(lat, lon, signal).then((rs) => {
      if (t !== this.token) return;
      for (const r of rs.slice().reverse()) regions.append(opt(r.name, { kind: 'gadm', id: r.id }, area.kind === 'gadm' && area.id === r.id, tx('The whole of {0}, as GBIF draws its borders (GADM)', r.name)));
    }).catch(() => {});
    return row;
  }

  /** A link to the country's own page, when the site has one. */
  private async linkCountry(el: HTMLElement, cc: string, name: string) {
    const slug = (await api.placePages(import.meta.env.BASE_URL))[cc];
    if (!slug) return;
    el.replaceChildren(h('a', { text: tx('{0}: the country page, with its best-known animals', name), attrs: { href: `${import.meta.env.BASE_URL}places/${slug}/` } }));
    el.hidden = false;
  }

  /** How well a square is known, one kind of animal at a time (Chao1 and sample coverage only make sense within a
   *  group that is recorded with similar effort), and the years of its first and last record. */
  private surveyBox(list: Taxon[], cut: GroupId[], where: api.Where, signal: AbortSignal, t: number): HTMLElement {
    const box = h('div', { class: 'survey' });
    const rows = groupsFor(api.currentKingdom()).filter((g) => g.gbif && !cut.includes(g.id))
      .map((g) => ({ g, c: chao1(list.filter((x) => x.group === g.id).map((x) => x.records)) }))
      .filter((x): x is { g: (typeof ALL_GROUPS)[number]; c: NonNullable<ReturnType<typeof chao1>> } => !!x.c)
      .sort((a, b) => b.c.observed - a.c.observed).slice(0, 6);
    if (rows.length) {
      box.append(h('p', { class: 'survey-title', text: tx('How well is this ground known?') }));
      const table = h('ul', { class: 'known' });
      for (const { g, c } of rows) {
        const pct = Math.round(c.completeness * 100), cov = Math.round(c.coverage * 100);
        // invertebrates: records cluster on a few popular species (photo apps, one survey), which makes coverage look
        // high while most species are never recorded (Serengeti insects: 902 recorded, "at least 1,479"; the true
        // number is likely ten times that). Their count stands, but no estimate.
        const judged = c.coverage >= 0.9 && !UNDERSAMPLED.has(g.id);
        table.append(h('li', {},
          h('span', { class: 'k-name', text: GROUP_LABEL[g.id] }),
          h('span', { class: 'meter', attrs: { role: 'img', 'aria-label': judged ? tx('{0} % of the likely species recorded', pct) : tx('too few records to judge') } },
            h('span', { attrs: { style: `--w:${judged ? pct : 0}%` } })),
          h('span', { class: 'k-text', text: judged
            ? tx('{0} recorded of at least {1} ({2}–{3})', fmt(c.observed), fmt(Math.round(c.estimate)), fmt(Math.round(c.lower)), fmt(Math.round(c.upper)))
            : UNDERSAMPLED.has(g.id)
              ? tx('{0} recorded; far more live here than anyone has recorded', fmt(c.observed))
              : tx('{0} recorded; too few records to judge (coverage {1} %)', fmt(c.observed), cov) })));
      }
      box.append(table, h('p', { class: 'fine', text: tx('Per kind: the species recorded and a Chao1 lower bound for how many live here (95 % interval), from how many species were recorded only once or twice. Below 90 % sample coverage the records are too patchy to judge. Records stand in for individuals, so read it as a guide to how well the ground is known, not a count.') }));
    }
    api.gbifFacet(where, 'year', 400, signal).then((ys) => {
      if (t !== this.token) return;
      const years = ys.map((y) => Number(y.name)).filter((y) => y >= 1758 && y <= new Date().getUTCFullYear()); // 1758: Linnaeus; 1700 is a placeholder
      if (!years.length) return;
      const first = Math.min(...years), last = Math.max(...years), age = new Date().getUTCFullYear() - last;
      box.append(h('p', { class: 'fine', text: age > 10 ? tx('Records from {0} to {1}: nothing of this kind has been recorded here for {2} years.', first, last, age)
        : tx('Records from {0} to {1}.', first, last) }));
    }).catch(() => {});
    return box;
  }

  /** Names, scientific names and photos for species not looked up yet: Wikidata by GBIF id first, then GBIF itself,
   *  then an openly licensed iNaturalist photo. */
  private async lookup(taxa: Taxon[], signal: AbortSignal) {
    let need = taxa.filter((x) => !this.known.has(x.key));
    if (!need.length) return;
    // the well-known animals come from the site's own index and photos: no Wikidata round trip, no Wikimedia download.
    // One the site has no photo of keeps its name and Red List status from the index and still asks Wikidata for a photo.
    const own = await api.knownIndex(import.meta.env.BASE_URL);
    const partial = new Map<number, Known>();
    for (const s of need) {
      const k = own[s.key];
      if (!k) continue;
      const [name, uz, sci, credit, licence, page, redlist] = k;
      const entry: Known = { name: lang === 'uz' ? uz || name : name, sci, redlist: redlist || undefined };
      if (credit) this.known.set(s.key, { ...entry, photo: { url: `${import.meta.env.BASE_URL}data/photos/${s.key}.webp`, credit, licence, page, own: true } });
      else partial.set(s.key, entry);
    }
    need = need.filter((x) => !this.known.has(x.key));
    if (!need.length) return;
    const info = await api.wikidataByAphia(need.map((s) => s.key), undefined, this.lang, signal).catch(() => new Map<number, WikiInfo>());
    if (signal.aborted) return;
    for (const s of need) this.known.set(s.key, { ...(info.get(s.key) ?? {}), ...(partial.get(s.key) ?? {}) });
  }

  /** Scientific and English names from GBIF for tiles Wikidata did not know, six at a time. */
  private async fillFromGbif(keys: number[], t: number, apply: (k: number) => void, signal?: AbortSignal) {
    for (let i = 0; i < keys.length && t === this.token; i += 6) {
      await Promise.all(keys.slice(i, i + 6).map(async (k) => {
        const sp = await api.gbifSpecies(k, signal, true).catch(() => null);
        if (!sp || t !== this.token) return;
        const kn = this.known.get(k) ?? {};
        kn.sci ??= sp.canonicalName ?? sp.scientificName;
        if (!kn.name && sp.vernacularName && lang === 'en') kn.name = capital(sp.vernacularName);
        if (!kn.image && !kn.photo) kn.photo = (await api.gbifPhoto(k, signal, true).catch(() => null)) ?? undefined;
        this.known.set(k, kn);
        apply(k);
      }));
    }
  }

  private fillTiles(t: number, grid: HTMLElement, slice: Taxon[], signal: AbortSignal) {
    const tiles = new Map<number, HTMLElement>();
    for (const sp of slice) {
      const name = h('span', { class: 'tile-name', text: '' });
      const latin = h('span', { class: 'latin', text: '' });
      const photo = h('div', { class: `tile-photo g-${sp.group}`, attrs: { 'data-photo': 'loading' } },
        silhouette(sp.group), h('span', { class: 'tile-group', text: GROUP_LABEL[sp.group] }));
      const btn = h('button', { class: 'tile', attrs: { 'aria-label': GROUP_LABEL[sp.group] } }, photo, name, latin,
        h('span', { class: 'tile-n', text: this.share?.has(sp.key) && this.share.get(sp.key)! >= HERE_SHARE
          ? tx('{0}, {1} % of all its records', tn(sp.records, '{0} record', '{0} records'), Math.round(this.share.get(sp.key)! * 100))
          : tn(sp.records, '{0} record', '{0} records') }));
      btn.addEventListener('click', () => this.showSpecies(sp.key, true));
      const li = h('li', {}, btn);
      tiles.set(sp.key, li);
      grid.append(li);
    }
    const apply = (k: number) => {
      const li = tiles.get(k), w = this.known.get(k);
      if (!li || !w) return;
      if (w.name) li.querySelector('.tile-name')!.textContent = w.name;
      if (w.sci) li.querySelector('.latin')!.textContent = w.sci;
      li.querySelector('.tile')!.setAttribute('aria-label', [w.name, w.sci, (w.redlist ?? this.red.get(k)) && THREATENED.has((w.redlist ?? this.red.get(k))!) ? IUCN_LABEL[(w.redlist ?? this.red.get(k))!] : ''].filter(Boolean).join(', '));
      // threatened animals carry their Red List badge on the tile (known from the index; others show it on their page)
      const rl = w.redlist ?? this.red.get(k);
      if (rl && THREATENED.has(rl) && !li.querySelector('.iucn')) li.querySelector('.tile-photo')!.append(h('span', { class: `iucn iucn-${rl}`, text: IUCN_LABEL[rl] }));
      const frame = li.querySelector<HTMLElement>('.tile-photo')!;
      if (frame.querySelector('img')) return;
      if (w.image) loadPhoto(frame, commonsThumbs(w.image, 330), '', false).dataset.file = w.image;
      else if (w.photo) { const img = loadPhoto(frame, [w.photo.url], '', false); img.title = `${tx('Photo')}: ${w.photo.credit}, ${w.photo.licence}${w.photo.own ? '' : ', iNaturalist'}`; }
    };
    for (const k of tiles.keys()) if (this.known.has(k)) apply(k); // from the site's own index: no wait for Wikidata
    this.lookup(slice, signal).then(() => {
      if (t !== this.token) return;
      for (const k of tiles.keys()) apply(k);
      const files = slice.map((s) => this.known.get(s.key)?.image).filter((x): x is string => !!x);
      api.commonsCredits(files).then((credits) => {
        if (t !== this.token) return;
        grid.querySelectorAll<HTMLImageElement>('img[data-file]').forEach((img) => {
          const c = credits.get(img.dataset.file!);
          if (c) img.title = `${tx('Photo')}: ${c.artist}, ${c.licence}, Wikimedia Commons`;
        });
      });
      const missing = slice.map((s) => s.key).filter((k) => { const w = this.known.get(k); return !w?.sci || (!w?.image && !w?.photo); }); // own-index photos count: no needless GBIF lookups
      this.fillFromGbif(missing, t, apply, signal).then(() => {
        for (const li of tiles.values()) {
          const f = li.querySelector<HTMLElement>('.tile-photo')!;
          if (f.dataset.photo === 'loading' && !f.querySelector('img')) f.dataset.photo = 'none';
        }
      });
    });
  }

  // ---------------- Species page ----------------
  async showSpecies(id: number, fromPlace = false) {
    const back = fromPlace && this.place ? { ...this.place } : null;
    const { t, signal } = this.open();
    this.species = { id, name: tx('this species') };
    this.host.setHash({ at: back ? { lat: back.lat, lon: back.lon } : undefined, area: back?.area, label: back?.label, sp: id });
    if (!back) { this.place = null; this.host.showSquare(null); }
    else this.host.showSquare(back.outline ?? (back.area?.kind === 'shape' ? back.area.rings : back.area?.kind === 'gadm' ? null : geohashBounds(geohash(back.lon, back.lat, back.area?.kind === 'square' ? back.area.precision : 3))));
    this.host.showRanges([{ key: id, mode: 'all' }]);
    // from a place the camera stays there; otherwise fly to where the records are
    if (!back) api.gbifCentre(id, signal).then((c) => { if (c && t === this.token) this.host.flyTo(c.lon, c.lat, 3); });

    const nav = back ? h('button', { class: 'back', text: tx('Back to this place'), on: { click: () => this.showPlace(back.lat, back.lon, back.area, back.label) } }) : null;
    const figure = h('figure', { class: 'hero' });
    const name = h('h2', { class: 'sp-name', text: '' });
    const latin = h('p', { class: 'latin big', text: '' });
    const lineage = h('p', { class: 'lineage', text: '' });
    const status = h('p', { class: 'status', hidden: true } as never);
    const actions = h('div', { class: 'sp-actions' });
    const strip = h('ul', { class: 'photo-strip', attrs: { hidden: '' } });
    const inArea = h('section', { class: 'in-area', attrs: { hidden: '' } });
    const relatives = h('section', { class: 'relatives', attrs: { hidden: '' } });
    const shots: Shot[] = [];
    const about = h('div', { class: 'about-sp' });
    const facts = h('dl', { class: 'facts' });
    const bodyBox = h('section', { class: 'body-box', attrs: { hidden: true } });
    const vertical = h('section', { class: 'depth' });
    const tools = h('section', { class: 'tools' });
    const journeys = h('div', { class: 'journeys-mount' });
    const links = h('p', { class: 'links' });
    const rangeNote = h('p', { class: 'fine', text: tx('Coloured squares on the globe: where it has been recorded (GBIF).') });
    status.hidden = true;
    this.body.append(...[nav, figure, strip, name, latin, lineage, status, actions, about, rangeNote, inArea, facts, bodyBox, vertical, relatives, tools, journeys, links].filter((x): x is HTMLElement => !!x));
    figure.addEventListener('click', () => openShot(shots, 0));
    figure.classList.add('zoomable');
    // The well-known animals open at once from the site's own index and photo (milliseconds), while GBIF and Wikidata
    // answer (seconds, from some places much longer); the large photo replaces the small one once it has loaded.
    const ownK = (await api.knownIndex(import.meta.env.BASE_URL))[id];
    if (t !== this.token) return;
    let quick = false;
    if (ownK) {
      name.textContent = lang === 'uz' ? ownK[1] || ownK[0] : ownK[0];
      latin.textContent = ownK[2];
      if (ownK[3]) {
        const qf = h('div', { class: 'hero-frame' });
        figure.append(qf, h('figcaption', { text: `${tx('Photo')}: ${ownK[3]}, ${ownK[4]}` }));
        loadPhoto(qf, [`${import.meta.env.BASE_URL}data/photos/${id}.webp`], tx('Photo of {0}', name.textContent), true);
        quick = true;
        shots[0] = { src: [`${import.meta.env.BASE_URL}data/photos/${id}.webp`], credit: `${ownK[3]}, ${ownK[4]}`, href: ownK[5] || undefined, alt: ownK[0] };
      }
    }

    // GBIF first: everything that needs only GBIF draws as soon as it answers. Wikidata (everyday name, large photo,
    // Wikipedia) fills in when it comes back; QLever can take over ten seconds (12.8 s measured 2026-11-28), and the
    // page used to wait for it before drawing anything else.
    const infoP = api.wikidataByAphia([id], undefined, this.lang, signal).then((m) => m.get(id) ?? null).catch(() => null);
    const [sp0, total, red0] = await Promise.all([
      api.gbifSpecies(id, signal).catch(() => null),
      api.gbifCount({ taxonKey: id }, signal).catch(() => null),
      api.gbifRedList(id, signal),
    ]);
    if (t !== this.token) return;
    // GBIF busy (its rate limit can hold an address back for a minute; getJSON has already retried with pauses): the
    // site's own index for the well-known animals, so the page still opens with their name and Red List status
    let sp = sp0, red = red0, degraded = false;
    if (!sp) {
      const k = (await api.knownIndex(import.meta.env.BASE_URL))[id];
      if (t !== this.token) return;
      if (k) {
        sp = { key: id, scientificName: k[2], canonicalName: k[2], vernacularName: k[0] };
        red = red ?? (k[6] || null);
        degraded = true;
      }
    }
    if (!sp) {
      name.textContent = tx('This species did not load');
      rangeNote.textContent = tx('GBIF did not answer; it may be busy for a minute.');
      rangeNote.after(h('button', { class: 'btn', text: tx('Try again'), on: { click: () => this.showSpecies(id, fromPlace) } }));
      return;
    }
    if (degraded) rangeNote.after(h('p', { class: 'fine', text: tx('GBIF is busy, so some details (family, record counts) are missing; open the species again in a minute for all of them.') }));
    const sci = sp.canonicalName ?? sp.scientificName;
    // a first name: the site's own index, else GBIF's English name, else the scientific name; Wikidata may improve it
    const firstName = (ownK ? (lang === 'uz' ? ownK[1] || ownK[0] : ownK[0]) : undefined) ?? (lang === 'en' && sp.vernacularName ? capital(sp.vernacularName) : undefined);
    const setName = (common: string | undefined) => {
      name.textContent = common ?? sci;
      latin.textContent = sci;
      latin.hidden = !common;
      name.classList.toggle('latin', !common);
      this.species = { id, name: common ?? sci };
      this.speciesActions(actions, id, common ?? sci, sci);
    };
    setName(firstName);
    const kingdom = kingdomOfName(sp.kingdom);
    if (kingdom !== api.currentKingdom()) this.host.useKingdom(kingdom);
    const group = groupOfKeys(sp.classKey, sp.phylumKey, sp.orderKey, kingdom);
    lineage.textContent = [GROUP_LABEL[group], sp.family && tx('family {0}', sp.family), sp.order && tx('order {0}', sp.order)].filter(Boolean).join(', ');
    if (red && IUCN_LABEL[red]) { status.hidden = false; status.append(h('span', { class: `iucn iucn-${red}`, text: IUCN_LABEL[red] }), tx(' on the IUCN Red List')); }

    const row = (k: string, v: string) => facts.append(h('dt', { text: k }), h('dd', { text: v }));
    if (total != null) row(tx('Records'), fmt(total));
    api.gbifFacet({ taxonKey: id }, 'year', 400, signal).then((ys) => {
      if (t !== this.token) return;
      const years = ys.map((y) => Number(y.name)).filter((y) => y >= 1758 && y <= new Date().getUTCFullYear()); // 1758: Linnaeus; 1700 is a placeholder
      if (years.length) row(tx('Recorded'), `${Math.min(...years)}–${Math.max(...years)}`);
    }).catch(() => {});
    api.gbifSynonyms(id, signal).then((syn) => api.wikidataExtras([id, ...syn], signal)).then((x) => { if (t === this.token) this.renderBody(bodyBox, parseTraits(x.rows), x.audio, name.textContent ?? ''); }).catch(() => {});
    this.renderVertical(vertical, id, signal, t);
    this.renderStrip(strip, shots, id, sci, name.textContent ?? '', signal, t);
    if (back?.where) this.renderInArea(inArea, id, back.where, signal, t);
    this.renderRelatives(relatives, sp, signal, t);
    this.renderTools(tools, id, sci, this.species?.name ?? sci, signal, t);
    links.append(
      h('a', { text: 'GBIF', attrs: { href: `https://www.gbif.org/species/${id}`, ...ext } }), ' ',
      h('a', { text: 'iNaturalist', attrs: { href: `https://www.inaturalist.org/taxa/search?q=${encodeURIComponent(sci)}`, ...ext } }),
    );
    api.gbifSynonymNames(id, signal).catch(() => [] as string[]).then((synNames) => {
      if (t !== this.token) return;
      this.cleanups.push(renderJourneys({ id, commonName: this.species?.name ?? sci, sci, names: synNames, signal }, journeys, this.host.journeys, () => t === this.token));
    });

    // ---- Wikidata: everyday name, the large photo and the Wikipedia summary ----
    let wiki: WikiInfo = { ...((await infoP) ?? {}) };
    if (t !== this.token) return;
    if (!wiki.image) {
      const byName = await api.wikidataByAphia([id], new Map([[id, sci]]), this.lang, signal).then((m) => m.get(id)).catch(() => undefined);
      if (t !== this.token) return;
      if (byName) wiki = { ...byName, ...Object.fromEntries(Object.entries(wiki).filter(([, v]) => v != null)) };
    }
    if (!wiki.image) {
      // Wikidata may know it under a synonym's GBIF key (the snow leopard sits under Panthera uncia, GBIF has Uncia uncia)
      const syn = await api.gbifSynonyms(id, signal);
      if (syn.length) {
        const m = await api.wikidataByAphia(syn, undefined, this.lang, signal).catch(() => new Map<number, WikiInfo>());
        const hit = syn.map((k) => m.get(k)).find((w) => w?.image) ?? syn.map((k) => m.get(k)).find((w) => w?.name);
        if (hit) wiki = { ...hit, ...Object.fromEntries(Object.entries(wiki).filter(([, v]) => v != null)) };
      }
      if (t !== this.token) return;
    }
    if (wiki.name && wiki.name.toLowerCase() === sci.toLowerCase()) delete wiki.name;
    // the site's own name wins for the well-known animals (it is the one their pages use)
    if (!ownK && wiki.name) setName(wiki.name);

    const frame = h('div', { class: 'hero-frame' });
    const cap = h('figcaption', { text: '' });
    // with the quick photo showing, the large one goes in only once it has loaded (no blank frame in between)
    const show = () => figure.replaceChildren(frame, cap);
    if (wiki.image) {
      if (!quick) show();
      cap.textContent = tx('Photo: Wikimedia Commons');
      loadPhoto(frame, commonsThumbs(wiki.image, 960), tx('Photo of {0}', name.textContent), true, () => { if (quick && t === this.token) show(); });
      shots[0] = { src: [...commonsThumbs(wiki.image, 1280)], credit: tx('Photo: Wikimedia Commons'), alt: name.textContent ?? '' };
      api.commonsCredits([wiki.image]).then((c) => {
        const cr = c.get(wiki.image!);
        if (cr && t === this.token) { cap.replaceChildren(tx('Photo: '), h('a', { text: `${cr.artist}, ${cr.licence}`, attrs: { href: cr.page, ...ext } })); if (shots[0]) { shots[0].credit = `${cr.artist}, ${cr.licence}, Wikimedia Commons`; shots[0].href = cr.page; } }
      });
    } else if (!quick) {
      const p = await api.gbifPhoto(id, signal).catch(() => null);
      if (t !== this.token) return;
      if (p) {
        show();
        loadPhoto(frame, [p.url.replace('/medium.', '/large.'), p.url], tx('Photo of {0}', name.textContent), true);
        cap.replaceChildren(tx('Photo: '), h('a', { text: `${p.credit}, ${p.licence}, iNaturalist`, attrs: { href: p.page, ...ext } }));
        shots[0] = { src: [p.url.replace('/medium.', '/large.'), p.url], credit: `${p.credit}, ${p.licence}, iNaturalist`, href: p.page, alt: name.textContent ?? '' };
      } else figure.hidden = true;
    }

    const title = wiki.article ? articleTitle(wiki.article) : null;
    if (title) {
      api.wikipediaSummary(title, wiki.articleLang ?? 'en').then((s) => {
        if (!s || t !== this.token) return;
        const text = h('p', { class: 'extract clamped', text: s.extract, attrs: { lang: s.lang } });
        const toggle = h('button', { class: 'link-btn', text: tx('Read more') });
        toggle.addEventListener('click', () => { const c = text.classList.toggle('clamped'); toggle.textContent = c ? tx('Read more') : tx('Show less'); });
        about.append(text, h('p', { class: 'fine' }, toggle, tx(' From '), h('a', { text: s.lang === 'en' ? 'Wikipedia' : `Wikipedia (${s.lang})`, attrs: { href: s.url, ...ext } }), ', CC BY-SA 4.0'));
        requestAnimationFrame(() => { if (text.scrollHeight <= text.clientHeight + 2) toggle.remove(); });
      });
    }
  }

  /** Save (in this browser) and copy the link. */
  private speciesActions(box: HTMLElement, id: number, name: string, sci: string) {
    const save = h('button', { class: 'btn small quiet save', attrs: { 'aria-pressed': String(isSaved(id)) } });
    const label = () => { const on = save.getAttribute('aria-pressed') === 'true'; save.textContent = on ? tx('★ Saved') : tx('☆ Save'); };
    label();
    save.addEventListener('click', () => { save.setAttribute('aria-pressed', String(toggleSaved({ id, name, sci }))); label(); });
    const copy = h('button', { class: 'btn small quiet', text: tx('Copy link') });
    copy.addEventListener('click', async () => {
      const ok = await navigator.clipboard?.writeText(location.href).then(() => true, () => false);
      copy.textContent = ok ? tx('Link copied') : location.href;
      setTimeout(() => { copy.textContent = tx('Copy link'); }, 2500);
    });
    box.replaceChildren(save, copy);
  }

  /** More photos: iNaturalist's best-liked ones of the animal itself, else any from GBIF (open licences only); each
   *  opens full screen. */
  private async renderStrip(box: HTMLElement, shots: Shot[], id: number, sci: string, who: string, signal: AbortSignal, t: number) {
    let photos = await api.inatPhotos(sci, 8, signal).catch(() => [] as api.Photo[]);
    if (photos.length < 2) photos = await api.gbifPhotos(id, 8, signal).catch(() => []);
    if (t !== this.token || photos.length < 2) return;
    const base = 1; // shots[0] is the large photo above, which may arrive later
    photos.forEach((p, i) => {
      shots[base + i] = { src: [p.url.replace('/medium.', '/large.'), p.url], credit: `${p.credit}, ${p.licence}, iNaturalist`, href: p.page, alt: who };
      const b = h('button', { class: 'strip-shot', attrs: { 'aria-label': tx('Photo {0} of {1}', i + 1, photos.length) } });
      loadPhoto(b, [p.url.replace('/medium.', '/small.'), p.url], '', false);
      b.addEventListener('click', () => openShot(shots, base + i));
      box.append(h('li', {}, b));
    });
    box.hidden = false;
  }

  /** Opened from a place: when in the year it is recorded there, and how recently. */
  private async renderInArea(box: HTMLElement, id: number, where: api.Where, signal: AbortSignal, t: number) {
    const [m, y] = await Promise.all([api.gbifFacet({ taxonKey: id, ...where }, 'month', 12, signal).catch(() => []), api.gbifFacet({ taxonKey: id, ...where }, 'year', 400, signal).catch(() => [])]);
    if (t !== this.token) return;
    const months = monthsFromFacet(m), n = months.reduce((a, b) => a + b, 0);
    const years = y.map((x) => Number(x.name)).filter((x) => x >= 1758 && x <= new Date().getUTCFullYear());
    if (!n && !years.length) return;
    box.append(h('h3', { text: tx('In this area') }));
    if (years.length) {
      const last = Math.max(...years), recs = y.reduce((a, b) => a + b.count, 0);
      box.append(h('p', { text: tx('{0} here; the latest from {1}.', tn(recs, '{0} record', '{0} records'), last) }));
    }
    if (n >= 12) box.append(monthChart(months, tx('Records here by month')), h('p', { class: 'fine', text: seasonLine(months, tx('Here')) }));
    box.hidden = false;
  }

  /** Its closest relatives on record: others in the genus (or the family), most recorded first, each one click away. */
  private async renderRelatives(box: HTMLElement, sp: api.GbifSpecies, signal: AbortSignal, t: number) {
    const r = await api.gbifRelatives(sp, 8, signal).catch(() => null);
    if (t !== this.token || !r || !r.list.length) return;
    const grid = h('ul', { class: 'mosaic small' });
    box.append(h('h3', { text: r.by === 'genus' ? tx('Relatives in the genus {0}', sp.genus ?? '') : tx('Relatives in the family {0}', sp.family ?? '') }), grid);
    box.hidden = false;
    const group = groupOfKeys(sp.classKey, sp.phylumKey, sp.orderKey, kingdomOfName(sp.kingdom));
    this.fillTiles(t, grid, r.list.map((x) => ({ key: x.key, records: x.records, group })), signal);
  }

  /** From the deep sea to the mountain tops: where along the vertical its records lie. */
  private async renderVertical(box: HTMLElement, id: number, signal: AbortSignal, t: number) {
    const v = await api.gbifVertical(id, signal).catch(() => ({ zones: ZONES.map(() => 0), values: null }));
    if (t !== this.token) return;
    const counts = v.zones;
    const r = verticalRange(counts, v.values);
    if (!r) return;
    const max = Math.max(...counts, 1);
    const where = (v: number) => (v >= 0 ? tx('{0} m above sea level', fmt(v)) : tx('{0} m below the sea surface', fmt(-v)));
    box.append(h('h3', { text: tx('From the deep sea to the mountains') }),
      h('p', { text: tx('Usually between {0} and {1}: the middle half of {2} with a height or a depth.', where(r.from), where(r.to), tn(r.records, '{0} record', '{0} records')) }));
    const col = h('ol', { class: 'column vertical', attrs: { 'aria-label': tx('Records by height and depth') } });
    // only the zones from the highest to the lowest one with records: a land animal gets no column of empty sea rows
    const used = counts.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
    const top = Math.min(...used), bottom = Math.max(...used);
    ZONES.forEach((z, i) => {
      if (i < top || i > bottom) return;
      const usual = r.from < z.to && r.to > z.from;
      col.append(h('li', { class: `${usual ? 'usual ' : ''}${z.param === 'depth' ? 'sea' : 'land'}` },
        h('span', { class: 'band', text: tx(z.en) }),
        h('span', { class: 'bar', attrs: { style: `--w:${(counts[i] / max) * 100}%` } }),
        h('span', { class: 'band-n', text: fmt(counts[i]) })));
    });
    box.append(col, h('p', { class: 'fine', text: tx('Only some records give a height or a depth, and a height is often the ground under a bird in flight.') }));
  }

  /** Body size, lifespan and a sound, from Wikidata. */
  private renderBody(box: HTMLElement, tr: Traits, audio: string | undefined, who: string) {
    const parts: string[] = [];
    if (tr.lengthM) parts.push(tx('up to {0} long', formatLength(tr.lengthM)));
    if (tr.massKg) parts.push(tx('up to {0}', formatMass(tr.massKg)));
    if (tr.lifeYears) parts.push(tx('lives up to {0}', formatLife(tr.lifeYears)));
    if (tr.wingspanM) parts.push(tx('wingspan up to {0}', formatLength(tr.wingspanM)));
    if (!parts.length && !audio) return;
    box.hidden = false;
    box.append(h('h3', { text: tx('Size and voice') }));
    if (parts.length) box.append(h('p', { text: `${capital(parts.join(', '))}.` }));
    if (tr.lengthM && tr.lengthM >= 0.02 && tr.lengthM <= 40) {
      const human = 1.7, max = Math.max(human, tr.lengthM);
      box.append(h('div', { class: 'scale', attrs: { 'aria-hidden': 'true' } },
        h('div', { class: 'scale-row' }, h('span', { class: 'scale-bar animal', attrs: { style: `--w:${(tr.lengthM / max) * 100}%` } }), h('span', { class: 'scale-label', text: who })),
        h('div', { class: 'scale-row' }, h('span', { class: 'scale-bar human', attrs: { style: `--w:${(human / max) * 100}%` } }), h('span', { class: 'scale-label', text: tx('a person, 1.7 m') }))));
    }
    if (audio) {
      const el = h('audio', { attrs: { controls: true, preload: 'none' } });
      for (const s of commonsAudio(audio)) el.append(h('source', { attrs: { src: s.src, type: s.type } }));
      const cap = h('p', { class: 'fine', text: tx('Recording: Wikimedia Commons') });
      box.append(h('div', { class: 'listen' }, el), cap);
      api.commonsCredits([audio]).then((c) => {
        const cr = c.get(audio);
        if (cr) cap.replaceChildren(tx('Recording: '), h('a', { text: `${cr.artist}, ${cr.licence}`, attrs: { href: cr.page, ...ext } }));
      });
    }
    box.append(h('p', { class: 'fine', text: tx('Size and lifespan: the largest values on Wikidata, which may be records rather than typical adults.') }));
  }

  /** Then and now, compare and cite. */
  private renderTools(box: HTMLElement, id: number, sci: string, who: string, signal: AbortSignal, t: number) {
    const shiftBtn = h('button', { class: 'btn small quiet', text: tx('Then and now'), attrs: { 'aria-pressed': 'false' } });
    const cmpBtn = h('button', { class: 'btn small quiet', text: tx('Compare with another species') });
    const YEAR = new Date().getUTCFullYear(), FIRST = 1900;
    const yFrom = h('input', { attrs: { type: 'range', min: FIRST, max: YEAR, value: FIRST, step: 1, 'aria-label': tx('From year') } }) as HTMLInputElement;
    const yTo = h('input', { attrs: { type: 'range', min: FIRST, max: YEAR, value: YEAR, step: 1, 'aria-label': tx('To year') } }) as HTMLInputElement;
    const yText = h('span', { class: 'yr-text' });
    const yCount = h('p', { class: 'fine yr-count' });
    let yTimer = 0, yAsk = 0;
    const years = () => {
      let a = Number(yFrom.value), b = Number(yTo.value);
      if (a > b) [a, b] = [b, a];
      const all = a === FIRST && b === YEAR;
      yText.textContent = all ? tx('All years') : `${a}–${b}`;
      clearTimeout(yTimer);
      yTimer = window.setTimeout(async () => {
        on = false; shiftBtn.setAttribute('aria-pressed', 'false'); out.replaceChildren();
        this.host.showRanges([all ? { key: id, mode: 'all' } : { key: id, mode: 'years', from: a, to: b }]);
        const my = ++yAsk;
        yCount.textContent = all ? '' : tx('Counting…');
        if (all) return;
        const n = await api.gbifCount({ taxonKey: id, year: `${a},${b}` }, signal).catch(() => null);
        if (my === yAsk && t === this.token) yCount.textContent = n == null ? '' : tx('{0} from {1} to {2}.', tn(n, '{0} record', '{0} records'), a, b);
      }, 350);
    };
    yFrom.addEventListener('input', years); yTo.addEventListener('input', years);
    years();
    box.append(h('div', { class: 'year-range' }, h('p', { class: 'yr-title' }, h('span', { text: tx('Records on the globe, by year') }), yText),
      h('div', { class: 'yr-sliders' }, yFrom, yTo), yCount));
    const out = h('div', { class: 'shift-out' });
    box.append(h('div', { class: 'btn-row' }, shiftBtn, cmpBtn), out,
      h('p', { class: 'fine cite', text: tx('Cite: ') + `GBIF.org (${new Date().toISOString().slice(0, 10)}) ${sci}, GBIF Backbone Taxonomy key ${id}, occurrences via https://www.gbif.org/species/${id}` }));
    cmpBtn.addEventListener('click', () => { this.comparingFrom = id; this.host.focusSearch(tx('Compare {0} with…', who)); });
    let on = false;
    shiftBtn.addEventListener('click', async () => {
      on = !on;
      shiftBtn.setAttribute('aria-pressed', String(on));
      if (!on) { this.host.showRanges([{ key: id, mode: 'all' }]); out.replaceChildren(); return; }
      this.host.showRanges([{ key: id, mode: 'then' }, { key: id, mode: 'now' }]);
      out.replaceChildren(
        h('ul', { class: 'legend-dots' }, h('li', {}, h('span', { class: 'dot', attrs: { style: 'background:#b39ddb' } }), tx('before 2000')),
          h('li', {}, h('span', { class: 'dot', attrs: { style: 'background:#f2c94c' } }), tx('since 2000'))),
        h('p', { class: 'fine', text: tx('Loading the counts…') }));
      const [a, b] = await Promise.all([api.gbifCount({ taxonKey: id, year: '1758,1999' }, signal).catch(() => 0), api.gbifCount({ taxonKey: id, year: `2000,${new Date().getUTCFullYear()}` }, signal).catch(() => 0)]);
      if (t !== this.token || !on) return;
      out.lastElementChild!.replaceWith(h('p', { text: tx('{0} records before 2000, {1} since 2000.', fmt(a), fmt(b)) }),
        h('p', { class: 'fine', text: tx('Where people looked changed even more than where species live: phone apps such as iNaturalist and eBird made records since 2000, and above all since 2010, far more common and far more urban. A place that appears only recently was usually first looked at recently.') }));
    });
  }

  /** Two species side by side. */
  async showCompare(a: number, b: number) {
    this.comparingFrom = null;
    const { t, signal } = this.open();
    this.species = null;
    this.place = null;
    this.host.setHash({ sp: a, vs: b });
    this.host.showSquare(null);
    this.host.showRanges([{ key: a, mode: 'a' }, { key: b, mode: 'b' }]);
    const table = h('div', { class: 'compare' }, h('p', { class: 'fine', text: tx('Loading both species…') }));
    this.body.append(h('button', { class: 'back', text: tx('Back to the first species'), on: { click: () => this.showSpecies(a) } }),
      h('h2', { class: 'place-title', text: tx('Side by side') }), table);
    const load = async (id: number) => {
      const [sp, total, red, info, zones] = await Promise.all([
        api.gbifSpecies(id, signal).catch(() => null), api.gbifCount({ taxonKey: id }, signal).catch(() => 0), api.gbifRedList(id, signal),
        api.wikidataByAphia([id], undefined, this.lang, signal).then((m) => m.get(id) ?? {}).catch(() => ({} as WikiInfo)),
        api.gbifVertical(id, signal).catch(() => ({ zones: ZONES.map(() => 0), values: null })),
      ]);
      let wiki: WikiInfo = info;
      if (!wiki.image) {
        // Wikidata may file the species under a synonym's GBIF key (the snow leopard), as on the species page
        const syn = await api.gbifSynonyms(id, signal);
        const m = syn.length ? await api.wikidataByAphia(syn, undefined, this.lang, signal).catch(() => new Map<number, WikiInfo>()) : new Map<number, WikiInfo>();
        const hit = syn.map((k) => m.get(k)).find((w) => w?.image);
        if (hit) wiki = { ...hit, ...Object.fromEntries(Object.entries(wiki).filter(([, v]) => v != null)) };
      }
      return { id, sp, total, red, info: wiki, zones };
    };
    const [A, B] = await Promise.all([load(a), load(b)]);
    if (t !== this.token) return;
    if (!A.sp || !B.sp) { table.replaceChildren(h('p', { class: 'fine', text: tx('One of the species did not load. Try again in a moment.') })); return; }
    const sciOf = (x: typeof A) => x.sp!.canonicalName ?? x.sp!.scientificName;
    const nm = (x: typeof A) => x.info.name ?? (lang === 'en' && x.sp!.vernacularName ? capital(x.sp!.vernacularName) : sciOf(x));
    const vr = (x: typeof A) => { const r = verticalRange(x.zones.zones, x.zones.values); return r ? `${fmt(r.from)} … ${fmt(r.to)} m` : '—'; };
    const photo = (x: typeof A) => {
      const g = groupOfKeys(x.sp!.classKey, x.sp!.phylumKey, x.sp!.orderKey, kingdomOfName(x.sp!.kingdom));
      const f = h('div', { class: `tile-photo g-${g}` }, silhouette(g));
      if (x.info.image) loadPhoto(f, commonsThumbs(x.info.image, 330), '', true);
      return f;
    };
    const row = (k: string, va: string, vb: string) => [h('div', { class: 'ck', text: k }), h('div', { text: va }), h('div', { text: vb })];
    table.replaceChildren(
      h('div', { class: 'ck' }), h('button', { class: 'cmp-head a', on: { click: () => this.showSpecies(a) } }, photo(A), h('strong', { text: nm(A) }), h('span', { class: 'latin', text: sciOf(A) })),
      h('button', { class: 'cmp-head b', on: { click: () => this.showSpecies(b) } }, photo(B), h('strong', { text: nm(B) }), h('span', { class: 'latin', text: sciOf(B) })),
      ...row(tx('Kind'), GROUP_LABEL[groupOfKeys(A.sp.classKey, A.sp.phylumKey, A.sp.orderKey, kingdomOfName(A.sp.kingdom))], GROUP_LABEL[groupOfKeys(B.sp.classKey, B.sp.phylumKey, B.sp.orderKey, kingdomOfName(B.sp.kingdom))]),
      ...row(tx('Red List'), A.red ? IUCN_LABEL[A.red] ?? '—' : '—', B.red ? IUCN_LABEL[B.red] ?? '—' : '—'),
      ...row(tx('Records'), fmt(A.total), fmt(B.total)),
      ...row(tx('Usually at'), vr(A), vr(B)));
    this.body.append(h('ul', { class: 'legend-dots' }, h('li', {}, h('span', { class: 'dot', attrs: { style: 'background:#f2c94c' } }), nm(A)),
      h('li', {}, h('span', { class: 'dot', attrs: { style: 'background:#8ecbff' } }), nm(B))),
      h('p', { class: 'fine', text: tx('Heights are above sea level, depths below it (negative).') }));

    // where both are recorded: GBIF's density squares read as presence on one grid, the shared cells drawn white
    const both = h('section', { class: 'overlap-box' }, h('h3', { text: tx('Where both are recorded') }), h('p', { class: 'fine', text: tx('Measuring…') }));
    this.body.append(both);
    const [ca, cb] = await Promise.all([api.presenceCells(a, signal).catch(() => null), api.presenceCells(b, signal).catch(() => null)]);
    if (t !== this.token) return;
    if (!ca || !cb) { both.lastElementChild!.textContent = tx('The range maps did not load; try again in a moment.'); return; }
    const o = rangeOverlap(ca, cb);
    const keyOf = (c: { bbox: BBox }) => `${c.bbox.west.toFixed(3)},${c.bbox.south.toFixed(3)}`;
    const inB = new Set(cb.map(keyOf));
    const sharedCells = ca.filter((c) => inB.has(keyOf(c)));
    this.host.showOverlap({ type: 'FeatureCollection', features: sharedCells.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[c.bbox.west, c.bbox.south], [c.bbox.east, c.bbox.south], [c.bbox.east, c.bbox.north], [c.bbox.west, c.bbox.north], [c.bbox.west, c.bbox.south]]] } })) });
    const km = (x: number) => (x >= 1e6 ? tx('{0} million km²', (x / 1e6).toFixed(1)) : `${fmt(Math.round(x / 1000) * 1000)} km²`);
    const bar = (v: number, cls: string) => h('span', { class: `ov-bar ${cls}`, attrs: { style: `--w:${Math.max(1, (100 * v) / Math.max(o.aKm2, o.bKm2, 1)).toFixed(1)}%` } });
    both.replaceChildren(both.firstElementChild!,
      h('ul', { class: 'ov-rows' },
        h('li', {}, h('span', { text: nm(A) }), bar(o.aKm2, 'a'), h('b', { text: km(o.aKm2) })),
        h('li', {}, h('span', { text: nm(B) }), bar(o.bKm2, 'b'), h('b', { text: km(o.bKm2) })),
        h('li', {}, h('span', { text: tx('Both') }), bar(o.sharedKm2, 'both'), h('b', { text: km(o.sharedKm2) }))),
      h('p', { text: o.sharedKm2
        ? tx('They share {0} % of the ground either has been recorded on (white on the globe).', Math.round(o.jaccard * 100))
        : tx('No ground where both have been recorded.') }),
      h('p', { class: 'fine', text: tx('Cells of about 156 km at the equator (smaller towards the poles) where at least one record falls; a record in a cell does not mean the whole cell is used. Overlap of records, not of true ranges.') }));
  }
}

export { THREATENED };

/** Open the viewer at slot i of a list whose first slot (the large photo) may still be empty. */
function openShot(shots: Shot[], i: number) {
  const list = shots.filter(Boolean);
  void import('./lightbox').then((m) => m.openLightbox(list, shots[0] ? i : i - 1));
}

/** Kinds of animal recorded too patchily for a richness estimate (see surveyBox). */
const UNDERSAMPLED = new Set<GroupId>(['insects', 'spiders', 'crustaceans', 'molluscs', 'worms', 'corals', 'echinoderms', 'mosses', 'algae']);
