import test from 'node:test';
import assert from 'node:assert/strict';
import createSource from '../sources/pornhub/src/index.mjs';
import manifest from '../sources/pornhub/manifest.json' with { type: 'json' };

const baseUrl = 'https://www.pornhub.com';
const media = [
  {
    format: 'hls',
    quality: '720',
    defaultQuality: true,
    videoUrl: 'https://ev-h.phncdn.com/720.m3u8?token=fixture',
  },
  { format: 'hls', quality: '480', videoUrl: 'https://ev-h.phncdn.com/480.m3u8' },
  { format: 'mp4', videoUrl: '/video/get_media?token=fixture' },
  { format: 'mp4', videoUrl: 'https://unrelated.example/video/get_media' },
  { format: 'hls', videoUrl: 'https://phncdn.com.invalid/123.m3u8' },
];
function fixture(player = {}) {
  const calls = [],
    projections = [];
  const source = createSource({
    baseUrl,
    http: {
      request: async ({ url, responseType, headers }) => {
        calls.push({ url: new URL(url), responseType, headers });
        if (responseType === 'json') {
          return {
            body: [
              { quality: '1080p', videoUrl: 'https://ev-h.phncdn.com/file.mp4?token=fixture' },
            ],
          };
        }
        return {
          url,
          body: `var flashvars_123 = ${JSON.stringify({
            video_unavailable: 'false',
            video_duration: 300,
            mediaDefinitions: media,
            ...player,
          })};`,
        };
      },
    },
    html: {
      extract: async (_html, query, url) => {
        if (query.selector?.startsWith('.categoriesListSection'))
          return [
            { id: '17', title: 'Category' },
            { id: '17', title: 'Duplicate' },
          ];
        if (query.fields.related)
          return {
            title: 'Example',
            related: [
              { key: 'phabcdef', title: 'Self' },
              { key: 'ph123456', title: 'Related' },
            ],
          };
        projections.push(query.fields.cards.selector);
        return {
          cards: [
            {
              key: 'phabcdef',
              title: 'Example',
              lazy: 'https://unrelated.example/a.jpg',
              medium: '//pix-cdn77.phncdn.com/approved.jpg',
              image: 'data:image/gif;base64,placeholder',
            },
            { key: 'phabcdef', title: 'Duplicate' },
            { key: '../bad=', title: 'Invalid key' },
          ],
          next: new URL(url).pathname + '?page=3',
        };
      },
    },
  });
  return { source, calls, projections };
}

test('Pornhub catalogue and paged search retain their sorting and validate poster origins', async () => {
  const { source, calls, projections } = fixture();
  const [, category] = await source.getFilters();
  assert.deepEqual(
    category.options.map((option) => option.value),
    ['', '17'],
  );
  await source.search({ selectedFilters: { category: ['17'], sort: ['mv'] } });
  assert.equal(calls.at(-1).url.pathname, '/video');
  assert.equal(calls.at(-1).url.searchParams.get('c'), '17');
  const result = await source.search({
    page: 2,
    searchTerm: 'a + b & c',
    selectedFilters: { sort: ['tr'] },
  });
  const { url } = calls.at(-1);
  assert.equal(url.pathname, '/video/search');
  assert.equal(url.searchParams.get('search'), 'a + b & c');
  assert.equal(url.searchParams.get('o'), 'tr');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(result.hasMore, true);
  assert.equal(result.items.length, 1);
  assert.deepEqual(projections, [
    '#videoCategory > li.videoblock[data-video-vkey], ul.videoList.browseVideo-tabSplit > li[data-video-vkey]',
    '#videoSearchResult > li.videoblock[data-video-vkey], #videoListSearchResults > li[data-video-vkey]',
  ]);
  assert.equal(result.items[0].posterUrl, 'https://pix-cdn77.phncdn.com/approved.jpg');
  assert.equal(manifest.sources[0].presentation.imageHeaders.Referer, '{baseOrigin}/');
});

