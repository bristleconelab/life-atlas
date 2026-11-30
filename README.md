<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/life-atlas-logo-dark.svg">
  <img src="public/brand/life-atlas-logo-light.svg" alt="Life Atlas" height="72">
</picture>

**Click anywhere on Earth and see which animals and plants live there, and where nobody has looked yet.**

[**life.bristleconelab.org**](https://life.bristleconelab.org)

<a href="https://github.com/bristleconelab"><picture><source media="(prefers-color-scheme: dark)" srcset="public/brand/bristleconelab-mark-light-128.png"><img src="public/brand/bristleconelab-mark-dark-128.png" alt="" width="24" height="24" align="absmiddle"></picture></a>&nbsp; powered by [**bristlecone lab**](https://github.com/bristleconelab)

</div>

![Kenya: 8,968 animal species recorded inside its borders, and how well each kind of animal is known](docs/img/kenya-area.jpg)

An open atlas of animal and plant life on a 3D globe, built on [GBIF](https://www.gbif.org) and [Wikidata](https://www.wikidata.org).

- **Animals and plants.** One switch under the search box: mammals, birds, fish and insects, or trees, flowers,
  grasses, ferns, mosses and seaweeds, each with photos, names and the same tools.
- **Who lives here.** Click a spot to list the animals or plants recorded around it: a 40 or 150 km square, the district,
  province or country it lies in, a protected area, or an area you draw. Photos and everyday names, filtered by kind,
  by threatened status, or by **mostly found here** (at least half of the species' records worldwide come from it).
- **How well is it known.** For each kind of animal, the species recorded and a Chao1 lower bound for how many live
  there, with a 95 % interval and the sample coverage, and when someone last looked. The Serengeti: 700 bird species
  recorded of at least 767 (736–827); spiders too patchily recorded to judge.
- **Any animal or plant.** Search by everyday name in any language Wikidata knows, or by scientific name: where it has been
  recorded (any range of years), its Red List status, photos of the animal itself, how high or deep it lives, when in
  the year it is seen, size, lifespan, voice, its closest relatives, and real GPS journeys of tagged animals (113 species).
- **Where people have looked.** All ~2.8 billion animal records in GBIF on one globe, or where nobody has recorded an
  animal for ten years.
- **Compare, save and share.** Two species side by side with the ground they share, a CSV of any list, animals saved
  in your browser and a link for every place, area and species. English and Uzbek; another language is one file of
  translations (`src/locales/`).
- **Tour and quiz.** A 15-stop tour that uses each tool in front of you, from "mostly found here" to the baobab's
  relatives, and a quiz on which animal or plant has really been recorded at a famous place.
- **A page for each of 2,998 animals, 2,980 plants and 250 countries and territories.** [The best-known animals](https://life.bristleconelab.org/animals/)
  and [plants](https://life.bristleconelab.org/plants/) (photo, summary, Red List, a map of records, the countries they are recorded in) and
  [animals by country](https://life.bristleconelab.org/places/), plain pages that search engines read, each opening into the globe.

| Any animal: where it has been recorded | A protected area: Serengeti National Park |
|---|---|
| ![Atlantic puffin: records across the North Atlantic, photos, Red List status and summary](docs/img/species-page.jpg) | ![Serengeti National Park outlined: 1,581 species recorded inside it](docs/img/serengeti-park.jpg) |
| **[Real journeys of tagged animals](https://life.bristleconelab.org/#sp=5229230)** | **[Animals by country](https://life.bristleconelab.org/places/kenya/)** |
| ![Nine tagged Arctic terns, each flying about 100,000 km between Greenland and Antarctica](docs/img/tern-journeys.jpg) | ![Kenya: mammals recorded there, with photos and record counts](docs/img/country-page-v2.jpg) |

## Data

Records, lists and maps are fetched live by the browser from open services; names and photos of 395,000 taxa come with
the site (refreshed monthly), so a list does not wait for Wikidata. The site has no server or cookies.

| What | Source | Licence |
|---|---|---|
| Animal records, lists, maps, heights, depths, dates | [GBIF](https://www.gbif.org) occurrence search and map API | per dataset: CC0, CC BY, CC BY-NC |
| Names and classification | GBIF Backbone Taxonomy | CC BY 4.0 |
| Photos, names in your language, size, lifespan, sounds | [Wikidata](https://www.wikidata.org) via [QLever](https://qlever.dev), Wikimedia Commons, [iNaturalist](https://www.inaturalist.org) (open licences only) | CC0 / each file's licence |
| Summaries | Wikipedia | CC BY-SA 4.0 |
| Red List status | IUCN, through GBIF | |
| Places, borders, protected areas | GBIF geocoder (GADM), OpenStreetMap (Photon, Nominatim, OpenFreeMap), Marine Regions | ODbL, CC BY 4.0 |
| Sea migrations | [MiCO](https://doi.org/10.1038/s41467-025-59271-7), Bentley et al. 2025 | CC0 |
| Imagery | NASA Blue Marble (GIBS), Sentinel-2 cloudless 2016 by EOX | public domain, CC BY 4.0 |

A species list records what was found, not a census: birds are recorded millions of times a year, most insects never,
so a short list usually means few people looked. Fossils and zoo animals are left out; country lists count only
sightings in the wild. GBIF coarsens the positions of species at risk from poachers.

## Related

[Ocean Life Atlas](https://oceanlife.bristleconelab.org): the sea in depth, with tag tracks ·
[Seafloor Atlas](https://seaflooratlas.org): the ocean floor

Code: [MIT](LICENSE). Data: see the licences above.
