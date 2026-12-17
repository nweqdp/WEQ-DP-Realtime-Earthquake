(() => {
  const IDLE_MS = 3 * 60 * 1000;
  let returnTimer = 0;
  let countdownTimer = 0;
  let expiresAt = 0;
  let lastUpdateAt = 0;
  let activeEpicenter = null;
  let positionTimer = 0;
  let lastWaveUpdate = 0;
  let simulated = false;
  const P_SPEED_KM_S = 6.0;
  const S_SPEED_KM_S = 3.5;
  const epicenterMarker = document.querySelector('#eew-epicenter-marker');
  const epicenterLabel = epicenterMarker?.querySelector('b');
  const pFront = epicenterMarker?.querySelector('.eew-wavefront-p');
  const sFront = epicenterMarker?.querySelector('.eew-wavefront-s');
  const sWavePalette = magnitude => {
    const mag = Number(magnitude);
    if (mag >= 7) return {fill:'rgba(168,85,247,.18)',stroke:'rgba(168,85,247,.92)'};
    if (mag >= 6) return {fill:'rgba(239,68,68,.18)',stroke:'rgba(239,68,68,.92)'};
    if (mag >= 5) return {fill:'rgba(255,150,59,.18)',stroke:'rgba(255,150,59,.92)'};
    if (mag >= 4) return {fill:'rgba(245,213,71,.19)',stroke:'rgba(245,213,71,.94)'};
    if (mag >= 3) return {fill:'rgba(52,199,89,.19)',stroke:'rgba(52,199,89,.94)'};
    return {fill:'rgba(255,163,72,.14)',stroke:'rgba(255,163,72,.88)'};
  };

  const view = document.createElement('section');
  view.className = 'eew-view';
  view.innerHTML = `
    <div class="eew-view-head"><small>EARTHQUAKE EARLY WARNING</small><span id="eew-tab-countdown">STANDBY</span></div>
    <h2 id="eew-tab-title">No active EEW</h2>
    <p id="eew-tab-subtitle">CENC and CWA early-warning reports will appear here automatically.</p>
    <div class="eew-view-stats">
      <div><small>Source</small><strong id="eew-tab-source">—</strong></div>
      <div><small>Report</small><strong id="eew-tab-report">—</strong></div>
      <div><small>Estimated intensity</small><strong id="eew-tab-intensity">—</strong></div>
    </div>
    <div class="eew-view-details" id="eew-tab-details">
      <div><small>Location</small><strong id="eew-detail-location">—</strong></div>
      <div><small>Magnitude</small><strong id="eew-detail-mag">—</strong></div>
      <div><small>Depth</small><strong id="eew-detail-depth">—</strong></div>
      <div><small>Origin time</small><strong id="eew-detail-time">—</strong></div>
    </div>
    <div class="eew-wave-status"><span><i class="p"></i>P wave <b id="eew-p-distance">— km</b></span><span><i class="s"></i>S wave <b id="eew-s-distance">— km</b></span></div>
    <div class="eew-view-rule"><span id="eew-tab-life"></span></div>
    <small class="eew-view-note">Each updated report resets this view. P/S fronts use simplified 6.0/3.5 km/s speeds; they are estimates, not measured boundaries. After three minutes without an update, WEQ-DP returns to Earthquakes.</small>`;
  document.querySelector('.monitor .panel-tabs')?.insertAdjacentElement('afterend', view);

  const field = id => document.querySelector(id);
  const intensityLevel = detail => {
    const rank = Number(detail.rank ?? detail.intensity);
    if (!Number.isFinite(rank)) return 'unknown';
    if (rank <= 2) return 'low';
    if (rank <= 4) return 'moderate';
    if (rank <= 6) return 'strong';
    if (rank <= 8) return 'severe';
    return 'extreme';
  };
  const stopTimers = () => {
    clearTimeout(returnTimer);
    clearInterval(countdownTimer);
  };
  const updateCountdown = () => {
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const minutes = Math.floor(remaining / 60);
    const seconds = String(remaining % 60).padStart(2, '0');
    field('#eew-tab-countdown').textContent = `${minutes}:${seconds}`;
    field('#eew-tab-life').style.width = `${remaining / (simulated ? 120 : 180) * 100}%`;
  };
  const returnToEarthquakes = () => {
    const wasSimulated = simulated;
    simulated = false;
    stopTimers();
    field('#eew-tab-countdown').textContent = 'STANDBY';
    field('#eew-tab-life').style.width = '0%';
    field('#eew-tab-title').textContent = 'No active EEW';
    field('#eew-tab-subtitle').textContent = 'Early-warning reports will appear here automatically.';
    for (const id of ['#eew-tab-source', '#eew-tab-report', '#eew-tab-intensity',
      '#eew-detail-location', '#eew-detail-mag', '#eew-detail-depth', '#eew-detail-time']) {
      field(id).textContent = '—';
    }
    field('#eew-tab-intensity').dataset.level = 'unknown';
    field('#eew-p-distance').textContent = '— km';
    field('#eew-s-distance').textContent = '— km';
    expiresAt = 0;
    lastUpdateAt = 0;
    activeEpicenter = null;
    clearInterval(positionTimer);
    positionTimer = 0;
    epicenterMarker?.classList.remove('show');
    pFront?.style.setProperty('--wave-diameter', '0px');
    sFront?.style.setProperty('--wave-diameter', '0px');
    window.clearEEWIntensity?.();
    window.dispatchEvent(new CustomEvent('weq-eew-expired'));
    if (wasSimulated) window.dispatchEvent(new CustomEvent('weq-sim-eew-expired'));
    window.selectMonitorView?.('feed');
  };
  const renderEew = (detail, receivedAt = Date.now()) => {
    if (simulated && !detail.simulated) window.dispatchEvent(new CustomEvent('weq-sim-eew-expired'));
    simulated = Boolean(detail.simulated);
    if (simulated) { clearInterval(positionTimer); positionTimer = 0; }
    const source = detail.source || detail.agency || 'EEW';
    const location = detail.location || `${detail.county || ''}${detail.district || ''}` || 'Unspecified region';
    const report = detail.reportNum ?? detail.report ?? '1';
    const intensity = detail.intensity || '—';
    const sWave = sWavePalette(detail.magnitude ?? detail.mag);
    epicenterMarker?.style.setProperty('--s-wave-fill', sWave.fill);
    epicenterMarker?.style.setProperty('--s-wave-stroke', sWave.stroke);
    document.documentElement.style.setProperty('--s-wave-stroke', sWave.stroke);
    field('#eew-tab-title').textContent = location;
    field('#eew-tab-subtitle').textContent = (simulated ? 'SIMULATION · ' : '') + (detail.warning ? 'EARTHQUAKE WARNING · STRONG SHAKING POSSIBLE' : 'EARTHQUAKE EARLY WARNING · PRELIMINARY ESTIMATE');
    field('#eew-tab-source').textContent = source;
    field('#eew-tab-report').textContent = `#${report}`;
    field('#eew-tab-intensity').textContent = intensity;
    field('#eew-tab-intensity').dataset.level = intensityLevel(detail);
    const latitude = Number(detail.lat ?? detail.latitude);
    const longitude = Number(detail.lon ?? detail.longitude);
    const originValue = detail.originMs ?? detail.originTime ?? detail.originText ?? detail.time ?? detail.sentMs;
    let originMs = Number(originValue);
    if (!Number.isFinite(originMs) || originMs < 1e11) {
      const originText = String(originValue ?? '').trim().replaceAll('/', '-').replace(' ', 'T');
      originMs = Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(originText) ? originText : originText + (/\bCWA\b/i.test(source) ? '+08:00' : 'Z'));
    }
    if (!Number.isFinite(originMs)) originMs = Date.now();
    activeEpicenter = Number.isFinite(latitude) && Number.isFinite(longitude)
      ? {lat: latitude, lon: longitude, depth: Math.max(0, Number(detail.depth) || 0), originMs, hasDedicatedWaveMap: false, label: source + " EEW · " + location}
      : null;
    epicenterMarker?.classList.toggle('show', Boolean(activeEpicenter) && !simulated);
    if (activeEpicenter && !simulated) {
      clearInterval(positionTimer);
      positionTimer = setInterval(positionEpicenter, 50);
      positionEpicenter();
    }
    if (epicenterLabel && activeEpicenter) epicenterLabel.textContent = activeEpicenter.label;
    if (!simulated) window.showEEWIntensity?.({...detail, source});
    const numeric = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
    const magnitude = detail.magnitude ?? detail.mag;
    field('#eew-detail-location').textContent = location;
    field('#eew-detail-mag').textContent = numeric(magnitude) ? `M${Number(magnitude).toFixed(1)}` : '—';
    field('#eew-detail-depth').textContent = numeric(detail.depth) ? `${Number(detail.depth).toFixed(1)} km` : '—';
    field('#eew-detail-time').textContent = new Date(originMs).toLocaleString();
    field('#eew-p-distance').textContent = '— km';
    field('#eew-s-distance').textContent = '— km';
    lastWaveUpdate = 0;
    document.querySelector('#preliminary-panel')?.setAttribute('data-open', 'false');
    stopTimers();
    lastUpdateAt = receivedAt;
    expiresAt = lastUpdateAt + (simulated ? 120000 : IDLE_MS);
    if (expiresAt <= Date.now()) {
      returnToEarthquakes();
      return;
    }
    updateCountdown();
    countdownTimer = setInterval(updateCountdown, 1000);
    returnTimer = setTimeout(returnToEarthquakes, Math.max(0, expiresAt - Date.now()));
    window.selectMonitorView?.('eew');
  };

  window.addEventListener('weq-cenc-eew', event => show({...event.detail, source:'CENC'}));
  window.addEventListener('weq-shakealert-eew', event => show({...event.detail, source:'ShakeAlert'}));
  window.addEventListener('weq-cwa-eew', event => show({...event.detail, source:event.detail.relay === 'Wolfx backup' ? 'CWA · WOLFX' : 'CWA'}));
  // Keep independent events alive while the map rotates between them.
  const events = new Map();
  window.weqEewFocusEnabled = true;
  let focused = '', nextFocusAt = 0, pendingFocus = '';
  function focus(key, moveMap) {
    const entry = events.get(key);
    if (!entry) return;
    focused = key;
    nextFocusAt = Date.now() + 5000;
    entry.render();
    if (!moveMap) return;
    const map = window.adm1Map;
    const d = entry.detail;
    const lat = Number(d.lat ?? d.latitude), lon = Number(d.lon ?? d.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (!map || !window.weqMapReady) { pendingFocus = key; return; }
    pendingFocus = '';
    const origin = Number(d.originMs);
    const elapsed = Number.isFinite(origin) && origin > 1e11 ? Math.max(0, (Date.now()-origin)/1000) : 0;
    const radius = Math.max(15, Math.min(3000, elapsed * P_SPEED_KM_S));
    const dy = radius / 111.2, dx = Math.min(180, dy / Math.max(.15, Math.cos(lat*Math.PI/180)));
    map.fitBounds([[lon-dx, Math.max(-85,lat-dy)], [lon+dx, Math.min(85,lat+dy)]],
      {padding:{top:70,bottom:70,left:330,right:330}, maxZoom:9, duration:800});
  }
  function tickFocus() {
    if (simulated) return;
    const now = Date.now();
    for (const [key, entry] of events) if (entry.until <= now) events.delete(key);
    const keys = [...events.keys()];
    if (!keys.length) { focused = ''; return; }
    if (pendingFocus && pendingFocus === focused && window.weqMapReady) focus(focused, true);
    if (!events.has(focused)) { focus(keys[0], true); return; }
    if (keys.length > 1 && now >= nextFocusAt) {
      focus(keys[(keys.indexOf(focused)+1)%keys.length], true);
    }
  }
  function register(key, detail, until, render) {
    const existing = events.has(key);
    events.set(key, {detail, until, render});
    if (!focused || !events.has(focused)) focus(key, true);
    else if (focused === key && existing) render();
    if (events.size > 1 && !existing) { nextFocusAt = Date.now()+5000; focus(focused, true); }
  }
  function show(detail) {
    if (detail.simulated) { renderEew(detail); return; }
    const received = Date.now();
    const key = (detail.source || detail.agency || 'EEW') + ':' +
      (detail.eventId || detail.id || detail.originMs || detail.originTime || detail.location || 'unknown');
    register(key, detail, received + IDLE_MS, () => renderEew(detail, received));
  }
  setInterval(tickFocus, 250);
  window.showEewTab = show;
  window.clearSimulatedEewTab = () => {
    if (simulated) returnToEarthquakes();
  };

  function surfaceWaveRadius(seconds, depth, speed) {
    const travelled = Math.max(0, seconds) * speed;
    return travelled > depth ? Math.sqrt(travelled * travelled - depth * depth) : 0;
  }
  window.weqEewWaveModel = { surfaceWaveRadius, sWavePalette, P_SPEED_KM_S, S_SPEED_KM_S };
  function positionEpicenter() {
    if (simulated) return;
    if (expiresAt && Date.now() >= expiresAt) { returnToEarthquakes(); return; }
    if (!activeEpicenter || !window.adm1Map || !epicenterMarker) return;
    const map = window.adm1Map;
    const rect = map.getContainer().getBoundingClientRect();
    const longitude = typeof wrappedLongitude === 'function'
      ? wrappedLongitude(activeEpicenter.lon, map.getCenter().lng)
      : activeEpicenter.lon;
    const point = map.project([longitude, activeEpicenter.lat]);
    const x = rect.left + point.x;
    const y = rect.top + point.y;
    const visible = x > -50 && x < innerWidth + 50 && y > -50 && y < innerHeight + 50;
    epicenterMarker.classList.toggle('show', visible);
    epicenterMarker.style.left = `${x}px`;
    epicenterMarker.style.top = `${y}px`;
    const now = Date.now();
    if (now - lastWaveUpdate >= 250) {
      lastWaveUpdate = now;
      const seconds = Math.max(0, (now - activeEpicenter.originMs) / 1000);
      const pKm = surfaceWaveRadius(seconds, activeEpicenter.depth, P_SPEED_KM_S);
      const sKm = surfaceWaveRadius(seconds, activeEpicenter.depth, S_SPEED_KM_S);
      const eastStep = 0.1 / Math.max(0.2, Math.cos(activeEpicenter.lat * Math.PI / 180));
      const eastLongitude = typeof wrappedLongitude === "function" ? wrappedLongitude(longitude + eastStep, map.getCenter().lng) : longitude + eastStep;
      const eastPoint = map.project([eastLongitude, activeEpicenter.lat]);
      const pixelsPerKm = Math.hypot(eastPoint.x - point.x, eastPoint.y - point.y) / 11.1195;
      const diameter = radius => activeEpicenter.hasDedicatedWaveMap ? 0 : Math.min(5000, Math.max(0, 2 * radius * pixelsPerKm));
      pFront?.style.setProperty("--wave-diameter", `${diameter(pKm)}px`);
      sFront?.style.setProperty("--wave-diameter", `${diameter(sKm)}px`);
      field("#eew-p-distance").textContent = `${pKm.toFixed(0)} km`;
      field("#eew-s-distance").textContent = `${sKm.toFixed(0)} km`;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && expiresAt && Date.now() >= expiresAt) returnToEarthquakes();
  });
})();

// Add CWA credentials after the shared menu and source controls are ready.
{
  const script = document.createElement('script');
  script.src = 'cwa-settings.js';
  document.body.append(script);
}
