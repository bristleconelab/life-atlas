// Quiz: "Who has been recorded here?" The globe flies to a well-known place; one of four animals has been recorded in
// the square around it, the other three come from the other quiz places and GBIF confirms they never were. Photos and
// names come from the site's own index (data/known.json), so a round needs two or three GBIF requests and no Wikidata.
import * as api from './api';
import { h, fmt, loadPhoto } from './dom';
import { bboxToWkt, geohash, geohashBounds, type BBox } from './geo';
import { t } from './i18n';

/** Places people have heard of, on land and at sea, spread over the continents and climates. */
export const QUIZ_PLACES: { name: string; lat: number; lon: number }[] = [
  { name: 'Serengeti', lat: -2.33, lon: 34.83 },
  { name: 'Kruger National Park', lat: -24.0, lon: 31.5 },
  { name: 'The Amazon near Manaus', lat: -3.1, lon: -60.0 },
  { name: 'The Pantanal', lat: -16.6, lon: -56.7 },
  { name: 'Yellowstone', lat: 44.6, lon: -110.5 },
  { name: 'The Scottish Highlands', lat: 57.1, lon: -4.7 },
  { name: 'Borneo, Sabah', lat: 5.0, lon: 117.8 },
  { name: 'Ranthambore, India', lat: 26.0, lon: 76.5 },
  { name: 'Great Barrier Reef', lat: -16.5, lon: 146.2 },
  { name: 'Galápagos Islands', lat: -0.6, lon: -90.4 },
  { name: 'Antarctic Peninsula', lat: -64.8, lon: -63.5 },
  { name: 'Monterey Bay, California', lat: 36.8, lon: -122.0 },
  { name: 'Tasmania', lat: -42.0, lon: 146.5 },
  { name: 'Hokkaido', lat: 43.4, lon: 142.8 },
];
const ROUNDS = 8;

export interface QuizHost { flyTo(lon: number, lat: number, zoom: number): void; showSquare(b: BBox | null): void; closePanel(): void }

interface Candidate { id: number; sci: string; name: string; records: number }
interface PlaceData { place: (typeof QUIZ_PLACES)[number]; box: BBox; wkt: string; ids: Set<number>; photo: Candidate[] }

/** Pick k distinct items at random. */
export function sample<T>(list: T[], k: number, rnd = Math.random): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, k);
}

/** One round: the answer from the place's best-recorded animals, decoys from other places not in its list. */
export function buildRound(here: PlaceData, others: PlaceData[], rnd = Math.random): { answer: Candidate; decoys: Candidate[] } | null {
  if (!here.photo.length) return null;
  const answer = sample(here.photo.slice(0, 25), 1, rnd)[0];
  const pool = others.flatMap((o) => o.photo.slice(0, 25)).filter((c) => !here.ids.has(c.id) && c.id !== answer.id);
  const uniq = [...new Map(pool.map((c) => [c.id, c])).values()];
  if (uniq.length < 3) return null;
  return { answer, decoys: sample(uniq, 6, rnd) };
}

