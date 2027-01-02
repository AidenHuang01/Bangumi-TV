import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const filters = await readFile(new URL('../search-filters.js', import.meta.url), 'utf8');
const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
function setup(t, fixtures = {}) {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:8787/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom, requests = [], opened = [];
  let recent = fixtures.recent || [{ title: 'Lycoris Recoil', episode: '第01集', provider: 'AGE' }];
  const id = 'a'.repeat(32), episodeId = 'b'.repeat(32);
  window.HTMLElement.prototype.getClientRects = function () { return this.closest('.hidden') ? [] : [{}]; };
  window.HTMLMediaElement.prototype.pause = function () {};
  window.HTMLMediaElement.prototype.load = function () {};
  window.webapis = { avplay: { close() {}, open(url) { opened.push(url); }, setDisplayRect() {}, setDisplayMethod() {}, setListener() {}, prepareAsync() {} } };
  class XHR {
    open(method, url) { this.url = url; }
    setRequestHeader() {}
    abort() { this.aborted = true; }
    send() {
      requests.push(this);
      if (this.url.includes('/api/resolve/')) return;
      this.respond(this.url.endsWith('/api/recent') ? { items: recent } :
        this.url.includes('/api/search?') ? { items: fixtures.items || [{ id, title: '葬送的芙莉莲', provider: 'moonci' }], providers: [{ provider: 'moonci', count: 1 }] } :
        this.url.includes('/api/shows/') ? fixtures.show || { roads: [{ name: 'Source 1', episodes: [{ id: episodeId, name: '第01话' }] }] } :
        this.url.includes('/api/providers') ? { providers: [{ id: 'moonci', name: 'moonci' }] } : { items: [] });
    }
    respond(data, status = 200) { this.status = status; this.responseText = JSON.stringify(data); this.onload(); }
  }
  window.XMLHttpRequest = XHR;
  window.eval(filters);
  window.eval(source);
  const $ = id => window.document.getElementById(id);
  function resolve() {
    $('search-anime').click(); $('search-results').querySelector('button').click();
    $('episode-roads').querySelector('button').click();
    return requests.find(request => request.url.includes('/api/resolve/'));
  }
  const key = code => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { keyCode: code }));
  return { window, $, requests, resolve, opened, key, history: value => { recent = value; } };
}
const stream = { item: { title: '葬送的芙莉莲 · 第01话', streamPath: '/stream/anime-test', format: 'hls' } };

test('TV searches every provider without a category selection', t => {
  const app = setup(t);
  app.$('search-query').value = 'Example Series';
  app.$('search-anime').click();
  assert.ok(app.requests.some(request => request.url.endsWith('/api/search?q=Example%20Series&provider=all')));
});

test('TV filter focus, selected show and Back stay in the chosen category without a second search', t => {
  const app = setup(t, { items: [
    { id: 'film', title: '哈利波特', category: '电影', provider: 'baofeng' },
    { id: 'series', title: '哈利波特', category: '剧集', typeName: '欧美剧', year: '2026', provider: 'liangzi' }
  ] });
  app.$('search-anime').click();
  const bar = app.$('search-filters');
  const list = app.$('search-results');
  assert.equal(app.window.document.activeElement, bar.firstElementChild);
  const calls = app.requests.length;
  bar.lastElementChild.click();
  assert.equal(app.requests.length, calls);
  assert.ok(list.firstElementChild.hidden);
  const series = list.querySelector('button:not([hidden])');
  assert.match(series.textContent, /剧集 · 欧美剧 · 2026 · liangzi/);
  series.click();
  assert.ok(app.requests.at(-1).url.endsWith('/api/shows/series'));
  app.key(10009);
  assert.equal(app.window.document.activeElement, series);
  assert.equal(bar.querySelector('[aria-pressed=true]').textContent, '剧集 1');
  app.$('search-anime').click();
  assert.equal(bar.querySelector('[aria-pressed=true]').textContent, '全部 2');
  assert.equal(list.querySelectorAll('[hidden]').length, 0);
});

test('TV recent title searches all sources using remote-focusable buttons', t => {
  const app = setup(t);
  const recent = app.$('recent-list').querySelector('button'); assert.ok(recent);
  recent.click();
  assert.equal(app.$('search-query').value, 'Lycoris Recoil');
  assert.ok(app.requests.some(request => request.url.endsWith('/api/search?q=Lycoris%20Recoil&provider=all')));
  assert.equal(app.opened.length, 0);
});

