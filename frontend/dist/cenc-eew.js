(() => {
  const FEED = 'https://api.wolfx.jp/cenc_eew.json';
  const SOCKET = 'wss://ws-api.wolfx.jp/cenc_eew';
  const MAX_AGE_SECONDS = 600;
  const INACTIVITY_MS = 3 * 60 * 1000;
  const P_SPEED = 6;
  const S_SPEED = 3.5;
  const EMPTY = {type: 'FeatureCollection', features: []};
  const sWaveColor = magnitude => {
    if (magnitude >= 7) return '#a855f7';
    if (magnitude >= 6) return '#ef4444';
    if (magnitude >= 5) return '#ff963b';
    if (magnitude >= 4) return '#f5d547';
    if (magnitude >= 3) return '#34c759';
    return '#ffa348';
  };
  let active = null;
  let lastKey = '';
  let pollBusy = false;
  let socket = null;
  let socketRetry = 1000;
  let reconnectTimer = 0;
  let fallbackTimer = 0;
  let animationTimer = 0;
  let inactivityTimer = 0;
  let lastReportUpdateAt = 0;

  const panel = document.createElement('aside');
  panel.id = 'cenc-eew-panel';
  panel.className = 'cenc-eew-panel';
  panel.setAttribute('aria-live', 'assertive');
  panel.innerHTML = `
    <div class="cenc-eew-tabs"><span class="active">CENC EEW</span><span>Earthquake early warning</span><span>Wolfx relay</span></div>
    <header><div><small>CHINA EARTHQUAKE EARLY WARNING</small><p>CENC · LIVE PRELIMINARY ESTIMATE</p></div><b id="cenc-eew-elapsed">0s</b></header>
    <h2 id="cenc-eew-location">—</h2>
    <p class="cenc-eew-date" id="cenc-eew-time">—</p>
    <div class="cenc-eew-stats"><div><small>Magnitude</small><strong id="cenc-eew-magnitude">—</strong></div><div><small>Depth</small><strong id="cenc-eew-depth">—</strong></div><div><small>Estimated intensity</small><strong id="cenc-eew-intensity">—</strong></div></div>
    <div class="cenc-eew-wave-status"><span><i class="p"></i>P wave <b id="cenc-eew-p-radius">—</b></span><span><i class="s"></i>S wave <b id="cenc-eew-s-radius">—</b></span></div>
    <p class="cenc-eew-summary">CENC earthquake early-warning parameters are preliminary and may be revised.</p>
    <small class="cenc-eew-issued" id="cenc-eew-issued">Report —</small>
    <div class="cenc-eew-rule"></div><h3>Earthquake early warning</h3>
    <p class="cenc-eew-note">P- and S-wave fronts use a simplified homogeneous-earth model. They are visual estimates, not observed shaking boundaries. Data is relayed by Wolfx.</p>`;
  document.body.append(panel);

  function parseTime(value) {
    const text = String(value || '').trim().replaceAll('/', '-').replace(' ', 'T');
    if (!text) return NaN;
    return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}+08:00`);
  }

  function normalize(raw) {
    const item = raw?.data && typeof raw.data === 'object' ? raw.data : raw;
    const originMs = parseTime(item?.OriginTime ?? item?.originTime);
    const lat = Number(item?.Latitude ?? item?.latitude);
    const lon = Number(item?.Longitude ?? item?.longitude);
    const magnitude = Number(item?.Magnitude ?? item?.magnitude);
    const depthValue = Number(item?.Depth ?? item?.depth);
    if (!String(item?.EventID ?? item?.eventId ?? '').trim() || !Number.isFinite(originMs) || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(magnitude)) return null;
    return {eventId: String(item.EventID ?? item.eventId), reportId: String(item.ID ?? item.id ?? ''), reportNum: Number(item.ReportNum ?? item.reportNum) || 1, reportTime: String(item.ReportTime ?? item.reportTime ?? ''), originMs, lat, lon, magnitude, depth: Number.isFinite(depthValue) && depthValue >= 0 ? depthValue : 0, location: String(item.HypoCenter ?? item.hypocenter ?? item.placeName ?? 'China region'), intensity: String(item.MaxIntensity ?? item.maxIntensity ?? '—')};
  }

  function waveRadius(seconds, depth, speed) {
    const travelled = Math.max(0, seconds) * speed;
    return travelled > depth ? Math.sqrt(travelled * travelled - depth * depth) : 0;
  }

  function waveCircle(center, radius) {
    const rad = Math.PI / 180, lat = center[1] * rad, lon = center[0] * rad, angular = radius / 6371;
    const points = [];
    for (let index = 0; index <= 128; index++) {
      const bearing = index / 128 * Math.PI * 2;
      const outLat = Math.asin(Math.sin(lat) * Math.cos(angular) + Math.cos(lat) * Math.sin(angular) * Math.cos(bearing));
      const outLon = lon + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat), Math.cos(angular) - Math.sin(lat) * Math.sin(outLat));
      points.push([outLon / rad, outLat / rad]);
    }
    return points;
  }

  function waveData(report, now = Date.now()) {
    if (!report) return EMPTY;
    const seconds = (now - report.originMs) / 1000;
    if (seconds < 0 || seconds > MAX_AGE_SECONDS) return EMPTY;
    const features = [];
    const sColor = sWaveColor(report.magnitude);
    for (const [wave, speed] of [['P', P_SPEED], ['S', S_SPEED]]) {
      const radius = waveRadius(seconds, report.depth, speed);
      if (radius > .05) {
        const coordinates = waveCircle([report.lon, report.lat], radius);
        if (wave === 'S') features.push({type: 'Feature', properties: {wave: 'S-area', sColor}, geometry: {type: 'Polygon', coordinates: [coordinates]}});
        features.push({type: 'Feature', properties: wave === 'S' ? {wave, sColor} : {wave}, geometry: {type: 'LineString', coordinates}});
      }
    }
    features.push({type: 'Feature', properties: {wave: 'epicenter'}, geometry: {type: 'Point', coordinates: [report.lon, report.lat]}});
    return {type: 'FeatureCollection', features};
  }

  function setupMap() {
    const map = window.adm1Map;
    if (!map || map.getSource('cenc-eew-waves')) return;
    map.addSource('cenc-eew-waves', {type: 'geojson', data: EMPTY});
    map.addLayer({id: 'cenc-eew-s-wave-area', type: 'fill', source: 'cenc-eew-waves', filter: ['==', ['get', 'wave'], 'S-area'], paint: {'fill-color': ['get', 'sColor'], 'fill-opacity': .17}});
    map.addLayer({id: 'cenc-eew-p-wave', type: 'line', source: 'cenc-eew-waves', filter: ['==', ['get', 'wave'], 'P'], paint: {'line-color': '#53ddff', 'line-width': 3, 'line-opacity': .95, 'line-dasharray': [3, 2]}});
    map.addLayer({id: 'cenc-eew-s-wave', type: 'line', source: 'cenc-eew-waves', filter: ['==', ['get', 'wave'], 'S'], paint: {'line-color': ['get', 'sColor'], 'line-width': 4, 'line-opacity': .96}});
  }

  function updateMap() {
    const map = window.adm1Map;
    if (!map || !map.isStyleLoaded()) return;
    if (!map.getSource('cenc-eew-waves')) setupMap();
    map.getSource('cenc-eew-waves')?.setData(window.weqEewFocusEnabled ? EMPTY : waveData(active));
  }

  function setPanel(report) {
    active = report;
    panel.dataset.open = report ? 'true' : 'false';
    document.querySelector('#preliminary-panel')?.setAttribute('data-open', 'false');
    if (!report) return;
    document.querySelector('#cenc-eew-location').textContent = report.location;
    document.querySelector('#cenc-eew-time').textContent = `${new Date(report.originMs).toLocaleString('en-GB', {timeZone: 'Asia/Shanghai', hour12: false})} CST`;
    document.querySelector('#cenc-eew-magnitude').textContent = `M${report.magnitude.toFixed(1)}`;
    document.querySelector('#cenc-eew-depth').textContent = `${report.depth.toFixed(1)} km`;
    document.querySelector('#cenc-eew-intensity').textContent = report.intensity || '—';
    document.querySelector('#cenc-eew-issued').textContent = `Event ${report.eventId} · Report ${report.reportNum}${report.reportTime ? ` · issued ${report.reportTime}` : ''}`;
    const map = window.adm1Map;
    if (map && !window.weqEewFocusEnabled) {
      const longitude = typeof wrappedLongitude === 'function' ? wrappedLongitude(report.lon, map.getCenter().lng) : report.lon;
      map.easeTo({center: [longitude, report.lat], zoom: Math.max(5.5, map.getZoom()), duration: 1500});
    }
  }

  function clearAlert() {
    clearTimeout(inactivityTimer);
    inactivityTimer = 0;
    lastReportUpdateAt = 0;
    active = null;
    panel.dataset.open = 'false';
    updateMap();
  }

  function announce(report, isNewEvent) {
    if (!isNewEvent && report.reportNum <= 1) return;
    if ((Date.now() - report.originMs) / 1000 > 120) return;
    const province=typeof chinaProvinceFromLocation==='function'?chinaProvinceFromLocation(report.location):report.location;
    const text=`地震预警，第${report.reportNum}报。中国${province}发生地震，预估最大地震烈度为${report.intensity}度。`;
    if(typeof speechQueue!=='undefined')speechQueue=speechQueue.then(async()=>{if(window.playCencEewAlert)await window.playCencEewAlert(report.intensity);if(typeof voice==='undefined'||voice)await speakAnnouncement(text,'zh')}).catch(()=>{});
  }

  function receivePayload(payload) {
    if (typeof sourceEnabled === 'function' && !sourceEnabled('CENC')) { clearAlert(); return; }
    let parsed = payload;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { return; }
    }
    if (!parsed || typeof parsed !== 'object' || parsed.type === 'heartbeat' || parsed.type === 'pong') return;
    const report = normalize(parsed);
    if (!report) return;
    const age = (Date.now() - report.originMs) / 1000;
    if (age < -30 || age > MAX_AGE_SECONDS) { if (active?.eventId === report.eventId) clearAlert(); return; }
    const key = `${report.eventId}:${report.reportNum}`;
    if (key === lastKey) { active = report; return; }
    const isNewEvent = !lastKey.startsWith(`${report.eventId}:`);
    lastKey = key;
    setPanel(report);
    lastReportUpdateAt = Date.now();
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(clearAlert, INACTIVITY_MS);
    updateMap();
    announce(report, isNewEvent);
    if (age <= 180) {
      window.dispatchEvent(new CustomEvent('weq-cenc-eew', {detail: {...report, warning: Number(report.intensity) >= 7}}));
    }
  }

  async function pollFallback() {
    if (typeof sourceEnabled === 'function' && !sourceEnabled('CENC')) { clearAlert(); return; }
    if (pollBusy || (socket && socket.readyState === WebSocket.OPEN)) return;
    pollBusy = true;
    try { receivePayload(await invoke('fetch_feed', {url: FEED})); }
    catch (error) { console.warn('CENC EEW fallback unavailable', error); }
    finally { pollBusy = false; }
  }

  function connectSocket() {
    if (typeof WebSocket !== 'function' || socket) return;
    try {
      const connection = new WebSocket(SOCKET);
      socket = connection;
      connection.onopen = () => {
        socketRetry = 1000;
        try { connection.send('query_cenceew'); } catch {}
      };
      connection.onmessage = message => {
        let packet;
        try { packet = JSON.parse(message.data); } catch { return; }
        if (packet?.type === 'heartbeat') {
          try { connection.send('ping'); } catch {}
          return;
        }
        receivePayload(packet);
      };
      connection.onclose = () => {
        if (socket === connection) socket = null;
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectSocket, socketRetry);
        socketRetry = Math.min(socketRetry * 2, 30000);
      };
      connection.onerror = () => connection.close();
    } catch {
      socket = null;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectSocket, socketRetry);
      socketRetry = Math.min(socketRetry * 2, 30000);
    }
  }

  function animate() {
    if (!active) return;
    if (!lastReportUpdateAt || Date.now() - lastReportUpdateAt >= INACTIVITY_MS) { clearAlert(); return; }
    const seconds = Math.max(0, (Date.now() - active.originMs) / 1000);
    if (seconds > MAX_AGE_SECONDS) { clearAlert(); return; }
    document.querySelector('#cenc-eew-elapsed').textContent = `${Math.floor(seconds)}s`;
    document.querySelector('#cenc-eew-p-radius').textContent = `${waveRadius(seconds, active.depth, P_SPEED).toFixed(0)} km`;
    document.querySelector('#cenc-eew-s-radius').textContent = `${waveRadius(seconds, active.depth, S_SPEED).toFixed(0)} km`;
    if (!document.hidden) updateMap();
  }

  const mapReady = () => {
    const map = window.adm1Map;
    if (!map) return setTimeout(mapReady, 100);
    if (map.isStyleLoaded()) setupMap(); else map.once('load', setupMap);
  };
  mapReady();
  connectSocket();
  pollFallback();
  fallbackTimer = setInterval(pollFallback, 5000);
  animationTimer = setInterval(animate, 250);
  window.addEventListener('beforeunload', () => {
    clearInterval(animationTimer);
    clearInterval(fallbackTimer);
    clearTimeout(reconnectTimer);
    socket?.close();
  }, {once: true});
  window.addEventListener('weq-eew-expired', clearAlert);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) animate(); });
})();
