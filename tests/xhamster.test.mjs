import test from 'node:test';
import assert from 'node:assert/strict';
import { decipherUrl, decodeEnvelope } from '../sources/xhamster/src/decipher.mjs';
import createSource, { nativeVariants, sitePath } from '../sources/xhamster/src/index.mjs';

const thumb = (id) => ({
  videoType: 'video',
  pageURL: '/videos/sample-' + id,
  title: 'Sample ' + id,
  thumbURL: 'https://thumb.xhcdn.com/' + id + '.jpg',
  duration: 125,
});
function catalogFixture(initial, extract = () => assert.fail('Unexpected HTML fallback')) {
  return createSource({
    baseUrl: 'https://xhamster.com',
    settings: { network: async () => ({}) },
    http: {
      request: async () => ({
        body: '<script>window.initials = ' + JSON.stringify(initial) + ';</script>',
      }),
    },
    html: { extract },
  });
}

test('xHamster uses all mobile video rows and does not count ad slots as missing videos', async () => {
  const rows = Array.from({ length: 46 }, (_, i) => thumb(i));
  const source = catalogFixture({
    perPage: 48,
    layoutPage: { videoListProps: { videoThumbProps: rows, statistics: { page: 1 } } },
  });
  const first = await source.search();
  assert.equal(first.items.length, 46);
  assert.equal(first.items[45].subtitle, '2:05');
  assert.equal(first.items[45].posterUrl, rows[45].thumbURL);
  assert.equal(first.hasMore, true);
  assert.deepEqual(await source.search({ page: 2 }), { items: [], hasMore: false });
});

test('xHamster search honours the published last page, skips paid entries and rejects foreign links', async () => {
  const rows = [
    thumb(1),
    thumb(1),
    { ...thumb(2), isPaid: true },
    { ...thumb(3), videoType: 'premium' },
    { ...thumb(4), cover: 'plug' },
    { ...thumb(5), pageURL: 'https://example.org/videos/sample-5' },
    { ...thumb(6), thumbURL: 'https://[', imageURL: 'https://a.xhcdn.com/test.jpg' },
  ];
  const source = catalogFixture({
    searchResult: { videoThumbProps: rows },
    pagination: { active: 2, maxPages: 2 },
  });
  const result = await source.search({ page: 2, searchTerm: 'sample' });
  assert.equal(result.hasMore, false);
  assert.deepEqual(
    result.items.map((v) => v.title),
    ['Sample 1', 'Sample 6'],
  );
  assert.equal(result.items[1].posterUrl, 'https://a.xhcdn.com/test.jpg');
  const empty = catalogFixture({ searchResult: { videoThumbProps: [] } });
  assert.deepEqual(await empty.search({ searchTerm: 'none' }), { items: [], hasMore: false });
});

test('xHamster related videos share catalogue IDs and legacy pages still use links', async () => {
  const source = catalogFixture(
    {
      videoPageComponent: {
        relatedVideos: {
          videoTabInitialData: {
            videoListProps: { videoThumbProps: [thumb(1), thumb(2)] },
          },
        },
      },
    },
    async () => ({ heading: 'Sample 1' }),
  );
  const legacy = catalogFixture({}, async () => [
    { url: '/videos/sample-1' },
    { url: '/videos/sample-2' },
  ]);
  const { items } = await legacy.search();
  const detail = await source.loadDetails({ itemId: items[0].id });
  assert.deepEqual(
    detail.relatedItems.map((v) => v.id),
    [items[1].id],
  );
});
test('xHamster decrypts current native URL and keeps H264 HLS without duplicate codecs or blocked MP4', () => {
  const vector =
    '072fe2213e3f660483e05f517428b6f1769655d44a99ad0278debdce882098ea5311b7a57baa269c20431265a27525f6b034abf78f9559fa478bbc560e6a34541978f24555c4b81cee8e1ee397ac74e434aba42f5be47a98bbd125345700ec7b439449f10c973a46ffd490c0b670ae4d546abdd4ad4cf785e224cccadcce3aaf20b762bd6e4929b471c1e43e4c388ff33b2de83de5a3757f14497f93e88b5ceed9e6ab7590cfcd82afb326448e87f64a56b522b020baa3ba559a06c3';
  const url = decipherUrl(vector);
  assert.equal(new URL(url).hostname.endsWith('.xhcdn.com'), true);
  assert.equal(new URL(url).pathname.endsWith('.m3u8'), true);
  const result = nativeVariants(
    {
      xplayerSettings: {
        sources: {
          hls: { av1: { url: 'https://video-h.xhcdn.com/av1.m3u8' }, h264: { url: vector } },
          standard: {
            h264: [
              {
                quality: '720p',
                url: 'https://video-h.xhcdn.com/key=bad,limit=3/speed=0/720p.mp4',
              },
            ],
          },
        },
      },
    },
    {},
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].url, url);
  assert.equal(result[0].quality, 'auto');
  assert.equal(sitePath('https://ads.example/videos/example-1'), '');
  assert.equal(sitePath('/categories/drama', true), '/categories/drama');
});

test('xHamster applies supported sort routes to the catalogue, category and search pages', async () => {
  const calls = [];
  const source = createSource({
    baseUrl: 'https://xhamster.com',
    settings: { network: async () => ({}) },
    http: {
      request: async (input) => {
        calls.push(new URL(input.url));
        return { body: '' };
      },
    },
    html: { extract: async () => [] },
  });
  const filters = await source.getFilters();
  assert.equal(filters.find((filter) => filter.id === 'sort').isAvailableWithSearchTerm, true);
  for (const [sort, route, searchSort] of [
    ['views', '/most-viewed', 'views'],
    ['rating', '/best', 'best'],
    ['date', '/newest', 'newest'],
  ]) {
    await source.search({ page: 2, selectedFilters: { sort: [sort] } });
    assert.equal(calls.at(-1).pathname, route + '/2');
    await source.search({
      page: 2,
      selectedFilters: { category: ['/categories/amateur'], sort: [sort] },
    });
    assert.equal(calls.at(-1).pathname, '/categories/amateur' + route + '/2');
    await source.search({ page: 2, searchTerm: 'example', selectedFilters: { sort: [sort] } });
    assert.equal(calls.at(-1).searchParams.get('sort'), searchSort);
    assert.equal(calls.at(-1).searchParams.get('page'), '2');
  }
});

test('xHamster decodes the current HLS format and uses the CDN label from the player revision', () => {
  const url = 'DoZp1_CAyrBSd0aTfL6ZsiWhcUC84-NfUz1cjU9Fu49blmaRaChc_ED5YL';
  const revision = '_HJ4iisSgbZPC9n7qXqwBr0b_c4iPqM27Gfe';
  assert.equal(decipherUrl(url), 'https://video-h.xhcdn.com/example.m3u8');
  assert.equal(decodeEnvelope('a' + url.slice(1)), '');
  const [variant] = nativeVariants(
    {
      xplayerRev: revision,
      xplayerSettings: { sources: { hls: { h264: { url } } } },
    },
    {},
  );
  assert.equal(variant.url, 'https://video-a.xhcdn.com/example.m3u8');
});