test('mobile Pornhub cards use the image hint and poster, including related videos', async () => {
  const source = createSource({
    baseUrl,
    http: { request: async ({ url }) => ({ url, body: '<html></html>' }) },
    html: {
      extract: async (_, { fields }) => {
        const projection = fields.cards ?? fields.related;
        assert.equal(projection.fields.alt.attr, 'alt');
        assert.equal(projection.fields.poster.attr, 'data-poster');
        const card = {
          key: 'phabc321',
          alt: 'Mobile item',
          poster: '//pix-fl.phncdn.com/image.jpg',
          image: 'data:image/gif;base64,blank',
        };
        if (fields.cards) return { cards: [card], next: '/video?page=2' };
        assert.match(projection.selector, /#relatedVideos > li\[data-video-vkey\]/);
        return { title: 'Example', related: [card] };
      },
    },
  });
  const result = await source.search();
  assert.equal(result.hasMore, true);
  assert.equal(result.items[0].title, 'Mobile item');
  assert.equal(result.items[0].posterUrl, 'https://pix-fl.phncdn.com/image.jpg');
  const detail = await source.loadDetails({ itemId: 'pornhub-phabcdef' });
  assert.deepEqual(detail.relatedItems, result.items);
});

test('Pornhub uses the native Newest code for catalogue and Most Recent for search', async () => {
  const { source, calls } = fixture();
  await source.getLatest({ page: 2 });
  await source.search({ page: 2, selectedFilters: { sort: ['mr'], category: ['17'] } });
  await source.search({ page: 2, searchTerm: 'fixture', selectedFilters: { sort: ['mr'] } });
  assert.deepEqual(
    calls.map(({ url }) => url.pathname + url.search),
    ['/video?o=cm&page=2', '/video?c=17&o=cm&page=2', '/video/search?search=fixture&o=mr&page=2'],
  );
});

test('Pornhub details and recommendations lead to validated native HLS and MP4', async () => {
  const { source, calls } = fixture();
  const result = await source.loadDetails({ itemId: 'pornhub-phabcdef' });
  const episode = result.playbackGroups[0].episodes[0];
  assert.equal(episode.durationSeconds, 300);
  assert.deepEqual(
    result.relatedItems.map((row) => row.id),
    ['pornhub-ph123456'],
  );
  const { variants } = await source.resolveStream({ url: episode.url });
  assert.deepEqual(
    variants.map((row) => row.quality),
    ['720', '480', '1080'],
  );
  assert.equal(variants[0].headers.Referer, episode.url);
  assert.equal(variants[0].isPreferred, true);
  assert.equal(variants[2].mimeType, 'video/mp4');
  assert.equal(new URL(variants[0].url).searchParams.get('token'), 'fixture');
  assert.deepEqual(
    calls.filter((row) => row.responseType === 'json').map((row) => row.url.origin),
    [baseUrl],
  );
});

test('Pornhub respects unavailable playback and rejects foreign video links', async () => {
  const { source, calls } = fixture({ video_unavailable_country: 'true' });
  await assert.rejects(
    source.resolveStream({ url: 'https://unrelated.example/view_video.php?viewkey=phabcdef' }),
  );
  assert.equal(calls.length, 0);
  const details = await source.loadDetails({ itemId: 'pornhub-phabcdef' });
  assert.deepEqual(details.playbackGroups, []);
  await assert.rejects(source.resolveStream({ url: details.webUrl }), { code: 'access_denied' });
  assert.equal(calls.length, 2);
});

test('a Gone HLS playlist is replaced by the public embed for the same video', async () => {
  const calls = [];
  const pageUrl = baseUrl + '/view_video.php?viewkey=phabcdef';
  const embedUrl = baseUrl + '/embed/phabcdef';
  const expired = 'https://hv-h.phncdn.com/720.m3u8';
  const working = 'https://ee-h.phncdn.com/480.m3u8';
  const source = createSource({
    baseUrl,
    http: {
      request: async ({ url, headers }) => {
        calls.push(url);
        if (url === expired)
          throw Object.assign(new Error('Gone'), { code: 'invalid_response', httpStatus: 410 });
        if (url === working) return { status: 200, body: '#EXTM3U\n' };
        if (url === embedUrl) {
          assert.equal(headers.Referer, pageUrl);
          return {
            url,
            body: `var flashvars = {mediaDefinitions:[{format:'hls',quality:'480',videoUrl:'${working}'}]};`,
          };
        }
        assert.equal(url, pageUrl);
        return {
          url,
          body: `var flashvars_123 = {mediaDefinitions:[{format:'hls',quality:'720',videoUrl:'${expired}'}]};`,
        };
      },
    },
  });
  const { variants } = await source.resolveStream({ url: pageUrl });
  assert.deepEqual(calls, [pageUrl, expired, embedUrl, working]);
  assert.deepEqual(
    variants.map(({ url, isPreferred, headers }) => [url, isPreferred, headers.Referer]),
    [[working, true, embedUrl]],
  );
});

test('Pornhub tries its mobile page when the public embed supplies no stream', async () => {
  const page = baseUrl + '/view_video.php?viewkey=phabcdef';
  const gone = 'https://hv-h.phncdn.com/720.m3u8';
  const working = 'https://em-h.phncdn.com/720.m3u8';
  const flashvars = (url) =>
    `var flashvars_123 = {mediaDefinitions:[{format:'hls',quality:'720',videoUrl:'${url}'}]};`;
  const source = createSource({
    baseUrl,
    http: {
      request: async ({ url, userAgentProfile }) => {
        if (url === gone) return { status: 410 };
        if (url === working) return { status: 200, body: '#EXTM3U\n' };
        if (url === baseUrl + '/embed/phabcdef') return { url, body: '<html></html>' };
        assert.equal(url, page);
        return { url, body: flashvars(userAgentProfile === 'mobileSafari' ? working : gone) };
      },
    },
  });
  const { variants } = await source.resolveStream({ url: page });
  assert.equal(variants.length, 1);
  assert.equal(variants[0].url, working);
});
