import { array, dedupe, fail, first, object, text } from '../../../sdk/video.mjs';
import { parseLiteral } from '../../../sdk/literal.mjs';

const siteHosts = new Set(['hentaiz.org', 'www.hentaiz.org']);
const imageHosts = new Set([...siteHosts, 'hentaiiz.org']);
const mediaHosts = new Set([...siteHosts, 'videos.hentaiz.org']);
const validId = /^[1-9]\d{0,9}$/;
const episodeNumber = /^\d{1,4}(?:\.\d{1,2})?$/;
const trackLabels = new Map([
  ['translator', 'Озвучка'],
  ['subtitles', 'Субтитры'],
  ['original', 'Оригинал'],
  ['player', 'Плеер'],
]);
const sections = new Map([
  ['/', 'source_filter.any'],
  ['/hentai-online/', 'source_filter.section.hentai'],
  ['/anime/', 'source_filter.section.anime'],
  ['/3d-hentai/', '3D'],
  ['/uncensored/', 'Без цензуры'],
  ['/jpn/', 'Русская озвучка'],
  ['/russian/', 'Русские субтитры'],
]);

function approvedUrl(value, base, hosts = siteHosts) {
  const raw = text(value);
  if (!raw || /[\x00-\x20\x7f\\]/.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      hosts.has(url.hostname)
    )
      return url;
  } catch {}
  return null;
}

const articleId = (url) => /\/([1-9]\d{0,9})-[^/]+\.html$/.exec(url.pathname)?.[1] ?? '';
const itemId = (value) => /^hentaiz-([1-9]\d{0,9})$/.exec(text(value))?.[1] ?? '';
const yearFrom = (value) => Number(/\b(?:19|20)\d{2}\b/.exec(text(value))?.[0]) || null;
const originalTitle = (title) => /\s+\/\s+([^/]+)$/.exec(title)?.[1].trim() ?? '';
const meta = (property) => ({ selector: `meta[property="${property}"]`, attr: 'content' });
const links = (selector) => ({
  selector,
  all: true,
  fields: { url: { attr: 'href' }, label: { text: true } },
});
const cardFields = {
  url: { selector: 'a.short-title, h2 a, a.short-poster', attr: 'href' },
  title: { selector: 'a.short-title, h2 a, .sh-title', text: true },
  original: { selector: '.sh-desc > .sh-orgtitle', text: true },
  image: { selector: '.short-img img, .short-poster img', attr: 'data-src' },
  imageSrc: { selector: '.short-img img, .short-poster img', attr: 'src' },
  year: { selector: '.sd-line', text: true },
  episode: { selector: '.up-series', text: true },
};

function filterPath(value, base) {
  const uri = approvedUrl(value, base);
  if (!uri || uri.search) return '';
  const path = uri.pathname.replace(/\/?$/, '/');
  if (sections.has(path) || /^\/xfsearch\/year\/(?:19|20)\d{2}\/$/.test(path)) return path;
  if (!/^\/tags\/[^/]+\/$/.test(path)) return '';
  try {
    const slug = decodeURIComponent(path.slice(6, -1));
    return slug && slug !== '.' && slug !== '..' && !/[\/\\\x00-\x1f\x7f]/.test(slug) ? path : '';
  } catch {
    return '';
  }
}

function artwork(page, ...values) {
  for (const value of values) {
    const url = approvedUrl(text(value).replace(/^http:/i, 'https:'), page, imageHosts);
    if (url?.pathname.startsWith('/uploads/')) return url.href;
  }
  return '';
}

function cards(rows, page, excluded = '') {
  return dedupe(
    array(rows).flatMap((row) => {
      const url = approvedUrl(row.url, page);
      const id = url && articleId(url);
      const title = text(row.title);
      if (!id || id === excluded || !title) return [];
      const poster = artwork(page, row.image, row.imageSrc);
      return [
        {
          id: 'hentaiz-' + id,
          title,
          originalTitle: first(row.original, originalTitle(title)),
          webUrl: url.href,
          kind: 'anime',
          isNsfw: true,
          year: yearFrom(row.year),
          subtitle: text(row.episode),
          posterUrl: poster,
          backdropUrl: poster,
        },
      ];
    }),
    (row) => row.id,
  );
}

