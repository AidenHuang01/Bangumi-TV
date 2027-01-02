import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { JSDOM } from 'jsdom';
import { createDiscovery, loadRules, xpath, jsonPath, templateRequest } from '../lib/discovery.mjs';
import { pageCandidates } from '../lib/resolver.mjs';
import { createApp } from '../app.mjs';

const rule = { id: 'fixture', name: 'Fixture', baseURL: 'https://catalog.example/',
  searchURL: 'https://catalog.example/search?q=@keyword', searchList: '//article',
  searchName: '//a', searchResult: '//a', chapterRoads: '//ul', chapterResult: '//li/a' };
const textResponse = (url, text) => ({ url, status: 200, headers: {}, stream: Readable.from([Buffer.from(text)]) });

test('default providers load the curated, ranked snapshot and omit unavailable rules', async () => {
  const discovery = createDiscovery();
  try {
    const providers = await discovery.providers();
    assert.deepEqual(providers.map(provider => provider.id), ['AGE', '7sefun', 'ezdmw', 'DM84', 'baofeng', 'ziyuan360', 'liangzi', 'skr']);
    assert.ok(providers.some(provider => provider.id === '7sefun' && provider.name === '7sefun'));
    assert.ok(!providers.some(provider => provider.id === 'akianime'));
    assert.equal(new Set(providers.map(provider => provider.id)).size, providers.length);
  } finally { await discovery.close(); }
});

test('classification keeps unknown titles and distinguishes series, anime and extras across sources', async t => {
  const discovery = createDiscovery({ rules: [{ id: 'AGE' }, { id: 'skr' }, { id: 'baofeng' }], core: {
    async search({ id }) {
      if (id === 'AGE') return [{ title: '葬送的芙莉莲', source: 'a' }];
      if (id === 'skr') return [{ title: '某作品 第二季', source: 'b' }, { title: '某作品', source: 'c' }];
      return ['欧美剧', '日韩动漫', '大陆综艺', '纪录片', '短剧', '电影解说', '喜剧片'].map((typeName, i) =>
        ({ title: '某作品', source: String(i), typeName }));
    },
    async close() {}
  } });
  t.after(() => discovery.close());
  const { items } = await discovery.search('某作品');
  assert.deepEqual(items.map(item => item.category),
    ['动漫', '剧集', '未分类', '剧集', '动漫', '综艺', '纪录片', '短剧', '解说', '电影']);
});

test('one search starts every default provider and validates direct HLS without a WebView', async t => {
  const requested = [], probed = [];
  const discovery = createDiscovery({ core: {
    async search(rule, query) {
      requested.push(rule.id);
      if (rule.id === 'skr') throw new Error('Source timed out.');
      return ['AGE', 'liangzi'].includes(rule.id) ? [{ title: query, source: '918' }] : [];
    },
    async chapters(rule, source) {
      assert.equal(rule.id, 'liangzi');
      assert.equal(source, '918');
      return [
        { name: 'Share', episodes: [{ name: '第01集', url: 'https://video.example/share/01' }] },
        { name: 'HD', episodes: [{ name: '第01集', url: 'https://video.example/01.m3u8?key=private' }] }
      ];
    },
    async resolve() { assert.fail('A direct video must not open the WebView'); },
    async close() {}
  }, upstream: async url => {
    probed.push(url);
    return textResponse(url, url.includes('m3u8') ? '#EXTM3U\n#EXTINF:5,\nfirst.ts' : 'video');
  } });
  t.after(() => discovery.close());
  const providers = await discovery.providers();
  const search = discovery.search('同名作品');
  await Promise.resolve();
  assert.deepEqual(requested, providers.map(p => p.id));
  const result = await search;
  assert.deepEqual(result.items.map(item => item.provider), ['AGE', 'liangzi']);
  assert.match(result.providers.at(-1).error, /timed out/);
  const show = await discovery.show(result.items[1].id);
  assert.deepEqual(show.roads.map(road => road.name), ['HD', 'Share']);
  const { item } = await discovery.resolve(show.roads[0].episodes[0].id);
  assert.deepEqual(probed, ['https://video.example/01.m3u8?key=private', 'https://video.example/first.ts']);
  assert.match(item.streamPath, /^\/stream\/anime-\w+\/index\.m3u8$/);
  assert.doesNotMatch(JSON.stringify({ result, show, item }), /video\.example|private/);
  await assert.rejects(discovery.resolve(show.roads[1].episodes[0].id), /did not return a playable video/);
});

