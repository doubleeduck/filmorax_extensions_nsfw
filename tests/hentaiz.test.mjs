import test from 'node:test';
import assert from 'node:assert/strict';
import createSource from '../sources/hentaiz/src/index.mjs';
import manifest from '../sources/hentaiz/manifest.json' with { type: 'json' };

const baseUrl = 'https://hentaiz.org';
const article = baseUrl + '/42-example.html';
const videos = 'https://videos.hentaiz.org/uploads/videos/';
const original = baseUrl + '/uploads/videos/original.mp4';
const card = {
  url: '/42-example.html',
  title: 'Пример / Fixture',
  image: 'https://hentaiiz.org/uploads/poster.jpg',
};
const player = {
  translator: [
    { title: '1 серия', file: `[720p]${videos}dub-1.mp4,[1080p]${videos}dub-1-hd.mp4` },
    { title: '3 серия', file: `[720p]${videos}dub-3.mp4` },
  ],
  subtitles: [{ title: '2 серия', file: `[720p]${videos}sub-2.mp4` }],
  original: [
    { title: '1 серия', file: original },
    { title: '2 серия', file: 'https://videos.hentaiz.org.example/uploads/ad.mp4' },
  ],
};

function fixture(data = player) {
  const calls = [];
  const source = createSource({
    baseUrl,
    http: {
      request: async ({ url }) => {
        const address = new URL(url);
        calls.push(address);
        return address.searchParams.has('newsid')
          ? {
              url: article,
              body: `<script>const allData = ${JSON.stringify(data)};</script>`,
            }
          : { url, body: '<main></main>' };
      },
    },
    html: {
      extract: async (_body, query, page) => {
        const address = new URL(page);
        if (query.selector)
          return [
            { url: '/xfsearch/year/2025/', label: '2025' },
            { url: '/tags/example/', label: 'Example genre' },
            { url: 'https://example.net/tags/foreigner/', label: 'Untrusted' },
          ];
        if (query.fields.related)
          return {
            title: 'Fixture',
            poster: '/uploads/poster.jpg',
            description: 'Synopsis',
            years: [{ url: '/xfsearch/year/2025/' }],
            tags: [{ url: '/tags/example/', label: 'Example genre' }],
            related: [card, { ...card, url: '/43-related.html' }],
          };
        const isSearch = address.searchParams.get('do') === 'search';
        return {
          cards: [card, card, { ...card, url: 'https://example.net/44-ad.html' }],
          next: isSearch ? '#' : '/tags/example/page/3/',
          nextAction: isSearch ? 'javascript:list_submit(3); return(false)' : '',
        };
      },
    },
  });
  return { source, calls };
}

test('HentaiZ registers an NSFW only anime source with the observed media hosts', () => {
  const [definition] = manifest.sources;
  assert.equal(definition.id, 'hentaiz');
  assert.equal(definition.isNsfw, true);
  assert.equal(definition.category, 'anime');
  assert.deepEqual(manifest.permissions, ['http', 'html']);
  assert.ok(definition.network.streamOrigins.includes('https://videos.hentaiz.org'));
  assert.deepEqual(manifest.resolvers[0].schemes, ['hentaiz']);
});

test('HentaiZ filters the catalogue and paginates DLE search without executing navigation code', async () => {
  const { source, calls } = fixture();
  const [section] = await source.getFilters();
  assert.equal(section.isAvailableWithSearchTerm, false);
  assert.ok(section.options.some((option) => option.value === '/xfsearch/year/2025/'));
  assert.ok(section.options.some((option) => option.value === '/tags/example/'));
  assert.ok(!section.options.some((option) => option.label === 'Untrusted'));
  const catalogue = await source.search({ page: 2, selectedFilters: { path: ['/tags/example/'] } });
  assert.equal(calls.at(-1).pathname, '/tags/example/page/2/');
  assert.equal(catalogue.hasMore, true);
  assert.deepEqual(
    catalogue.items.map((row) => row.id),
    ['hentaiz-42'],
  );
  assert.equal(catalogue.items[0].posterUrl, 'https://hentaiiz.org/uploads/poster.jpg');
  assert.equal(catalogue.items[0].originalTitle, 'Fixture');
  const result = await source.search({
    page: 2,
    searchTerm: 'An example + &',
    selectedFilters: { path: ['/anime/'] },
  });
  const requested = calls.at(-1);
  assert.equal(requested.pathname, '/index.php');
  assert.equal(requested.searchParams.get('story'), 'An example + &');
  assert.equal(requested.searchParams.get('search_start'), '2');
  assert.equal(result.hasMore, true);
  await source.search({ selectedFilters: { path: ['https://example.net/anime/'] } });
  assert.equal(calls.at(-1).href, baseUrl + '/');
});

test('HentaiZ preserves episode numbers by track and resolves only the requested episode', async () => {
  const { source, calls } = fixture();
  const details = await source.loadDetails({ itemId: 'hentaiz-42' });
  assert.equal(details.webUrl, article);
  assert.equal(details.year, 2025);
  assert.equal(details.metadata[0].filterValue, '/tags/example/');
  assert.deepEqual(
    details.relatedItems.map((row) => row.id),
    ['hentaiz-43'],
  );
  assert.deepEqual(
    details.playbackGroups.map((group) => group.episodes.map((row) => row.number)),
    [['1', '3'], ['2'], ['1']],
  );
  assert.equal(calls.at(-1).searchParams.get('newsid'), '42');
  const [dub, subtitles, raw] = details.playbackGroups;
  const stream = await source.resolveStream({ url: dub.episodes[0].url });
  assert.deepEqual(
    stream.variants.map(({ quality }) => quality),
    ['720', '1080'],
  );
  assert.equal(stream.variants[0].headers.Referer, article);
  assert.equal(
    (await source.resolveStream({ url: dub.episodes[1].url })).variants[0].url,
    videos + 'dub-3.mp4',
  );
  assert.equal(
    (await source.resolveStream({ url: subtitles.episodes[0].url })).variants[0].url,
    videos + 'sub-2.mp4',
  );
  assert.equal(
    (await source.resolveStream({ url: raw.episodes[0].url })).variants[0].url,
    original,
  );
  await assert.rejects(
    source.resolveStream({ url: raw.episodes[0].url.replace('number=1', 'number=2') }),
    { code: 'stream_unavailable' },
  );
  const before = calls.length;
  await assert.rejects(source.resolveStream({ url: 'https://example.net/42-example.html' }));
  assert.equal(calls.length, before);
});
