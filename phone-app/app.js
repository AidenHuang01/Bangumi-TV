(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let state = null, show = null, searchGeneration = 0, requestGeneration = 0;
  let stateBusy = false, noticeTimer, queueSignature = '';
  let recentSignature = '', recentBusy = false;
  let stateAvailable = false, seekDrag = null, pendingSeek = null;
  let mode = 'remote', phoneItem = null, hls = null, phoneGeneration = 0, phoneDanmakuVersion = '', phoneDanmakuBusy = false, phoneBuffering = true;
  const phoneVideo = $('phone-video');
  const phoneDanmaku = window.BangumiDanmaku ? new window.BangumiDanmaku($('phone-danmaku')) : null;
  function syncPhoneDanmaku(discontinuity = false) {
    if (!phoneDanmaku || !phoneItem) return;
    phoneDanmaku.tick(phoneVideo.currentTime * 1000, phoneVideo.paused || phoneVideo.seeking ||
      phoneBuffering || phoneVideo.readyState < 3 || mode !== 'player' || document.hidden, discontinuity);
  }
  phoneVideo.addEventListener('pause', () => syncPhoneDanmaku());
  phoneVideo.addEventListener('ended', () => syncPhoneDanmaku());
  phoneVideo.addEventListener('waiting', () => { phoneBuffering = true; syncPhoneDanmaku(); });
  phoneVideo.addEventListener('seeking', () => { phoneBuffering = true; syncPhoneDanmaku(true); });
  phoneVideo.addEventListener('seeked', () => { phoneBuffering = phoneVideo.readyState < 3; syncPhoneDanmaku(true); });
  phoneVideo.addEventListener('timeupdate', () => syncPhoneDanmaku());
  document.addEventListener('visibilitychange', () => syncPhoneDanmaku(true));
  function showAutoDanmaku(data, target) {
    const message = data?.message || '播放后自动获取弹幕，视频不会因此暂停。';
    $(target === 'phone' ? 'phone-danmaku-state' : 'tv-danmaku-state').textContent = message;
    if ((target === 'phone') === (mode === 'player')) $('danmaku-auto-status').textContent = message;
  }
  function setMode(value) {
    const changed = mode !== value;
    mode = value;
    $('tv-controls').hidden = value !== 'remote'; $('phone-player-panel').hidden = value !== 'player';
    $('mode-remote').classList.toggle('selected', value === 'remote'); $('mode-player').classList.toggle('selected', value === 'player');
    if (value === 'remote') { if (!phoneItem) phoneGeneration++; phoneVideo.pause(); if (hls) hls.stopLoad(); }
    else if (hls) hls.startLoad(-1);
    syncPhoneDanmaku();
    if (show && changed) renderEpisodes();
  }
  function stopPhone() {
    if (phoneItem?.id) api('/api/controller/danmaku', { method: 'POST',
      body: JSON.stringify({ action: 'auto-stop', streamId: phoneItem.id }) }).catch(() => {});
    phoneGeneration++; phoneItem = null; phoneDanmakuVersion = ''; phoneBuffering = true;
    if (hls) { hls.destroy(); hls = null; }
    phoneVideo.pause(); phoneVideo.removeAttribute('src'); phoneVideo.load();
    if (phoneDanmaku) phoneDanmaku.clear();
    $('phone-status').textContent = '手机播放已停止。';
  }
  async function refreshPhoneDanmaku() {
    if (!phoneDanmaku || !phoneItem?.danmakuPath || phoneDanmakuBusy) return;
    const item = phoneItem;
    phoneDanmakuBusy = true;
    try {
      const data = await api(item.danmakuPath + '?client=phone&version=' + encodeURIComponent(phoneDanmakuVersion));
      if (item !== phoneItem) return;
      if (!data.unchanged) phoneDanmaku.setData(data.comments);
      phoneDanmaku.configure(data); phoneDanmakuVersion = data.version;
      showAutoDanmaku(data.automatic, 'phone');
    } catch { /* Danmaku is optional and cannot stop playback. */ }
    finally { phoneDanmakuBusy = false; }
  }
  async function startPhone(item, position = 0) {
    if (!item?.streamPath?.startsWith('/stream/')) throw new Error('Invalid Mac video stream');
    stopPhone(); setMode('player'); phoneItem = item;
    const generation = phoneGeneration;
    $('phone-title').textContent = item.title; $('phone-status').textContent = 'Loading…';
    phoneVideo.onloadedmetadata = () => {
      if (generation !== phoneGeneration) return;
      if (position > 0) { try { phoneVideo.currentTime = Math.min(position / 1000, Math.max(0, phoneVideo.duration - 1)); } catch {} }
    };
    let recorded = false;
    phoneVideo.onplaying = () => {
      if (generation !== phoneGeneration) return;
      phoneBuffering = false; syncPhoneDanmaku();
      $('phone-status').textContent = '正在手机播放 · 原始画质';
      if (!recorded && /^anime-[a-f0-9]{32}$/.test(item.id || '')) {
        recorded = true;
        api('/api/controller/recent', { method: 'POST', body: JSON.stringify({ streamId: item.id }) })
          .then(result => renderRecent(result.items)).catch(() => { recorded = false; });
      }
    };
    phoneVideo.onerror = () => { if (generation === phoneGeneration) { phoneBuffering = true; syncPhoneDanmaku(); $('phone-status').textContent = '手机无法解码或来源读取失败，请换一条播放线路。'; } };
    const play = () => {
      if (generation !== phoneGeneration || mode !== 'player') return;
      const promise = phoneVideo.play();
      if (promise?.catch) promise.catch(() => { if (generation === phoneGeneration) $('phone-status').textContent = '视频已就绪，点击播放器的播放按钮开始。'; });
    };
    if (item.format === 'hls' && !phoneVideo.canPlayType('application/vnd.apple.mpegurl')) {
      if (!window.Hls?.isSupported()) throw new Error('This browser cannot play HLS. Try Safari or a current Chrome browser.');
      hls = new window.Hls({ maxBufferLength: 30 });
      hls.on(window.Hls.Events.MANIFEST_PARSED, play);
      hls.on(window.Hls.Events.ERROR, (_event, data) => {
        if (generation === phoneGeneration && data.fatal) { phoneBuffering = true; syncPhoneDanmaku(); $('phone-status').textContent = 'HLS playback failed: ' + data.details + '. Try another playback source.'; }
      });
      hls.loadSource(item.streamPath); hls.attachMedia(phoneVideo);
    } else { phoneVideo.src = item.streamPath; play(); }
    refreshPhoneDanmaku();
  }
  async function playEpisodeOnPhone(episode) {
    stopPhone(); setMode('player');
    const generation = phoneGeneration;
    $('phone-status').textContent = '正在解析 ' + episode.name + '，最多约 52 秒…';
    try {
      const result = await api('/api/resolve/' + episode.id, {}, 60000);
      if (generation !== phoneGeneration || mode !== 'player') return;
      await startPhone(result.item);
    } catch (error) {
      if (generation === phoneGeneration) $('phone-status').textContent = error.message;
      throw error;
    }
  }
  $('mode-remote').onclick = () => setMode('remote'); $('mode-player').onclick = () => setMode('player');
  $('phone-stop').onclick = stopPhone;
  $('watch-current').onclick = async () => {
    try { if (!state?.media) throw new Error('当前没有可继续的视频，请在下方选集。'); await startPhone(state.media, state.tv.position); }
    catch (error) { notice(error.message, true); }
  };
  // Clock samples only; the shared renderer owns the independent RAF animation.
  setInterval(syncPhoneDanmaku, 250);
  setInterval(refreshPhoneDanmaku, 5000);
  function notice(text, error = false) {
    clearTimeout(noticeTimer); $('notice').textContent = text; $('notice').classList.toggle('error', error);
    noticeTimer = setTimeout(() => { $('notice').textContent = ''; }, error ? 9000 : 5000);
  }
  async function api(path, options = {}, timeout = 22000) {
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeout);
    try {
      const response = await fetch(path, { ...options, signal: abort.signal,
        headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Server error ' + response.status);
      }
      return result;
    } catch (error) { if (error.name === 'AbortError') throw new Error('The Mac took too long to respond. Try again.'); throw error; }
    finally { clearTimeout(timer); }
  }
  function time(milliseconds) {
    const seconds = Math.max(0, Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1000));
    return (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' + String(Math.floor(seconds / 60) % 60).padStart(2, '0') : Math.floor(seconds / 60)) + ':' + String(seconds % 60).padStart(2, '0');
  }
  function seekReady(value = state) {
    return stateAvailable && value?.tvOnline && value.seekContext && value.seekAvailable !== false &&
      !['resolving', 'preparing', 'loading'].includes(value.phase) && ['playing', 'paused'].includes(value.tv.status) &&
      Number.isFinite(value.tv.duration) && value.tv.duration > 1000;
  }
  function renderProgress(value = state) {
    if (!value) return;
    const slider = $('seek-position'), ready = seekReady(value), context = value.seekContext;
    if (seekDrag && (!ready || seekDrag.context !== context)) seekDrag = null;
    if (pendingSeek) {
      const reported = value.tv.seek, changed = JSON.stringify(reported || null) !== pendingSeek.previousSeek;
      const ownResult = changed && reported && Math.abs(reported.target - pendingSeek.target) < 3500;
      if (!ready || pendingSeek.context !== context) pendingSeek = null;
      else if (ownResult && ['done', 'error'].includes(reported.state)) {
        pendingSeek = null;
        if (reported.state === 'error') notice(reported.error || '电视跳转失败，请换一条线路重试。', true);
      } else if (Math.abs(value.tv.position - pendingSeek.target) < 1000 && reported?.state !== 'seeking') pendingSeek = null;
      else if (Date.now() > pendingSeek.expires) { pendingSeek = null; notice('电视尚未确认跳转，请检查电视状态后重试。', true); }
    }
    const duration = seekDrag?.duration || value.tv.duration || 0, maximum = Math.max(0, duration - 1000);
    const position = Math.max(0, Math.min(maximum, seekDrag?.target ?? pendingSeek?.target ?? value.tv.position ?? 0));
    slider.max = String(Math.max(1, maximum)); slider.value = String(position);
    slider.style.setProperty('--seek-percent', maximum > 0 ? Math.min(100, 100 * position / maximum) + '%' : '0%');
    slider.setAttribute('aria-valuetext', time(position) + ' / ' + time(duration));
    slider.disabled = !ready || !!pendingSeek || value.tv.seek?.state === 'seeking';
    $('playback-time').textContent = time(position) + ' / ' + time(duration);
    $('seek-hint').textContent = seekDrag ? '松手跳转至 ' + time(position) : pendingSeek ? '正在请求电视跳转至 ' + time(position) + '…' :
      !ready ? '电视离线、正在加载或时长未知时无法拖动。' : value.tv.seek?.state === 'seeking' ? '电视正在跳转，请稍候…' : '拖动快进／回退，松手后跳转。';
  }
  function beginSeekDrag() {
    if (!seekReady() || pendingSeek || state.tv.seek?.state === 'seeking') return false;
    seekDrag ||= { context: state.seekContext, duration: state.tv.duration, target: state.tv.position, changed: false };
    return true;
  }
  function cancelSeekDrag() { seekDrag = null; renderProgress(); }
  const seekSlider = $('seek-position');
  seekSlider.onpointerdown = () => { beginSeekDrag(); };
  seekSlider.oninput = () => {
    if (!beginSeekDrag()) { renderProgress(); return; }
    seekDrag.target = Math.round(Math.max(0, Math.min(seekDrag.duration - 1000, Number(seekSlider.value))));
    seekDrag.changed = true; renderProgress();
  };
  seekSlider.onpointercancel = cancelSeekDrag;
  seekSlider.onpointerup = () => { if (seekDrag && !seekDrag.changed) cancelSeekDrag(); };
  seekSlider.onblur = cancelSeekDrag;
  seekSlider.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); cancelSeekDrag(); } };
  seekSlider.onchange = async () => {
    if (!seekDrag?.changed) { cancelSeekDrag(); return; }
    const drag = seekDrag; seekDrag = null;
    if (!seekReady() || state.seekContext !== drag.context || pendingSeek) { renderProgress(); return; }
    const pending = { context: drag.context, target: drag.target, previousSeek: JSON.stringify(state.tv.seek || null), expires: Date.now() + 20000 };
    pendingSeek = pending; renderProgress();
    ['seek-back', 'seek-forward'].forEach(id => { $(id).disabled = true; });
    try {
      const result = await api('/api/controller/action', { method: 'POST', body: JSON.stringify({ action: 'seek', positionMs: drag.target, seekContext: drag.context }) }, 12000);
      if (pendingSeek === pending) renderState(result);
    } catch (error) {
      if (pendingSeek === pending) { pendingSeek = null; renderProgress(); notice(error.message, true); }
    }
  };
  function connection(online) {
    $('connection').textContent = online ? 'TV online' : 'TV offline';
    $('connection').classList.toggle('online', online);
  }
  function selectTab(value) {
    ['search', 'queue', 'reports'].forEach(name => {
      $(name + '-panel').hidden = value !== name;
      $(name + '-tab').classList.toggle('selected', value === name);
    });
    if (value === 'reports') loadReports();
    if (value === 'search') loadRecent();
  }
  function renderRecent(items) {
    items = Array.isArray(items) ? items.slice(0, 10) : [];
    const latest = items[0];
    $('last-watched').hidden = !latest;
    $('last-watched').textContent = latest ? '上次播放：《' + latest.title + '》 · ' + (latest.episode || '集数未记录') + '。点击下方最近播放可快速搜索。' : '';
    const signature = JSON.stringify(items);
    $('recent-status').textContent = items.length ? '点击片名，在所有来源中快速搜索。' : '播放后会显示在这里，最多保留 10 部。';
    if (signature === recentSignature) return;
    recentSignature = signature;
    $('recent-list').textContent = '';
    items.forEach(item => {
      const row = button('', async () => {
        selectTab('search'); $('query').value = item.title; $('provider').value = 'all';
        $('search-form').hidden = false; $('search-status').hidden = false;
        await $('search-form').onsubmit({ preventDefault() {} });
      }, 'recent-item');
      row.title = '搜索 ' + item.title;
      const title = document.createElement('strong'); title.textContent = item.title;
      const detail = document.createElement('small'); detail.textContent = '上次播放：' + [item.episode || '集数未记录', item.provider].filter(Boolean).join(' · ');
      row.append(title, detail); $('recent-list').appendChild(row);
    });
  }
  async function loadRecent() {
    if (recentBusy) return;
    recentBusy = true;
    try { renderRecent((await api('/api/recent', {}, 8000)).items); }
    catch { $('recent-status').textContent = '暂时无法加载最近播放。'; }
    finally { recentBusy = false; }
  }
  function button(label, callback, className) {
    const element = document.createElement('button'); element.type = 'button'; element.textContent = label;
    if (className) element.className = className;
    element.onclick = async () => {
      element.disabled = true;
      try { await callback(element); } catch (error) { notice(error.message, true); }
      finally { element.disabled = false; }
    };
    return element;
  }
  function renderState(value) {
    if (state && value.revision < state.revision) return;
    state = value; stateAvailable = true; connection(value.tvOnline); renderProgress(value);
    showAutoDanmaku(value.danmaku, 'tv');
    $('watch-current').disabled = !value.media;
    $('now-title').textContent = value.active?.title || value.tv.title || 'Nothing playing';
    const phaseStatus = { resolving: 'Finding the stream on your Mac… up to 45 seconds.',
      preparing: 'Preparing original-quality video for the TV on your Mac…', loading: 'Loading on the TV…' }[value.phase];
    $('now-status').textContent = value.error || (!value.tvOnline ? 'TV offline. Open the updated Bangumi TV app on the TV.' :
      phaseStatus || (pendingSeek ? '正在请求电视跳转至 ' + time(pendingSeek.target) + '…' : '') ||
      value.tv.seek?.error || (value.tv.seek?.state === 'seeking' ? 'Seeking on TV…' : '') ||
      (value.tv.status === 'playing' ? 'Playing on TV' :
      value.tv.status === 'paused' ? 'Paused on TV' : 'Ready. Choose an episode or play the queue.'));
    $('toggle-play').textContent = value.tv.status === 'paused' ? 'Resume' : 'Pause';
    const playable = value.tvOnline && !['resolving', 'preparing', 'loading'].includes(value.phase) && ['playing', 'paused'].includes(value.tv.status);
    ['toggle-play', 'seek-back', 'seek-forward'].forEach(id => { $(id).disabled = !playable; });
    if (pendingSeek || value.tv.seek?.state === 'seeking') ['seek-back', 'seek-forward'].forEach(id => { $(id).disabled = true; });
    $('stop').disabled = !value.tvOnline;
    $('play-next').disabled = !value.tvOnline || !value.queue.length || ['resolving', 'preparing'].includes(value.phase);
    $('clear-queue').disabled = !value.queue.length;
    $('queue-count').textContent = value.queue.length;
    const signature = JSON.stringify(value.queue);
    if (signature !== queueSignature) {
      queueSignature = signature; $('queue').textContent = '';
      if (!value.queue.length) { const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'Your queue is empty. Add episodes from Find titles.'; $('queue').appendChild(empty); }
      value.queue.forEach((item, index) => {
        const row = document.createElement('div'); row.className = 'queue-item';
        const title = document.createElement('p'); title.textContent = (index + 1) + '. ' + item.title;
        const actions = document.createElement('div'); actions.className = 'queue-actions';
        const up = button('↑ Up', () => action({ action: 'move', id: item.id, direction: -1 })); up.disabled = index === 0;
        const down = button('↓ Down', () => action({ action: 'move', id: item.id, direction: 1 })); down.disabled = index === value.queue.length - 1;
        actions.append(up, down, button('Remove', () => action({ action: 'remove', id: item.id })));
        row.append(title, actions); $('queue').appendChild(row);
      });
    }
  }
  async function updateState() {
    if (stateBusy) return;
    stateBusy = true;
    try {
      renderState(await api('/api/controller/state', {}, 8000));
    } catch (error) {
      stateAvailable = false; seekDrag = null; pendingSeek = null; renderProgress();
      $('connection').textContent = 'Mac disconnected'; $('connection').classList.remove('online'); $('now-status').textContent = error.message;
      ['toggle-play', 'seek-back', 'seek-forward', 'stop', 'play-next'].forEach(id => { $(id).disabled = true; });
    }
    finally { stateBusy = false; }
  }
  async function action(value) {
    renderState(await api('/api/controller/action', { method: 'POST', body: JSON.stringify(value) }, 12000));
  }
  function playingMedia() { return mode === 'player' ? phoneItem : state?.media; }
  async function danmakuAction(input) {
    return api('/api/controller/danmaku', { method: 'POST', body: JSON.stringify(input) }, 25000);
  }
  $('danmaku-retry').onclick = async () => {
    const media = playingMedia();
    if (!media?.id) return notice('请先播放对应的那一集。', true);
    $('danmaku-retry').disabled = true;
    try { showAutoDanmaku(await danmakuAction({ action: 'auto-retry', streamId: media.id, client: mode === 'player' ? 'phone' : 'tv' }), mode === 'player' ? 'phone' : 'tv'); }
    catch (error) { notice(error.message, true); }
    finally { $('danmaku-retry').disabled = false; }
  };
  $('danmaku-save').onclick = async () => {
    try { await danmakuAction({ action: 'settings', enabled: $('danmaku-enabled').checked, offset: Number($('danmaku-offset').value) }); notice('Danmaku settings applied.'); }
    catch (error) { notice(error.message, true); }
  };
  $('kazumi-cache-refresh').onclick = async () => {
    $('kazumi-cache-refresh').disabled = true;
    try {
      const data = await api('/api/controller/danmaku/kazumi-cache', {}, 50000);
      $('kazumi-cache-status').textContent = data.message;
      $('kazumi-cache-list').textContent = '';
      for (const cached of data.items || []) {
        $('kazumi-cache-list').appendChild(button(cached.title + ' · 第' + cached.episode + '集 · ' + cached.provider, async () => {
          const media = playingMedia();
          if (!media?.id) throw new Error('请先在电视或手机播放对应的那一集，再选择弹幕。');
          const result = await danmakuAction({ action: 'kazumi-cache', streamId: media.id, cacheId: cached.id });
          notice('已转发 ' + result.count + ' 条官方 Kazumi 弹幕到当前视频。');
          refreshPhoneDanmaku();
        }));
      }
    } catch (error) { notice(error.message, true); }
    finally { $('kazumi-cache-refresh').disabled = false; }
  };
  $('danmaku-file').onchange = async () => {
    const file = $('danmaku-file').files[0], media = playingMedia();
    if (!file) return;
    try {
      if (!media?.id) throw new Error('Start an episode first.');
      if (file.size > 4 * 1024 * 1024) throw new Error('Danmaku file limit: 4 MB');
      const result = await danmakuAction({ action: 'import', streamId: media.id, content: await file.text() });
      notice(result.count + ' comments imported for ' + media.title);
    } catch (error) { notice(error.message, true); }
    finally { $('danmaku-file').value = ''; }
  };
  $('danmaku-search').onclick = async () => {
    $('danmaku-search').disabled = true;
    try {
      const data = await api('/api/controller/danmaku/search?anime=' + encodeURIComponent($('danmaku-query').value), {}, 25000);
      $('danmaku-matches').textContent = '';
      function renderDanmakuEpisodes(anime, episodes) {
        $('danmaku-matches').textContent = '';
        for (const episode of episodes) $('danmaku-matches').appendChild(button(anime.animeTitle + ' · ' + episode.episodeTitle, async () => {
          const media = playingMedia(); if (!media?.id) throw new Error('Start an episode first.');
          const result = await danmakuAction({ action: 'attach', streamId: media.id, episodeId: episode.episodeId });
          notice(result.count + ' online comments loaded.');
        }));
        if (!episodes.length) $('danmaku-matches').textContent = 'No episodes found for this show.';
      }
      for (const anime of data.animes || []) {
        $('danmaku-matches').appendChild(button(anime.animeTitle + ' · Select episodes', async () => {
          const result = await api('/api/controller/danmaku/episodes?animeId=' + encodeURIComponent(anime.animeId), {}, 25000);
          renderDanmakuEpisodes(anime, result.bangumi?.episodes || []);
        }));
      }
      if (!$('danmaku-matches').children.length) $('danmaku-matches').textContent = 'No episodes found. Try a more specific title.';
    } catch (error) { notice(error.message, true); }
    finally { $('danmaku-search').disabled = false; }
  };
  function renderEpisodes() {
    if (!show) return;
    const road = show.roads[Number($('road').value) || 0]; $('episodes').textContent = '';
    $('episode-count').textContent = road.episodes.length + ' episodes';
    road.episodes.forEach(episode => {
      const row = document.createElement('div'); row.className = 'episode' + (episode.lastPlayed ? ' last-played' : '');
      const title = document.createElement('strong'); title.textContent = episode.name + (episode.lastPlayed ? ' · 上次播放' : '');
      const actions = document.createElement('div'); actions.className = 'actions';
      actions.append(button(mode === 'player' ? '在手机播放' : 'Play on TV', async () => {
        if (mode === 'player') await playEpisodeOnPhone(episode);
        else { await action({ action: 'play', episodeId: episode.id }); notice('Finding ' + episode.name + ' for your TV…'); }
      }, 'primary'),
        button('+ Queue', async () => { await action({ action: 'enqueue', episodeIds: [episode.id] }); notice(episode.name + ' added to the queue.'); }));
      row.append(title, actions); $('episodes').appendChild(row);
    });
  }
  let selectedResult;
  async function openShow(item, card) {
    selectedResult = card;
    const generation = ++requestGeneration;
    $('search-filters').hidden = true;
    $('results').hidden = true; $('episodes-panel').hidden = false;
    $('search-form').hidden = true; $('search-status').hidden = true;
    $('show-title').textContent = item.title + ' / ' + item.provider; $('show-status').textContent = 'Loading episodes…';
    $('show-memory').hidden = true; $('show-memory').textContent = '';
    $('episodes').textContent = ''; $('road').textContent = ''; $('queue-all').disabled = true; show = null;
    const value = await api('/api/shows/' + item.id);
    if (generation !== requestGeneration) return;
    show = value;
    $('show-memory').hidden = !value.lastPlayed && !value.memoryUnavailable;
    $('show-memory').textContent = value.memoryUnavailable ? '暂时无法读取观看记忆，不影响选集。' : value.lastPlayed ? '上次播放到：' + (value.lastPlayed.episode || '集数未记录') + '。不同来源的编号可能不同，请按集名确认。' : '';
    value.roads.forEach((road, index) => { const option = document.createElement('option'); option.value = index; option.textContent = road.name; $('road').appendChild(option); });
    $('show-status').textContent = '播放目标由顶部模式选择。Queue 加入电视的待播列表。';
    $('queue-all').disabled = false; renderEpisodes();
  }
  $('search-form').onsubmit = async event => {
    event.preventDefault(); const generation = ++searchGeneration; requestGeneration++;
    selectedResult = null;
    $('search-filters').textContent = ''; $('search-filters').hidden = false;
    $('search-button').disabled = true; $('episodes-panel').hidden = true; $('results').hidden = false; $('results').textContent = '';
    $('search-status').textContent = 'Searching sources…';
    try {
      const result = await api('/api/search?q=' + encodeURIComponent($('query').value.trim()) + '&provider=' + encodeURIComponent($('provider').value));
      if (generation !== searchGeneration) return;
      $('search-status').textContent = (result.items.length ? 'Choose a result.' : 'No results. Try another title or source.') + '\n' +
        result.providers.map(provider => provider.provider + ': ' + (provider.error || provider.count + ' results')).join(' · ');
      result.items.forEach(item => {
        const card = button('', async () => { try { await openShow(item, card); } catch (error) { $('show-status').textContent = error.message; } }, 'result');
        const title = document.createElement('strong'); title.textContent = item.title;
        const provider = document.createElement('span'); provider.textContent = window.BangumiSearch.caption(item);
        const cover = document.createElement('img'); cover.className = 'cover'; cover.alt = ''; cover.loading = 'lazy';
        cover.src = '/api/covers/' + item.id; cover.onerror = () => { cover.hidden = true; };
        const info = document.createElement('div'); info.append(title, provider);
        card.append(cover, info); $('results').appendChild(card);
      });
      window.BangumiSearch.filters($('search-filters'), $('results'), result.items);
    } catch (error) { if (generation === searchGeneration) $('search-status').textContent = error.message; }
    finally { if (generation === searchGeneration) $('search-button').disabled = false; }
  };
  $('back-results').onclick = () => {
    requestGeneration++; show = null; $('episodes-panel').hidden = true; $('results').hidden = false;
    $('search-form').hidden = false; $('search-status').hidden = false;
    $('search-filters').hidden = false;
    if (selectedResult) selectedResult.focus();
  };
  $('road').onchange = renderEpisodes;
  $('queue-all').onclick = async () => {
    if (!show) return;
    $('queue-all').disabled = true;
    try { await action({ action: 'enqueue', episodeIds: show.roads[Number($('road').value) || 0].episodes.map(episode => episode.id) }); notice('Episodes added in order.'); }
    catch (error) { notice(error.message, true); } finally { $('queue-all').disabled = false; }
  };
  $('search-tab').onclick = () => selectTab('search'); $('queue-tab').onclick = () => selectTab('queue');
  $('reports-tab').onclick = () => selectTab('reports');
  let reportGeneration = 0;
  async function showReport() {
    const id = $('report-select').value, generation = ++reportGeneration;
    if (!id) return;
    try {
      const report = await api('/api/reports/' + encodeURIComponent(id));
      if (generation !== reportGeneration) return;
      $('report-status').textContent = new Date(report.startedAt).toLocaleString() + ' · ' + report.status +
        (report.error ? '\n' + report.error : '') + (report.status !== 'completed' ? '\n报告尚未完成，可稍后刷新。' : '');
      $('report-results').textContent = '';
      for (const provider of report.providers || []) {
        const section = document.createElement('section'); section.className = 'panel';
        const heading = document.createElement('h3');
        heading.textContent = provider.id + ' · ' + provider.cases.filter(item => item?.outcome === 'passed').length + '/' + (report.expectedPerProvider || 10) + ' 通过';
        section.appendChild(heading);
        for (const result of provider.cases.filter(Boolean)) {
          const details = document.createElement('details'), label = document.createElement('summary'), description = document.createElement('p');
          const pending = result.outcome === 'catalogue-only';
          label.textContent = (result.outcome === 'passed' ? '✓ ' : pending ? '… ' : '✗ ') + result.query;
          description.className = 'hint';
          description.textContent = (result.error || (pending ? '目录已找到，等待视频测试' : '')) + '\n' + (result.attempts || []).map(a =>
            '线路 ' + a.road + ' · 第 ' + a.episode + ' · ' + (a.outcome === 'passed' ? a.format + ' / ' + a.bytes + ' bytes' : a.error) + ' · ' + a.elapsedSeconds + 's').join('\n');
          details.append(label, description); section.appendChild(details);
        }
        $('report-results').appendChild(section);
      }
    } catch (error) { if (generation === reportGeneration) $('report-status').textContent = error.message; }
  }
  async function loadReports() {
    try {
      const data = await api('/api/reports'), previous = $('report-select').value;
      $('report-select').textContent = '';
      for (const report of data.reports) {
        const option = document.createElement('option'); option.value = report.id;
        option.textContent = new Date(report.startedAt).toLocaleString() + ' · ' + report.status;
        $('report-select').appendChild(option);
      }
      if (data.reports.some(item => item.id === previous)) $('report-select').value = previous;
      if (!data.reports.length) { $('report-status').textContent = '还没有报告。首次测试完成后会显示在这里。'; return; }
      await showReport();
    } catch (error) { $('report-status').textContent = error.message; }
  }
  $('report-select').onchange = showReport; $('report-refresh').onclick = loadReports;
  const commands = { 'toggle-play': () => ({ action: state?.tv.status === 'paused' ? 'resume' : 'pause' }),
    'seek-back': () => ({ action: 'seek', seconds: -10 }), 'seek-forward': () => ({ action: 'seek', seconds: 10 }),
    stop: () => ({ action: 'stop' }), 'play-next': () => ({ action: 'next' }), 'clear-queue': () => ({ action: 'clear' }) };
  Object.entries(commands).forEach(([id, value]) => { $(id).onclick = async () => { $(id).disabled = true;
    try { await action(value()); } catch (error) { notice(error.message, true); } finally { await updateState(); } }; });
  async function init() {
    loadRecent();
    await updateState();
    try {
      const settings = await api('/api/controller/danmaku');
      $('danmaku-status').textContent = settings.engine === 'official-kazumi' ? settings.message + ' 已缓存的对应集会直接加载；失败时点“重新获取当前集弹幕”。下方在线搜索是备用来源。' : settings.engine === 'danmu_api' ? settings.message + ' 如匹配不正确，可在下方搜索并选择弹幕来源。' :
        '当前支持缓存弹幕转发；后台服务未连接时，可使用手动导入。';
      $('danmaku-enabled').checked = settings.enabled !== false;
      $('danmaku-offset').value = settings.offset || 0;
      $('danmaku-search').disabled = !(settings.manualConfigured ?? settings.configured);
    } catch (error) { $('danmaku-status').textContent = error.message; }
    try {
      const result = await api('/api/providers');
      result.providers.forEach(provider => { const option = document.createElement('option'); option.value = provider.id; option.textContent = provider.name; $('provider').appendChild(option); });
    } catch (error) { $('search-status').textContent = error.message; }
  }
  init(); setInterval(updateState, 2000);
  setInterval(() => { if (!document.hidden) loadRecent(); }, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { updateState(); loadRecent(); } });
}());