test('MacCMS rules use opaque IDs, preserve multiple roads and probe MP4 in the legacy adapter', async t => {
  const rules = (await loadRules()).filter(rule => rule.chapterMode === 'api');
  assert.deepEqual(rules.map(rule => rule.id), ['baofeng', 'ziyuan360', 'liangzi']);
  const discovery = createDiscovery({ rules, upstream: async (url, options) => {
    const { hostname, searchParams } = new URL(url);
    if (hostname === 'video.example') {
      assert.equal(options.range, 'bytes=0-1023');
      return textResponse(url, '....ftypisom');
    }
    if (searchParams.get('ac') === 'videolist') {
      assert.equal(searchParams.get('wd'), 'A & B');
      return textResponse(url, JSON.stringify({ list: [{ vod_id: 100, vod_name: 'A & B', type_name: '剧情片', vod_year: 2001 }] }));
    }
    assert.equal(searchParams.get('ac'), 'detail');
    assert.equal(searchParams.get('ids'), '100');
    return textResponse(url, JSON.stringify({ list: [{
      vod_play_from: 'HD$$$SD',
      vod_play_url: '正片$https://video.example/a.mp4?s=1$2#bad#x$javascript:void(0)$$$1$https://video.example/b.mp4#2$https://video.example/c.mp4'
    }] }));
  } });
  t.after(() => discovery.close());
  const result = await discovery.search('A & B');
  assert.equal(result.items.length, 3);
  for (const match of result.items) {
    assert.equal(match.category, '电影');
    assert.equal(match.year, '2001');
    const show = await discovery.show(match.id);
    assert.deepEqual(show.roads.map(r => [r.name, ...r.episodes.map(e => e.name)]), [['HD', '正片'], ['SD', '1', '2']]);
    const selection = discovery.selection(show.roads[0].episodes[0].id);
    assert.equal(selection.url, 'https://video.example/a.mp4?s=1$2');
    const { item } = await discovery.resolveSelection(selection);
    assert.equal(item.format, 'mp4');
    assert.equal(discovery.stream(item.id).provider, match.provider);
  }
});

test('all-provider searches preserve ordering and respect the Kazumi query budget', async () => {
  let active = 0, peak = 0;
  const rules = Array.from({ length: 16 }, (_, i) => ({ ...rule, id: 'fixture' + i }));
  const discovery = createDiscovery({ rules, core: {
    async search() {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return [{ title: 'Anime', source: 'https://catalog.example/show/1' }];
    },
    async close() {}
  } });
  try {
    const searches = [discovery.search('Anime'), discovery.search('Anime')];
    await assert.rejects(discovery.search('Anime'), /busy/);
    for (const result of await Promise.all(searches)) {
      assert.deepEqual(result.providers.map(provider => provider.provider), rules.map(rule => rule.id));
      assert.equal(result.items.length, 16);
      assert.ok(result.providers.every(provider => !provider.error));
    }
    assert.equal(peak, 12);
  } finally { await discovery.close(); }
});

function fixture() {
  const calls = []; let resolutions = 0;
  const upstream = async (url, options) => {
    calls.push({ url, options });
    return textResponse(url, url.includes('/search?') ? '<article><a href="/show/1">葬送的芙莉莲</a></article>' :
      '<ul><li><a href="/play/1">第 01 话</a></li><li><a href="/play/2">第02话</a></li></ul>');
  };
  const discovery = createDiscovery({ rules: [rule], upstream, resolver: {
    async resolve(episode) {
      resolutions++; assert.equal(episode.url, 'https://catalog.example/play/1');
      await new Promise(resolve => setTimeout(resolve, 5));
      return { url: 'https://cdn.example/video.m3u8?secret=token', format: 'hls', cookie: 'private=1' };
    }, async close() {}
  } });
  return { discovery, calls, resolutions: () => resolutions };
}

test('XPath inside a search item is relative, not the first title in the whole document', () => {
  const dom = new JSDOM('<article><a>A</a></article><article><a>B</a></article>');
  const doc = dom.window.document;
  assert.deepEqual(xpath(doc, '//article').map(node => xpath(doc, '//a', node)[0].textContent), ['A', 'B']);
  dom.window.close();
});

test('API rule paths and templates support sorani without executing expressions', () => {
  assert.deepEqual(jsonPath({ data: { records: [{ id: 1 }, { id: 2 }] } }, '$.data.records[*]').map(x => x.id), [1, 2]);
  assert.throws(() => jsonPath({}, '$.data[?(process.exit())]'), /Unsupported/);
  const request = templateRequest({ url: 'https://api.example/@source', query: { keyword: '@keyword' } }, { source: 'a/b', keyword: '葬送的芙莉莲' });
  assert.match(request.url, /a%2Fb/);
  assert.equal(new URL(request.url).searchParams.get('keyword'), '葬送的芙莉莲');
});

