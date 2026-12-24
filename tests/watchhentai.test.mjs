import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeMediaUrl,
  htmlVariants,
  queryVariants,
  isLocalPlayer,
} from '../sources/watchhentai/src/player.mjs';
import createSource from '../sources/watchhentai/src/index.mjs';
import manifest from '../sources/watchhentai/manifest.json' with { type: 'json' };
const encode = (value) =>
  Buffer.from(
    [...Buffer.from(Buffer.from(value).toString('base64')).reverse()].map(
      (byte, index) => byte ^ (13 + (index % 17)),
    ),
  ).toString('base64url');
test('WatchHentai decodes current source envelopes and preserves legacy configurations', () => {
  const url = 'https://userfiles.net/fixture_1080p.mp4?token=test';
  assert.ok(manifest.sources[0].network.streamOrigins.includes(new URL(url).origin));
  assert.equal(decodeMediaUrl(encode(url)), url);
  assert.equal(decodeMediaUrl('not-valid'), '');
  const variants = htmlVariants(`var whJwSources = [{"file":"${encode(url)}","label":"1080p"}];`, {
    Referer: 'https://watchhentai.net/player/1',
  });
  assert.equal(variants.length, 1);
  assert.equal(variants[0].url, url);
  assert.equal(variants[0].isPreferred, true);
  assert.equal(
    htmlVariants('setup({sources:[{file:"https://hstorage.xyz/a.mp4",label:"720p"}]});', {})[0]
      .quality,
    '720',
  );
});
test('WatchHentai quality URL expansion keeps signatures and only uses local player frames', () => {
  const uri = new URL('https://watchhentai.net/jwplayer/');
  uri.searchParams.set('source', 'https://hstorage.xyz/fixture.mp4?token=test');
  uri.searchParams.set('quality', '720,1080');
  const variants = queryVariants(uri, {});
  assert.equal(variants[0].url, 'https://hstorage.xyz/fixture_720p.mp4?token=test');
  assert.equal(variants[1].isPreferred, true);
  assert.equal(
    isLocalPlayer(new URL('https://ads.example/player/1'), 'https://watchhentai.net'),
    false,
  );
});

test('WatchHentai sorts each returned page without losing the query or taxonomy path', async () => {
  const requests = [];
  const source = createSource({
    baseUrl: 'https://watchhentai.net',
    settings: { network: async () => ({}) },
    http: {
      request: async (input) => {
        requests.push(input.url);
        return { body: '' };
      },
    },
    html: {
      extract: async () => ({
        primary: [
          { url: '/series/z/', name: 'Zulu' },
          { url: '/series/a/', name: 'Alpha' },
        ],
        next: [{ name: '3', url: '/genre/example/page/3/' }],
      }),
    },
  });
  const args = { page: 2, selectedFilters: { genre: ['example'], sort: ['title_asc'] } };
  const page = await source.search(args);
  assert.deepEqual(
    page.items.map((row) => row.title),
    ['Alpha', 'Zulu'],
  );
  assert.equal(page.hasMore, true);
  assert.equal(new URL(requests.at(-1)).pathname, '/genre/example/page/2/');
  const reverse = await source.search({
    ...args,
    searchTerm: 'query',
    selectedFilters: { sort: ['title_desc'] },
  });
  assert.deepEqual(
    reverse.items.map((row) => row.title),
    ['Zulu', 'Alpha'],
  );
  assert.equal(new URL(requests.at(-1)).searchParams.get('s'), 'query');
});