function mediaVariants(file, page) {
  const variants = text(file)
    .split(/,\s*(?=\[|https?:\/\/|\/)/i)
    .flatMap((value) => {
      const match = /^(?:\[(\d{3,4})p?\]\s*)?(.+)$/i.exec(value.trim());
      const url = approvedUrl(match?.[2], page, mediaHosts);
      if (!url || !url.pathname.startsWith('/uploads/')) return [];
      const path = url.pathname.toLowerCase();
      const mimeType = path.endsWith('.m3u8')
        ? 'application/vnd.apple.mpegurl'
        : path.endsWith('.mp4')
          ? 'video/mp4'
          : '';
      return mimeType
        ? [
            {
              url: url.href,
              quality: match[1] || 'auto',
              mimeType,
              headers: { Referer: page },
            },
          ]
        : [];
    });
  return dedupe(variants, (variant) => variant.url);
}

function playerTracks(html, page) {
  // Read only the player's literal playlist. The surrounding page scripts include ads.
  const match = /\b(?:const|let|var)\s+allData\s*=\s*(?=\{)/.exec(html);
  const data = match ? object(parseLiteral(html, match.index + match[0].length)) : {};
  return [...trackLabels].flatMap(([key, title]) => {
    const entries = dedupe(
      array(data[key]).flatMap((row, index) => {
        const episodeTitle = text(row?.title);
        const number =
          /(?:^|\s)(\d{1,4}(?:[.,]\d{1,2})?)(?=\s|$)/.exec(episodeTitle)?.[1].replace(',', '.') ??
          String(index + 1);
        const variants = mediaVariants(row?.file, page);
        return variants.length
          ? [{ number, title: episodeTitle || `Серия ${number}`, variants }]
          : [];
      }),
      (row) => row.number,
    );
    return entries.length ? [{ key, title, entries }] : [];
  });
}

function playbackGroups(id, tracks) {
  return tracks.map(({ key, title, entries }) => ({
    id: `hentaiz-${id}-${key}`,
    title,
    playerId: `hentaiz-${key}`,
    playerLabel: title,
    episodes: entries.map((episode) => {
      const url = new URL('hentaiz://episode');
      url.searchParams.set('id', id);
      url.searchParams.set('track', key);
      url.searchParams.set('number', episode.number);
      return {
        id: `hentaiz-${id}-${key}-${episode.number}`,
        title: episode.title,
        number: episode.number,
        url: url.href,
      };
    }),
  }));
}

export default function createSource(context) {
  const base = context.baseUrl;
  let filters;
  async function get(url) {
    const response = await context.http.request({
      method: 'GET',
      url: url.href,
      responseType: 'text',
      userAgentProfile: 'browser',
      headers: { Accept: 'text/html', Referer: base + '/' },
    });
    const page = approvedUrl(response.url || url.href, base);
    if (!page) throw fail('HentaiZ returned an unsupported page URL', 'invalid_response');
    return { html: text(response.body), page: page.href };
  }

  async function getFilters({ refresh = false } = {}) {
    if (!filters || refresh) {
      const { html, page } = await get(new URL('/', base));
      const routes = await context.html.extract(
        html,
        links('.sub-menu a[href*="/xfsearch/year/"], .sub-menu a[href*="/tags/"]'),
        page,
      );
      const options = array(routes).flatMap((row) => {
        const value = filterPath(row.url, page);
        const label = text(row.label);
        return value && label ? [{ value, label }] : [];
      });
      filters = [
        {
          id: 'path',
          title: 'source_filter.section',
          kind: 'singleSelect',
          isAvailableWithSearchTerm: false,
          options: dedupe(
            [...[...sections].map(([value, label]) => ({ value, label })), ...options],
            (row) => row.value,
          ),
        },
      ];
    }
    return filters;
  }

  async function search({ page = 1, searchTerm = '', selectedFilters = {} } = {}) {
    page = Math.max(1, Math.trunc(Number(page)) || 1);
    const term = text(searchTerm);
    const path = filterPath(selectedFilters.path?.[0], base) || '/';
    const url = new URL(term ? '/index.php' : path + (page > 1 ? `page/${page}/` : ''), base);
    if (term) {
      url.searchParams.set('do', 'search');
      url.searchParams.set('subaction', 'search');
      url.searchParams.set('story', term);
      if (page > 1) url.searchParams.set('search_start', String(page));
    }
    const result = await get(url);
    const data = object(
      await context.html.extract(
        result.html,
        {
          fields: {
            cards: { selector: 'article.short', all: true, fields: cardFields },
            next: { selector: '.pnext a[href]', attr: 'href' },
            nextAction: { selector: '.pnext a[onclick]', attr: 'onclick' },
          },
        },
        result.page,
      ),
    );
    const items = cards(data.cards, result.page);
    const next = approvedUrl(data.next, result.page);
    const searchPage =
      /^(?:javascript:)?\s*list_submit\((\d+)\)/i.exec(first(data.nextAction, data.next))?.[1] ??
      next?.searchParams.get('search_start');
    return {
      items,
      hasMore:
        items.length > 0 &&
        (term ? Number(searchPage) === page + 1 : next?.pathname === `${path}page/${page + 1}/`),
    };
  }

  async function fetchTitle(id) {
    const url = new URL('/?newsid=' + id, base);
    const response = await get(url);
    if (articleId(new URL(response.page)) !== id)
      throw fail('HentaiZ returned a different title', 'invalid_response');
    return response;
  }

  async function loadDetails({ itemId: requestedId } = {}) {
    const id = itemId(requestedId);
    if (!id) return null;
    const { html, page } = await fetchTitle(id);
    const data = object(
      await context.html.extract(
        html,
        {
          fields: {
            title: { selector: '#full_title h1', text: true },
            poster: { selector: '#full_poster img', attr: 'src' },
            ogPoster: meta('og:image'),
            description: { selector: '#full_desc', text: true },
            summary: meta('og:description'),
            years: links('#full_info a[href*="/xfsearch/year/"]'),
            tags: links('.full_tags a[href*="/tags/"]'),
            related: {
              selector: '.full_related article.related_short',
              all: true,
              fields: cardFields,
            },
          },
        },
        page,
      ),
    );
    if (!text(data.title)) return null;
    const poster = artwork(page, data.poster, data.ogPoster);
    const year = yearFrom(first(data.years?.[0]?.label, data.years?.[0]?.url));
    const tags = dedupe(
      array(data.tags).flatMap((row) => {
        const value = filterPath(row.url, page);
        const label = text(row.label);
        return value && label ? [{ value, label }] : [];
      }),
      (row) => row.value,
    ).slice(0, 60);
    return {
      id: requestedId,
      title: text(data.title),
      originalTitle: originalTitle(text(data.title)),
      webUrl: page,
      kind: 'anime',
      isNsfw: true,
      year,
      overview: first(data.description, data.summary),
      posterUrl: poster,
      backdropUrl: poster,
      tags: tags.map((tag) => tag.label),
      metadata: tags.map((tag) => ({
        kind: 'genre',
        labelKey: 'media.metadata.genre',
        value: tag.label,
        filterId: 'path',
        filterValue: tag.value,
      })),
      playbackGroups: playbackGroups(id, playerTracks(html, page)),
      relatedItems: cards(data.related, page, id).slice(0, 24),
    };
  }

  async function resolveStream({ url } = {}) {
    const input = new URL(url);
    const id = input.searchParams.get('id');
    const track = input.searchParams.get('track');
    const number = input.searchParams.get('number');
    if (
      input.protocol !== 'hentaiz:' ||
      input.host !== 'episode' ||
      input.username ||
      input.password ||
      input.pathname ||
      input.hash ||
      !validId.test(id ?? '') ||
      !trackLabels.has(track) ||
      !episodeNumber.test(number ?? '')
    ) {
      throw fail('Unsupported HentaiZ episode URL');
    }
    const { html, page } = await fetchTitle(id);
    const variants = playerTracks(html, page)
      .find((row) => row.key === track)
      ?.entries.find((row) => row.number === number)?.variants;
    if (!variants?.length) throw fail('HentaiZ did not provide this episode', 'stream_unavailable');
    return { variants };
  }

  return {
    getFilters,
    search,
    loadDetails,
    resolveStream,
    getLatest: search,
    getPopular: search,
    getRecommendations: async (args) => (await loadDetails(args))?.relatedItems ?? [],
    loadPlaybackGroups: async (args) => (await loadDetails(args))?.playbackGroups ?? [],
  };
}
