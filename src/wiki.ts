// Parsing Wikidata answers into what a species card needs. Pure (test/misc.test.ts).
import { md5 } from './md5.ts';

/** article: a Wikipedia URL, in the reader's language when one exists (articleLang says which). */
export interface WikiInfo { name?: string; image?: string; article?: string; articleLang?: string; sci?: string }

/** File name from a Commons Special:FilePath URL ("Whale shark Georgia aquarium.jpg"). */
export function commonsFile(url: string): string | null {
  const m = /Special:FilePath\/(.+)$/.exec(url);
  if (!m) return null;
  try { return decodeURIComponent(m[1]).replace(/_/g, ' '); } catch { return null; }
}

/** Widths Wikimedia pre-renders and caches; any other width is scaled on demand (slow, and throttled with HTTP 429). */
export const STANDARD_WIDTHS = [120, 250, 330, 500, 960, 1280];
export function standardWidth(w: number): number {
  return STANDARD_WIDTHS.find((s) => s >= w) ?? STANDARD_WIDTHS[STANDARD_WIDTHS.length - 1];
}

/** Candidate URLs for a Commons thumbnail, fastest first:
 *  1. the CDN path on upload.wikimedia.org (no redirect; keyed by the MD5 of the file name),
 *  2. Special:FilePath on commons.wikimedia.org (a redirect through the app servers; also copes with files smaller
 *     than the width, where the CDN path fails). */
export function commonsThumbs(file: string, width: number): string[] {
  const w = standardWidth(width);
  const name = file.replace(/ /g, '_').replace(/^./, (c) => c.toUpperCase());
  const fallback = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(name)}?width=${w}`;
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  let thumb: string;
  if (ext === 'svg') thumb = `${w}px-${name}.png`;
  else if (ext === 'tif' || ext === 'tiff') thumb = `lossy-page1-${w}px-${name}.jpg`;
  else if (ext === 'pdf' || ext === 'djvu') thumb = `page1-${w}px-${name}.jpg`;
  else if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) thumb = `${w}px-${name}`;
  else return [fallback];
  const hash = md5(name);
  return [`https://upload.wikimedia.org/wikipedia/commons/thumb/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(name)}/${encodeURIComponent(thumb)}`, fallback];
}
export const commonsThumb = (file: string, width: number) => commonsThumbs(file, width)[0];

/** Wikipedia title from an article URL. */
export function articleTitle(url: string): string | null {
  const m = /\/wiki\/(.+)$/.exec(url);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = cur;
  }
  return prev[b.length];
}
/** An "Uzbek" Wikidata label that is the Latin name, spelt out or barely changed ("Viburnum opulus", "Cucurbita
 *  maksima"): 155 of the 378 plant labels and 11 of the 471 animal ones (2026-11-29). Not a name a reader knows. */
export function latinLike(label: string, sci: string): boolean {
  const a = label.toLowerCase().replace(/×/g, ' ').split(/\s+/).filter(Boolean).join(' '), b = sci.toLowerCase();
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length) >= 0.65;
}
/** A readable name: the label in the reader's language, then their common name, then the English label (usually
 *  matches Wikipedia: "long-finned pilot whale"), then an English common name; never the scientific name itself
 *  (Wikidata often labels taxa with it). */
export function pickName(b: Record<string, { value: string } | undefined>, scientific?: string, lang = 'en'): string | undefined {
  const sci = scientific?.trim().toLowerCase();
  // the English Wikipedia title before the English common names: those are a random SAMPLE of several ("Common tiger
  // wanderer" for the monarch, whose English label is only its scientific name)
  const title = b.articleEn?.value ? decodeURIComponent(b.articleEn.value.split('/wiki/')[1] ?? '').replace(/_/g, ' ').replace(/\s*\([^)]*\)\s*$/, '') : undefined;
  // in English the reader's own common name is that same random sample, so it waits behind the title too
  const tt = title ? { value: title } : undefined;
  const order = lang === 'en' ? [b.label, b.labelEn, tt, b.common, b.commonEn] : [b.label, b.common, b.labelEn, tt, b.commonEn];
  for (const v0 of order.map((x) => x?.value)) {
    const v = v0?.trim();
    // skip catalogue entries that are not names ("Species code: Hs", seen on Halophila stipulacea)
    if (v && v.toLowerCase() !== sci && !(sci && latinLike(v, sci)) && !/:|\bcode\b/i.test(v)) return v.charAt(0).toUpperCase() + v.slice(1);
  }
  return undefined;
}

