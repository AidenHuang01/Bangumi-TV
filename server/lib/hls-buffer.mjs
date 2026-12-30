import http from 'node:http';
import https from 'node:https';
import { readBody } from './discovery.mjs';

const MiB = 1024 * 1024;

// Only the production player opts in. A playlist by itself never starts a
// download. Follow actual segment requests, including after the player seeks.
export function createHlsBuffer(upstream, {
  parallel = 4, ahead = 30, maxBytes = 96 * MiB, maxSegment = 12 * MiB
} = {}) {
  const playlists = new Map();
  const options = { keepAlive: true, maxFreeSockets: parallel, timeout: 15000 };
  const agents = { 'http:': new http.Agent(options), 'https:': new https.Agent(options) };
  const stats = { hits: 0, joined: 0, misses: 0, failures: 0 };
  let window, idle, closed = false;

  function remember(id, base, text) {
    // Never speculate on live playlists, master playlists, byte ranges,
    // key URIs, init maps or alternate rendition attributes.
    if (closed || !text.includes('#EXT-X-ENDLIST') || !text.includes('#EXTINF:') ||
        /#EXT-X-(?:BYTERANGE|STREAM-INF|I-FRAMES-ONLY)/.test(text)) return;
    const urls = [], index = new Map();
    for (const line of text.split(/\r?\n/)) {
      const uri = line.trim();
      if (!uri || uri.startsWith('#')) continue;
      const url = new URL(uri, base).href;
      if (urls.length >= 10000 || /\.m3u8(?:[?#]|$)/i.test(url)) return;
      // Repeated bumpers have no unique position. Proxy only those on demand.
      index.set(url, index.has(url) ? -1 : urls.length);
      urls.push(url);
    }
    if (urls.length < 2) return;
    const key = id + '\n' + base;
    const previous = playlists.get(key);
    if (previous && previous === window?.list && previous.urls.length === urls.length &&
        urls.every((url, i) => url === previous.urls[i])) return;
    playlists.delete(key);
    playlists.set(key, { id, urls, index });
    while (playlists.size > 6) playlists.delete(playlists.keys().next().value);
  }

  function reset() {
    clearTimeout(idle);
    if (!window) return;
    for (const entry of window.entries.values()) entry.controller.abort();
    window.entries.clear();
    window = null;
  }

  async function download(state, index, entry) {
    const timer = setTimeout(() => entry.controller.abort(), 18000);
    try {
      const response = await upstream(state.list.urls[index], {
        source: state.source, method: 'GET', signal: entry.controller.signal, agents
      });
      const headers = response.headers, type = headers['content-type'] || 'application/octet-stream';
      const length = Number(headers['content-length']);
      if (response.status !== 200 || headers['content-range'] || length > maxSegment ||
          (headers['content-encoding'] && headers['content-encoding'] !== 'identity') ||
          /text\/|json|mpegurl|xml/i.test(type)) {
        response.stream.destroy();
        return null;
      }
      const bytes = await readBody(response, maxSegment);
      if (!bytes.length || (Number.isFinite(length) && bytes.length !== length) ||
          entry.controller.signal.aborted || state !== window) return null;
      entry.data = { bytes, type };
      state.bytes += bytes.length;
      return entry.data;
    } catch {
      // A failed speculative request must not poison normal on-demand playback.
      return null;
    } finally {
      clearTimeout(timer);
      state.running--;
      if (!entry.data && !entry.controller.signal.aborted) stats.failures++;
      if (window === state) pump(state);
    }
  }

  function pump(state) {
    while (state.running < parallel && state.next <= state.position + ahead &&
           state.next < state.list.urls.length && state.bytes + (state.running + 1) * maxSegment <= maxBytes) {
      const index = state.next++;
      if (state.list.index.get(state.list.urls[index]) === -1) continue;
      const entry = { controller: new AbortController() };
      state.entries.set(index, entry);
      state.running++;
      entry.promise = download(state, index, entry);
    }
  }

  function take(source, url) {
    if (closed) return null;
    const list = [...playlists.values()].find(p => p.id === source.id && p.index.get(url) >= 0);
    if (!list) return null;
    const position = list.index.get(url);
    if (window?.list !== list || position < window.position - 2 || position > window.position + ahead) {
      reset();
      window = { list, source, position, next: position + 1, running: 0, bytes: 0, entries: new Map() };
    }
    clearTimeout(idle);
    idle = setTimeout(reset, 120000);
    idle.unref();
    window.position = Math.max(window.position, position);
    window.next = Math.max(window.next, position + 1);
    for (const [i, old] of window.entries) {
      if (i >= window.position - 2) continue;
      old.controller.abort();
      window.bytes -= old.data?.bytes.length || 0;
      window.entries.delete(i);
    }
    const entry = window.entries.get(position);
    if (entry?.data) stats.hits++;
    else if (entry) stats.joined++;
    else stats.misses++;
    pump(window);
    return entry?.promise || null;
  }

  return { remember, take,
    status: () => ({ ...stats, running: window?.running || 0, bytes: window?.bytes || 0 }),
    close() {
      closed = true;
      reset();
      playlists.clear();
      for (const agent of Object.values(agents)) agent.destroy();
    }
  };
}