export function initQuiz(dialog: HTMLDialogElement, host: QuizHost) {
  const cache = new Map<string, Promise<PlaceData>>();
  const base = import.meta.env.BASE_URL;

  const load = (p: (typeof QUIZ_PLACES)[number]) => {
    const key = `${api.currentKingdom()}:${p.name}`; // the area lists follow the Animals | Plants switch
    if (!cache.has(key)) cache.set(key, (async () => {
      const box = geohashBounds(geohash(p.lon, p.lat, 3));
      const wkt = bboxToWkt(box);
      const [facet, own] = await Promise.all([api.gbifFacet({ geometry: wkt }, 'speciesKey', 1000), api.knownIndex(base)]);
      const photo: Candidate[] = facet.flatMap((x) => {
        const k = own[Number(x.name)];
        return k?.[3] ? [{ id: Number(x.name), sci: k[2], name: k[0], records: x.count }] : []; // own photo only
      });
      return { place: p, box, wkt, ids: new Set(facet.map((x) => Number(x.name))), photo };
    })());
    return cache.get(key)!;
  };

  const body = h('div', { class: 'quiz-body' });
  dialog.append(h('button', { class: 'about-close', text: '×', attrs: { 'aria-label': t('Close the quiz') }, on: { click: () => dialog.close() } }), body);
  dialog.addEventListener('close', () => host.showSquare(null));
  // round: questions asked; at: the next place in order (a place with too few photographed species is skipped, not
  // counted as a question: the Antarctic Peninsula has hardly any plants)
  let score = 0, round = 0, at = 0, order: (typeof QUIZ_PLACES)[number][] = [];

  const finish = () => {
    host.showSquare(null);
    body.replaceChildren(
      h('h2', { text: t('Quiz finished') }),
      h('p', { class: 'quiz-score', text: t('{0} of {1} right', score, round) }),
      h('p', { text: t('Every answer came from real records in GBIF. Click anywhere on the globe to see the whole list of a place.') }),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn small', text: t('Play again'), on: { click: start } })));
  };

  const ask = async () => {
    if (round >= ROUNDS || at >= order.length) { finish(); return; }
    const p = order[at];
    const skip = () => { at++; ask(); };
    body.replaceChildren(h('p', { class: 'fine', text: t('Question {0} of {1}: loading…', round + 1, ROUNDS) }));
    host.flyTo(p.lon, p.lat, 4);
    try {
      const others = QUIZ_PLACES.filter((x) => x !== p);
      const [here, ...rest] = await Promise.all([load(p), ...sample(others, 3).map(load)]);
      if (!dialog.open) return;
      host.showSquare(here.box);
      const r = buildRound(here, rest);
      if (!r) { skip(); return; }
      // the decoys are outside the place's top 1,000 species; GBIF confirms they have no record there at all
      const checked: Candidate[] = [];
      for (const d of r.decoys) {
        if (checked.length === 3) break;
        const n = await api.gbifCount({ geometry: here.wkt, taxonKey: d.id }).catch(() => -1);
        if (n === 0) checked.push(d);
      }
      if (!dialog.open) return;
      if (checked.length < 3) { skip(); return; }
      const choices = sample([r.answer, ...checked], 4);
      const grid = h('ul', { class: 'quiz-grid' });
      const note = h('p', { class: 'quiz-note', attrs: { 'aria-live': 'polite' } });
      const next = h('button', { class: 'btn small', text: round + 1 >= ROUNDS ? t('See the score') : t('Next question'), attrs: { hidden: true } });
      next.addEventListener('click', () => { round++; at++; ask(); });
      for (const c of choices) {
        const frame = h('div', { class: 'tile-photo' });
        loadPhoto(frame, [`${base}data/photos/${c.id}.webp`], '', true);
        const b = h('button', { class: 'quiz-choice' }, frame, h('span', { class: 'tile-name', text: c.name }), h('span', { class: 'latin', text: c.sci }));
        b.addEventListener('click', () => {
          if (grid.dataset.done) return;
          grid.dataset.done = '1';
          const right = c.id === r.answer.id;
          if (right) score++;
          grid.querySelectorAll<HTMLButtonElement>('.quiz-choice').forEach((x, i) => {
            x.disabled = true;
            x.classList.add(choices[i].id === r.answer.id ? 'right' : x === b ? 'wrong' : 'other');
          });
          note.textContent = right
            ? t('Yes. {0} has {1} records in this square. The other three have never been recorded here.', r.answer.name, fmt(r.answer.records))
            : t('Not this one: it has never been recorded here. The answer is {0}, with {1} records in this square.', r.answer.name, fmt(r.answer.records));
          next.hidden = false;
          next.focus();
        });
        grid.append(h('li', {}, b));
      }
      body.replaceChildren(
        h('p', { class: 'fine', text: t('Question {0} of {1}, score {2}', round + 1, ROUNDS, score) }),
        h('h2', { text: t('Who has been recorded here: {0}?', t(p.name)) }),
        grid, note, h('div', { class: 'btn-row' }, next));
    } catch {
      body.replaceChildren(h('p', { text: t('The species lists did not load. Check the connection and try again.') }),
        h('button', { class: 'btn small', text: t('Try again'), on: { click: ask } }));
    }
  };

  function start() { score = 0; round = 0; at = 0; order = sample(QUIZ_PLACES, QUIZ_PLACES.length); ask(); }

  return { open: () => { start(); } };
}
