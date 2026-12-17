(() => {
  const $ = selector => document.querySelector(selector);
  const startButton = $('#station-start');
  const stopButton = $('#station-stop');
  const closeButton = $('#station-close');
  const statusLabel = $('#station-state');
  const packetLabel = $('#station-packet-count');
  const mappedLabel = $('#station-located-count');
  const list = $('#station-list');
  const providerList = $('#station-providers');
  const panel = $('#station-modal');
  if (!startButton || !window.go?.main?.App) return;

  const stationNote = $('.station-footnote');
  if (stationNote) stationNote.textContent = 'Rolling 0.5-second STA / 10-second LTA on each station waveform, with a 10-second warm-up. Activity is not earthquake confirmation; it does not issue EEW or play audio. Markers clear after 60 seconds without renewed activity.';

  let snapshot = { state: 'stopped', message: 'Standby · no stream connected', packets: 0, stations: [] };
  let stationSourceReady = false;
  let lastDraw = '';
  let alertFlashTimer = 0;
  let alertFlashOn = true;
  const app = window.go.main.App;

  function escapeText(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); }
  function currentLevel(station) {
    const last = Date.parse(station.lastSeen || '');
    return Number.isFinite(last) && Date.now() - last <= 60_000 ? Math.max(0, Math.min(5, Number(station.level) || 0)) : 0;
  }
  function setStatus(data) {
    snapshot = data || snapshot;
    const active = ['connecting', 'streaming', 'retrying'].includes(snapshot.state);
    startButton.disabled = active;
    stopButton.disabled = !active;
    statusLabel.textContent = snapshot.message || snapshot.state || 'Standby';
    statusLabel.dataset.state = snapshot.state || 'stopped';
    packetLabel.textContent = Number(snapshot.packets || 0).toLocaleString();
    renderProviders(snapshot.providers || []);
    renderStations(snapshot.stations || []);
    updateStationMap(snapshot.stations || []);
  }

  function renderStations(stations) {
    const mapped = stations.filter(station => station.located);
    mappedLabel.textContent = `${mapped.length} mapped`;
    const visible = [...stations].sort((a, b) => Date.parse(b.lastSeen || 0) - Date.parse(a.lastSeen || 0)).slice(0, 80);
    list.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.textContent = snapshot.state === 'stopped' ? 'Press Connect all providers to start live station feeds.' : 'Waiting for live waveform packets…';
      list.append(empty);
      return;
    }
    for (const station of visible) {
      const row = document.createElement('div');
      row.className = 'station-row';
      const code = document.createElement('b');
      code.textContent = station.id;
      const channel = document.createElement('span');
      channel.textContent = station.channel || 'BHZ';
      const packets = document.createElement('small');
      const level = currentLevel(station);
      packets.textContent = `${level ? `Activity level ${level} · ` : ''}${Number(station.packets || 0).toLocaleString()} packets${station.located ? ` · ${Number(station.latitude).toFixed(2)}, ${Number(station.longitude).toFixed(2)}` : ' · locating…'}`;
      row.append(code, channel, packets);
      list.append(row);
    }
  }

  let allProviders = [];
  function renderProviders(statuses) {
    const byID = new Map(statuses.map(item => [item.id || item.ID, item]));
    providerList.replaceChildren();
    for (const provider of allProviders) {
      const id = provider.ID || provider.id;
      const status = byID.get(id);
      const row = document.createElement('div');
      row.className = `station-provider-row ${status?.state || 'stopped'}`;
      const name = document.createElement('b');
      name.textContent = provider.Name || provider.name;
      const state = document.createElement('span');
      state.textContent = status?.state || 'stopped';
      const packets = document.createElement('small');
      packets.textContent = status ? `${Number(status.packets || 0).toLocaleString()} packets · ${status.message || ''}` : `${provider.Host || provider.host}:${provider.Port || provider.port}`;
      row.append(name, state, packets);
      providerList.append(row);
    }
  }

  function addMapLayers(map) {
    if (stationSourceReady || !map?.isStyleLoaded?.()) return;
    if (!map.hasImage('weq-station-triangle')) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.moveTo(12, 2); ctx.lineTo(22, 21); ctx.lineTo(2, 21); ctx.closePath(); ctx.fill();
      map.addImage('weq-station-triangle', ctx.getImageData(0, 0, 24, 24), { pixelRatio: 2 });
    }
    if (!map.hasImage('weq-station-outline')) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const ctx = canvas.getContext('2d');
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.strokeRect(3, 3, 18, 18);
      map.addImage('weq-station-outline', ctx.getImageData(0, 0, 24, 24), { pixelRatio: 2 });
    }
    if (!map.getSource('weq-live-stations')) map.addSource('weq-live-stations', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    if (!map.getLayer('weq-live-station-markers')) map.addLayer({
      id: 'weq-live-station-markers', type: 'symbol', source: 'weq-live-stations',
      layout: { 'icon-image': 'weq-station-triangle', 'icon-size': ['interpolate', ['linear'], ['zoom'], 1, .42, 5, .62, 9, .85], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': ['match', ['get', 'level'], 1, '#35e67f', 2, '#ffd93d', 3, '#ff962e', 4, '#ff433d', 5, '#ad57ff', '#328cff'], 'icon-opacity': .96 }
    });
    if (!map.getLayer('weq-live-station-alert-outlines')) map.addLayer({
      id: 'weq-live-station-alert-outlines', type: 'symbol', source: 'weq-live-stations', filter: ['>=', ['get', 'level'], 1],
      layout: { 'icon-image': 'weq-station-outline', 'icon-size': ['interpolate', ['linear'], ['zoom'], 1, .8, 5, 1.2, 9, 1.6], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': ['match', ['get', 'level'], 1, '#35e67f', 2, '#ffd93d', 3, '#ff962e', 4, '#ff433d', 5, '#ff433d', '#35e67f'], 'icon-opacity': 1 }
    });
    stationSourceReady = true;
    map.on('click', 'weq-live-station-markers', event => {
      const props = event.features?.[0]?.properties;
      if (!props) return;
      const tip = $('#map-hover');
      const rect = map.getContainer().getBoundingClientRect();
      tip.style.left = `${Math.min(rect.left + event.point.x + 12, innerWidth - 220)}px`;
      tip.style.top = `${Math.min(rect.top + event.point.y + 12, innerHeight - 80)}px`;
      tip.innerHTML = `<b>${escapeText(props.station)}</b>${escapeText(props.provider)} · ${escapeText(props.channel)} · level ${Number(props.level)} · ${Number(props.packets).toLocaleString()} packets`;
      tip.classList.add('show');
    });
    map.on('mouseenter', 'weq-live-station-markers', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'weq-live-station-markers', () => { map.getCanvas().style.cursor = 'grab'; });
  }

  function updateStationMap(stations) {
    const map = window.adm1Map;
    if (!map) return;
    if (!stationSourceReady) addMapLayers(map);
    const source = map.getSource('weq-live-stations');
    if (!source) return;
    const features = stations.filter(station => station.located && Number.isFinite(Number(station.longitude)) && Number.isFinite(Number(station.latitude))).map(station => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [Number(station.longitude), Number(station.latitude)] },
      properties: { station: station.id, provider: station.provider, channel: station.channel, packets: station.packets, level: currentLevel(station) }
    }));
    syncAlertFlash(features.some(feature => feature.properties.level > 0), map);
    const stamp = JSON.stringify(features.map(f => [f.properties.station, f.geometry.coordinates, f.properties.packets, f.properties.level]));
    if (stamp !== lastDraw) {
      lastDraw = stamp;
      source.setData({ type: 'FeatureCollection', features });
    }
  }

  function syncAlertFlash(hasAlerts, map) {
    const layer = 'weq-live-station-alert-outlines';
    if (hasAlerts && !alertFlashTimer && map.getLayer(layer)) {
      alertFlashOn = true;
      alertFlashTimer = setInterval(() => {
        if (!map.getLayer(layer)) return;
        alertFlashOn = !alertFlashOn;
        map.setPaintProperty(layer, 'icon-opacity', alertFlashOn ? 1 : .12);
      }, 500);
    } else if (!hasAlerts && alertFlashTimer) {
      clearInterval(alertFlashTimer);
      alertFlashTimer = 0;
      if (map.getLayer(layer)) map.setPaintProperty(layer, 'icon-opacity', 1);
    }
  }

  async function loadProviders() {
    try {
      const raw = await app.GetStationProviders();
      allProviders = JSON.parse(raw || '[]');
      renderProviders(snapshot.providers || []);
      statusLabel.textContent = `${allProviders.length} public station providers available`;
    } catch (error) {
      statusLabel.textContent = `Could not load provider list: ${error.message || error}`;
    }
  }

  startButton.addEventListener('click', async () => {
    startButton.disabled = true;
    statusLabel.textContent = 'Opening all SeedLink provider connections…';
    try { await app.StartAllStationStreams(); }
    catch (error) { startButton.disabled = false; statusLabel.textContent = `Could not start provider streams: ${error.message || error}`; }
  });
  stopButton.addEventListener('click', async () => {
    try { await app.StopStationStream(); setStatus(JSON.parse(await app.GetStationSnapshot())); }
    catch (error) { statusLabel.textContent = `Could not stop stream: ${error.message || error}`; }
  });
  closeButton?.addEventListener('click', () => panel.classList.remove('open'));
  panel?.addEventListener('click', event => { if (event.target === panel) panel.classList.remove('open'); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') panel?.classList.remove('open'); });

  async function poll() {
    if (snapshot.state === 'stopped' && !alertFlashTimer) return;
    try { setStatus(JSON.parse(await app.GetStationSnapshot())); } catch (_) { /* retry next poll */ }
  }
  loadProviders();
  setInterval(poll, 1800);
  window.addEventListener('resize', () => { if (window.adm1Map) window.adm1Map.resize(); });
  if (window.adm1Map) window.adm1Map.on('load', () => addMapLayers(window.adm1Map));
  const waitForMap = setInterval(() => {
    if (window.adm1Map?.isStyleLoaded?.()) { addMapLayers(window.adm1Map); clearInterval(waitForMap); }
  }, 500);
})();