test('TV opening reminds the last episode and focuses its marked episode without playing', t => {
  const saved = { title: '葬送的芙莉莲', episode: '第08集', provider: 'old-source' };
  const app = setup(t, { recent: [saved], show: { lastPlayed: saved, roads: [{ name: 'New source', episodes: [
    { id: 'ep1', name: '第1话' }, { id: 'ep8', name: '第8话', lastPlayed: true }
  ] }] } });
  assert.equal(app.$('last-watched').classList.contains('hidden'), false);
  assert.match(app.$('last-watched').textContent, /上次播放.*葬送的芙莉莲.*第08集/);
  assert.match(app.$('recent-list').textContent, /上次播放：第08集/);
  app.$('recent-list').querySelector('button').click(); app.$('search-results').querySelector('button').click();
  assert.equal(app.$('show-memory').classList.contains('hidden'), false);
  assert.match(app.$('show-memory').textContent, /上次播放到：第08集/);
  const marked = app.$('episode-roads').querySelector('.last-played');
  assert.match(marked.textContent, /第8话 · 上次播放/);
  assert.equal(app.window.document.activeElement, marked);
  assert.equal(app.opened.length, 0);
  assert.ok(!app.requests.some(request => request.url.includes('/api/resolve/')));
});

test('TV memory handles new viewers, missing episode labels and escaped titles', t => {
  const app = setup(t, { recent: [] });
  assert.equal(app.$('last-watched').classList.contains('hidden'), true);
  app.$('search-anime').click(); app.$('search-results').querySelector('button').click();
  assert.equal(app.$('show-memory').classList.contains('hidden'), true);
  assert.equal(app.$('episode-roads').querySelector('.last-played'), null);
  const title = '<img src=x onerror=alert(1)>';
  app.history([{ title }]); app.$('refresh').click();
  assert.ok(app.$('last-watched').textContent.includes(title));
  assert.match(app.$('last-watched').textContent, /集数未记录/);
  assert.equal(app.$('last-watched').querySelector('img'), null);
});

test('TV search → result → episode → resolve opens only the Mac proxy URL', t => {
  const app = setup(t), pending = app.resolve();
  assert.equal(pending.timeout, 180000);
  assert.ok(pending.url.endsWith('?target=tv'));
  pending.respond(stream);
  assert.deepEqual(app.opened, ['http://127.0.0.1:8787/stream/anime-test']);
  assert.equal(app.$('playing-title').textContent, stream.item.title);
  app.key(10009);
  assert.equal(app.$('episodes-view').classList.contains('hidden'), false);
});

test('TV-selected playback can advance with an empty queue and Back focuses the new episode', t => {
  const next = { id: 'c'.repeat(32), name: '第02集' };
  const app = setup(t, { show: { roads: [{ name: 'Line', episodes: [{ id: 'b'.repeat(32), name: '第01集' }, next] }] } });
  Object.assign(app.window.webapis.avplay, { prepareAsync: success => success(), play() {}, getState: () => 'PLAYING' });
  app.resolve().respond({ item: { ...stream.item, id: 'anime-' + 'a'.repeat(32), nextEpisode: next } });
  const button = app.$('next-episode');
  assert.equal(button.classList.contains('hidden'), false);
  button.click();
  const pending = app.requests.at(-1);
  assert.ok(pending.url.endsWith('/api/resolve/' + next.id + '?target=tv'));
  pending.respond({ item: { id: 'anime-' + 'd'.repeat(32), title: 'Second', streamPath: '/stream/second' } });
  assert.equal(app.opened.at(-1), 'http://127.0.0.1:8787/stream/second');
  assert.equal(button.classList.contains('hidden'), true);
  app.key(10009);
  assert.equal(app.window.document.activeElement, app.$('episode-' + next.id));
});

test('Back cancels waiting and a late resolve response cannot start playback', t => {
  const app = setup(t), pending = app.resolve();
  app.key(10009); assert.equal(pending.aborted, true);
  pending.respond(stream);
  assert.equal(app.opened.length, 0);
  app.key(10009); assert.equal(app.$('anime-view').classList.contains('hidden'), false);
});

test('resolver errors stay on the episode screen and never pretend to play', t => {
  const app = setup(t), pending = app.resolve();
  pending.respond({ error: 'Source requires manual verification' }, 502);
  assert.match(app.$('episodes-status').textContent, /manual verification/);
  assert.equal(app.opened.length, 0);
  assert.equal(app.$('player-screen').classList.contains('hidden'), true);
});
