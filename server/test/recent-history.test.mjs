import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRecentHistory, sameEpisode } from '../lib/recent-history.mjs';
import { createController } from '../lib/controller.mjs';
import { createApp } from '../app.mjs';

test('recent history persists the latest ten distinct anime and moves a rewatched title to the front', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bangumi-recent-test-'));
  const file = path.join(directory, 'recent.json');
  let time = 1000;
  const history = createRecentHistory({ file, now: () => time++ });
  await Promise.all(Array.from({ length: 12 }, (_, i) => history.record({ animeTitle: 'Anime ' + i,
    episodeName: '第01集', provider: 'AGE', url: 'https://private.example/', cookie: 'secret' })));
  assert.equal((await history.list()).length, 10);
  assert.deepEqual((await history.list()).map(row => row.title), Array.from({ length: 10 }, (_, i) => 'Anime ' + (11 - i)));
  await history.record({ animeTitle: 'anime 5', episodeName: '第08集', provider: 'another' });
  const rows = await createRecentHistory({ file }).list();
  assert.equal(rows.length, 10); assert.equal(rows[0].title, 'anime 5'); assert.equal(rows[0].episode, '第08集');
  assert.equal(rows[0].provider, 'another'); assert.equal(rows.filter(row => /anime 5/i.test(row.title)).length, 1);
  assert.ok(!(await readFile(file, 'utf8')).includes('private.example'));
  assert.ok(!(await readFile(file, 'utf8')).includes('secret'));
  assert.deepEqual(await readdir(directory), ['recent.json']);
  assert.equal((await createRecentHistory({ file }).find('Anime 0')).episode, '第01集', 'episode memory survives leaving the recent ten');
  assert.equal((await createRecentHistory({ file }).find('ANIME 5')).episode, '第08集');
});

test('episode memory migrates old arrays and keeps seasons and specials distinct', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bangumi-memory-test-'));
  const file = path.join(directory, 'recent.json');
  await writeFile(file, JSON.stringify([{ title: 'Show', episode: '第09集', provider: 'old', playedAt: 1 }]));
  const history = createRecentHistory({ file });
  assert.equal((await history.find('Ｓｈｏｗ')).episode, '第09集');
  await history.record({ animeTitle: 'Show Season 2', episodeName: '第01集' });
  await history.record({ animeTitle: 'Show', episodeName: 'OVA' });
  const restored = createRecentHistory({ file });
  assert.equal((await restored.find('Show')).episode, 'OVA');
  assert.equal((await restored.find('Show Season 2')).episode, '第01集');
  assert.equal(await restored.find('Show Season 3'), null);
  const copy = await restored.find('Show'); copy.episode = 'forged';
  assert.equal((await restored.find('Show')).episode, 'OVA');
});

test('episode memory matches equivalent numeric labels without conflating specials or title suffixes', () => {
  for (const [a, b] of [['第08集', '第8话'], ['０８', '8'], ['12.5', '第12.5集'], ['OVA', 'ova']])
    assert.equal(sameEpisode(a, b), true, a + ' / ' + b);
  for (const [a, b] of [['第8集', '第9集'], ['OVA1', '第1集'], ['第1集 特别篇', '第1集'], ['', ''], [null, '第1集']])
    assert.equal(sameEpisode(a, b), false, a + ' / ' + b);
});

test('show episode pages read durable memory afresh across providers without mutating cached discovery details', async t => {
  const history = createRecentHistory({ file: null });
  await history.record({ animeTitle: 'Test anime', episodeName: '第08集', provider: 'old-source' });
  const details = { title: 'Test anime', provider: 'new-source', roads: [{ name: 'Source', episodes: [
    { id: 'ep1', name: '第1话' }, { id: 'ep8', name: '第8话' }, { id: 'ova', name: 'OVA8' }
  ] }] };
  const server = createApp({ recentHistory: history, discovery: { close: async () => {}, show: async () => details } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/shows/' + 'c'.repeat(32);
  let result = await (await fetch(url)).json();
  assert.equal(result.lastPlayed.episode, '第08集');
  assert.equal(result.lastPlayed.provider, 'old-source');
  assert.deepEqual(result.roads[0].episodes.map(row => row.lastPlayed), [false, true, false]);
  assert.equal(details.roads[0].episodes[1].lastPlayed, undefined);
  await history.record({ animeTitle: 'Test anime', episodeName: 'OVA8' });
  result = await (await fetch(url)).json();
  assert.deepEqual(result.roads[0].episodes.map(row => row.lastPlayed), [false, false, true]);
  assert.equal(result.lastPlayed.episode, 'OVA8');
  assert.ok(!JSON.stringify(result).includes('https://'));
});

test('an unreadable memory file never blocks loading episode choices', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'bangumi-memory-error-test-'));
  const file = path.join(directory, 'recent.json');
  await writeFile(file, 'invalid-json');
  const server = createApp({ recentHistory: createRecentHistory({ file }), discovery: { close: async () => {},
    show: async () => ({ title: 'Test anime', roads: [{ name: 'Source', episodes: [{ id: 'ep1', name: '第1集' }] }] }) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/shows/' + 'c'.repeat(32));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.lastPlayed, null);
  assert.equal(result.memoryUnavailable, true);
  assert.equal(result.roads[0].episodes[0].id, 'ep1');
  assert.equal(await readFile(file, 'utf8'), 'invalid-json', 'never overwrite unreadable user history');
});

test('TV history records confirmed playback once, not loading or failed preparations', async () => {
  const history = createRecentHistory({ file: null });
  const mediaId = 'anime-' + 'a'.repeat(32);
  let recorded = 0;
  const controller = createController({ discovery: { stream: id => id === mediaId ? {
    animeTitle: 'A title · with separator', episodeName: '第08集', title: 'A title · with separator · 第08集'
  } : null }, onPlayback: async item => { recorded++; await history.record(item); } });
  const { session } = controller.register({ clientId: 'history-tv' });
  controller.poll(session, { status: 'loading', mediaId });
  controller.poll(session, { status: 'error', mediaId });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await history.list(), []);
  controller.poll(session, { status: 'playing', mediaId });
  controller.poll(session, { status: 'paused', mediaId });
  controller.poll(session, { status: 'playing', mediaId });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recorded, 1);
  assert.equal((await history.list())[0].title, 'A title · with separator');
  assert.equal((await history.list())[0].episode, '第08集');
});

test('phone playback history accepts only server-known streams and protects the write origin', async t => {
  const id = 'anime-' + 'b'.repeat(32);
  const history = createRecentHistory({ file: null });
  const server = createApp({ recentHistory: history, discovery: { close: async () => {},
    stream: value => value === id ? { title: 'Lycoris Recoil · 第01集', provider: 'AGE' } : null } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (body, headers = {}) => fetch(base + '/api/controller/recent', { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ streamId: 'not-a-stream', title: 'Forged title' })).status, 404);
  assert.equal((await post({ streamId: id }, { Origin: 'https://unrelated.example' })).status, 403);
  assert.equal((await post({ streamId: id, title: 'Forged title' })).status, 200);
  const rows = (await (await fetch(base + '/api/recent')).json()).items;
  assert.equal(rows.length, 1); assert.equal(rows[0].title, 'Lycoris Recoil'); assert.equal(rows[0].episode, '第01集');
});