export function parseWikidata(bindings: Record<string, { value: string } | undefined>[], sciById?: Map<number, string>, lang = 'en'): Map<number, WikiInfo> {
  const out = new Map<number, WikiInfo>();
  for (const b of bindings) {
    const id = Number(b.aphia?.value);
    if (!Number.isInteger(id) || id <= 0) continue;
    const image = b.image ? commonsFile(b.image.value) ?? undefined : undefined;
    const article = b.article?.value ?? b.articleEn?.value;
    const articleLang = b.article?.value ? lang : b.articleEn?.value ? 'en' : undefined;
    const sci = b.sci?.value;
    out.set(id, { name: pickName(b, sciById?.get(id) ?? sci, lang), image, article, articleLang, sci });
  }
  return out;
}

/** Playable URLs for a Commons sound file: an MP3 transcode first (Safari cannot play Ogg), then the original. */
export function commonsAudio(file: string): { src: string; type: string }[] {
  const name = file.replace(/ /g, '_').replace(/^./, (c) => c.toUpperCase());
  const hash = md5(name);
  const original = { src: `https://upload.wikimedia.org/wikipedia/commons/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(name)}`, type: /\.mp3$/i.test(name) ? 'audio/mpeg' : /\.wav$/i.test(name) ? 'audio/wav' : /\.flac$/i.test(name) ? 'audio/flac' : 'audio/ogg' };
  if (/\.mp3$/i.test(name)) return [original];
  return [{ src: `https://upload.wikimedia.org/wikipedia/commons/transcoded/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(name)}/${encodeURIComponent(name)}.mp3`, type: 'audio/mpeg' }, original];
}

/** One taxon of the site's own index (public data/taxa/<shard>.json, cut from data/names/taxa.tsv by pages/build.ts):
 *  scientific name, Commons photo, English name, Uzbek name, English and Uzbek Wikipedia titles. 0 = none; in a title,
 *  1 = the scientific name and 2 = the English name. Trailing zeros are left out. */
export type TaxonRow = [sci: string, image?: string | 0, name?: string | 0, uz?: string | 0, en?: string | 0 | 1 | 2, uzTitle?: string | 0 | 1 | 2];
/** About 190 taxa (3 kB on the wire) per file; Cloudflare Pages takes at most 20,000 files. */
export const TAXON_SHARDS = 2048;
export const taxonShard = (key: number) => key % TAXON_SHARDS;

/** A row of taxa.tsv (columns as in scripts/fetch_taxa_index.py, "=" for a title that is the scientific name). */
export function taxonRow(cols: string[]): TaxonRow {
  const [, sci, image, labelEn, labelUz, titleEn, titleUz, commonEn] = cols;
  const v = (x?: string) => (x ? { value: x } : undefined);
  const title = titleEn === '=' ? sci : titleEn;
  const name = pickName({ labelEn: v(labelEn), articleEn: title ? { value: `/wiki/${encodeURIComponent(title)}` } : undefined, commonEn: v(commonEn) }, sci);
  const uz = pickName({ label: v(labelUz) }, sci, 'uz');
  const t = (x?: string): string | 0 | 1 | 2 => (!x ? 0 : x === '=' ? 1 : x === name ? 2 : x);
  const row: (string | number)[] = [sci, image || 0, name ?? 0, uz ?? 0, t(titleEn), t(titleUz)];
  while (row.at(-1) === 0) row.pop();
  return row as unknown as TaxonRow;
}

export function taxonInfo(row: TaxonRow, lang: string): WikiInfo {
  const [sci, image, name, uz, en, uzT] = row;
  const url = (l: string, x: string | 0 | 1 | 2 | undefined) => {
    const title = x === 1 ? sci : x === 2 ? name : x;
    return title ? `https://${l}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` : undefined;
  };
  const own = lang === 'uz' ? url('uz', uzT) : undefined, article = own ?? url('en', en);
  return { sci, image: image || undefined, name: (lang === 'uz' && uz) || name || undefined, article, articleLang: own ? 'uz' : article ? 'en' : undefined };
}