test('discovery searches, lists episodes, deduplicates resolve jobs and hides URLs/cookies', async () => {
  const { discovery, calls, resolutions } = fixture();
  const result = await discovery.search('葬送的芙莉莲');
  assert.equal(new URL(calls[0].url).searchParams.get('q'), '葬送的芙莉莲');
  assert.equal(result.items[0].title, '葬送的芙莉莲');
  assert.ok(!JSON.stringify(result).includes('catalog.example'));
  const show = await discovery.show(result.items[0].id);
  assert.equal(show.roads[0].episodes[0].name, '第01话');
  assert.equal(show.roads[0].episodes.length, 2);
  const id = show.roads[0].episodes[0].id;
  const [a, b] = await Promise.all([discovery.resolve(id), discovery.resolve(id)]);
  assert.equal(resolutions(), 1); assert.deepEqual(a, b);
  assert.ok(!JSON.stringify(a).includes('secret')); assert.ok(!JSON.stringify(a).includes('private'));
  assert.equal(discovery.stream(a.item.id).cookie, 'private=1');
  assert.deepEqual(a.item.nextEpisode, show.roads[0].episodes[1]);
  assert.equal(discovery.stream(a.item.id).episodeId, id);
  assert.equal(discovery.stream('invented-id'), null);
  await assert.rejects(discovery.show(id), /expired/);
  await assert.rejects(discovery.resolve('https://127.0.0.1/'), /expired/);
});

test('next episode stays on the selected road for descending, ascending and single-entry lists', async t => {
  const discovery = createDiscovery({ rules: [rule], core: {
    async search() { return [{ title: 'Example', source: 'one' }]; },
    async chapters() {
      return [['第03集', '第02集', '第01集'], ['EP01', 'EP02'], ['正片']].map((names, road) => ({
        name: 'Line ' + road, episodes: names.map((name, i) => ({ name, url: 'https://private.example/' + road + '/' + i }))
      }));
    }
  }, resolver: {
    async resolve(selection) { return { url: selection.url, format: 'mp4' }; },
    async close() {}
  } });
  t.after(() => discovery.close());
  const search = await discovery.search('Example');
  const { roads } = await discovery.show(search.items[0].id);
  const [descending, ascending, single] = roads.map(road => road.episodes);
  const otherSearch = await discovery.show((await discovery.search('Example')).items[0].id);
  const otherEpisode = otherSearch.roads[0].episodes[1];
  assert.notEqual(otherEpisode.id, descending[1].id);
  assert.equal(discovery.selection(otherEpisode.id).queueKey, discovery.selection(descending[1].id).queueKey);
  assert.doesNotMatch(JSON.stringify(otherSearch), /queueKey/);
  for (const [episode, expected] of [[descending[2], descending[1]], [descending[1], descending[0]],
    [descending[0], null], [ascending[0], ascending[1]], [ascending[1], null], [single[0], null]]) {
    const { item } = await discovery.resolveSelection(discovery.selection(episode.id));
    assert.deepEqual(item.nextEpisode, expected);
    assert.doesNotMatch(JSON.stringify(item), /private\.example/);
    assert.equal(discovery.stream(item.id).episodeId, episode.id);
  }
});

test('provider errors are reported separately from empty search results', async () => {
  const d = createDiscovery({ rules: [rule], upstream: async () => { throw new Error('Source returned HTTP 403'); } });
  const result = await d.search('Frieren');
  assert.equal(result.items.length, 0); assert.match(result.providers[0].error, /403/);
  await assert.rejects(d.search(''), /Enter/);
  await assert.rejects(d.search('Frieren', 'unknown'), /Unknown/);
  await d.close();
});

test('static resolver parses video, iframe and encoded JSON data without executing scripts', () => {
  const encoded = Buffer.from(encodeURIComponent('https://cdn.example/ep.m3u8')).toString('base64');
  const result = pageCandidates('<script>var player_aaaa=' + JSON.stringify({ url: encoded, encrypt: 2 }) +
    ';</script><iframe src="/embed"></iframe><video src="/ep.mp4"></video><script>throw new Error("never run")</script>', 'https://catalog.example/');
  assert.ok(result.media.includes('https://cdn.example/ep.m3u8'));
  assert.ok(result.media.includes('https://catalog.example/ep.mp4'));
  assert.deepEqual(result.frames, ['https://catalog.example/embed']);
});

test('resolved anime streams use the existing range/HLS proxy and reject arbitrary URL input', async t => {
  const { discovery } = fixture();
  const search = await discovery.search('Frieren'), show = await discovery.show(search.items[0].id);
  const resolved = await discovery.resolve(show.roads[0].episodes[0].id);
  assert.ok(resolved.item.streamPath.endsWith('/index.m3u8'));
  const server = createApp({ discovery, upstream: async url => ({ ...textResponse(url, '#EXTM3U\n#EXTINF:6,\nepisode.ts\n#EXT-X-ENDLIST\n'),
    headers: { 'content-type': 'application/vnd.apple.mpegurl' } }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(base + resolved.item.streamPath);
  assert.equal(response.status, 200);
  const manifest = await response.text();
  assert.match(manifest, /\/stream\/anime-[a-f0-9]+\/ref\//);
  assert.ok(!manifest.includes('cdn.example'));
  assert.equal((await fetch(base + '/api/resolve/' + '0'.repeat(32))).status, 404);
  assert.equal((await fetch(base + '/api/resolve/http%3A%2F%2F127.0.0.1')).status, 404);
});
