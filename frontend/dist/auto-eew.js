(() => {
  'use strict';
  const tabs = document.querySelector('.panel-tabs');
  if (!tabs) return;
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.dataset.view = 'auto-eew';
  tab.textContent = 'Auto EEW';
  tabs.querySelector('[data-view="eew"]')?.after(tab);
  const panel = document.createElement('section');
  panel.className = 'eew-view auto-eew-view';
  panel.style.display = 'none';
  panel.innerHTML = `<div class="eew-view-head"><small>EXPERIMENTAL · STATION DETECTOR</small><span data-state>STANDBY</span></div>
    <h2>Auto EEW</h2><p data-status role="status">Start the station stream to receive experimental reports.</p>
    <button type="button" data-start>Start station stream</button>
    <div data-reports></div><small class="eew-view-note">Experimental candidates are not official warnings. Depth and magnitude are shown only when estimated. Reports expire after three minutes without an update.</small>`;
  tabs.after(panel);
  const q = s => panel.querySelector(s);
  const api = () => window.go?.main?.App;
  let busy = false, signature = '', active = null, frame = 0, lastWave = 0;
  const marker = document.querySelector('#eew-epicenter-marker')?.cloneNode(true);
  if (marker) {
    marker.removeAttribute('id');
    marker.classList.remove('show');
    marker.setAttribute('aria-hidden', 'true');
    document.body.append(marker);
  }
  const pFront = marker?.querySelector('.eew-wavefront-p');
  const sFront = marker?.querySelector('.eew-wavefront-s');
  const waves = document.createElement('div');
  waves.className = 'eew-wave-status';
  waves.innerHTML = '<span><i class="p"></i>P wave <b data-p>— km</b></span><span><i class="s"></i>S wave <b data-s>— km</b></span>';
  waves.hidden = true;
  waves.style.display = 'none';
  q('[data-reports]').before(waves);
  function drawWave(now) {
    frame = 0;
    if (!active || !marker) return;
    if (Date.now() - active.updatedMs >= 180000) { clearWave(); return; }
    const map = window.adm1Map, model = window.weqEewWaveModel;
    if (map && model) {
      const rect = map.getContainer().getBoundingClientRect();
      const lon = typeof wrappedLongitude === 'function' ? wrappedLongitude(active.lon, map.getCenter().lng) : active.lon;
      const point = map.project([lon, active.lat]);
      const x = rect.left + point.x, y = rect.top + point.y;
      marker.style.left = x + 'px'; marker.style.top = y + 'px';
      marker.classList.toggle('show', x > -50 && x < innerWidth + 50 && y > -50 && y < innerHeight + 50);
      if (now - lastWave >= 250) {
        lastWave = now;
        const seconds = Math.max(0, (Date.now() - active.originMs) / 1000);
        const depth = active.depthEstimate?.km ?? active.depth;
        const p = model.surfaceWaveRadius(seconds, depth, model.P_SPEED_KM_S);
        const s = model.surfaceWaveRadius(seconds, depth, model.S_SPEED_KM_S);
        const step = 0.1 / Math.max(0.2, Math.cos(active.lat * Math.PI / 180));
        const east = map.project([lon + step, active.lat]);
        const pixelsPerKm = Math.hypot(east.x - point.x, east.y - point.y) / 11.1195;
        const diameter = km => Math.min(5000, Math.max(0, 2 * km * pixelsPerKm)) + 'px';
        pFront?.style.setProperty('--wave-diameter', diameter(p));
        sFront?.style.setProperty('--wave-diameter', diameter(s));
        waves.querySelector('[data-p]').textContent = p.toFixed(0) + ' km';
        waves.querySelector('[data-s]').textContent = s.toFixed(0) + ' km';
      }
    }
    frame = requestAnimationFrame(drawWave);
  }
  function clearWave() {
    active = null;
    cancelAnimationFrame(frame); frame = 0;
    marker?.classList.remove('show');
    waves.hidden = true; waves.style.display = 'none';
  }
  function updateWave(report) {
    if (!report) { clearWave(); return; }
    active = report;
    const model = window.weqEewWaveModel;
    const palette = model?.sWavePalette(report.magnitudeEstimate?.value);
    marker?.style.setProperty('--s-wave-fill', palette?.fill || 'transparent');
    marker?.style.setProperty('--s-wave-stroke', palette?.stroke || '#ffa348');
    const label = marker?.querySelector('b');
    if (label) label.textContent = 'Auto EEW · Report #' + report.reportNumber;
    waves.hidden = false; waves.style.display = 'flex';
    lastWave = 0;
    if (!frame) frame = requestAnimationFrame(drawWave);
  }
  const field = (parent, label, value) => {
    const row = document.createElement('div');
    row.className = 'eew-view-details';
    const name = document.createElement('small');
    const text = document.createElement('strong');
    name.textContent = label; text.textContent = value;
    row.append(name, text); parent.append(row);
  };
  async function refresh() {
    if (busy || !api()?.GetStationStreamSnapshot) return;
    busy = true;
    try {
      const snapshot = await api().GetStationStreamSnapshot();
      const reports = (snapshot.running ? snapshot.candidates || [] : []).filter(c => Date.now() - c.updatedMs < 180000)
        .sort((a,b) => b.updatedMs - a.updatedMs);
      updateWave(reports[0]);
      q('[data-state]').textContent = reports.length ? 'ACTIVE' : 'STANDBY';
      q('[data-status]').textContent = !snapshot.running ? 'Station stream stopped.' : reports.length ? 'Live experimental reports' : 'Waiting for a multi-station detection.';
      q('[data-start]').hidden = !!snapshot.running;
      const next = JSON.stringify(reports);
      if (signature === next) return;
      signature = next;
      const list = q('[data-reports]'); list.replaceChildren();
      for (const c of reports) {
        const card = document.createElement('article');
        const title = document.createElement('h3');
        title.textContent = `Auto EEW · Report #${c.reportNumber || 1}`;
        card.append(title);
        field(card, 'Epicenter', `${Number(c.lat).toFixed(2)}°, ${Number(c.lon).toFixed(2)}°`);
        field(card, 'Origin time', new Date(c.originMs).toLocaleString());
        field(card, 'Magnitude', c.magnitudeEstimate ? `${c.magnitudeEstimate.scale} ${Number(c.magnitudeEstimate.value).toFixed(1)}` : 'Unavailable');
        field(card, 'Depth', c.depthEstimate ? `${c.depthEstimate.km} km (experimental)` : 'Unresolved');
        field(card, 'Stations', String(c.stations?.length || 0));
        const locate = document.createElement('button'); locate.type = 'button'; locate.textContent = 'Show epicenter';
        locate.addEventListener('click', () => window.adm1Map?.easeTo({center:[c.lon,c.lat],zoom:5,duration:700}));
        card.append(locate); list.append(card);
      }
    } catch { q('[data-status]').textContent = 'Unable to read detector status.'; }
    finally { busy = false; }
  }
  q('[data-start]').addEventListener('click', async () => {
    try { await api().StartStationStream(); await refresh(); }
    catch { q('[data-status]').textContent = 'Could not start station stream.'; }
  });
  const timer = setInterval(refresh, 2000);
  window.addEventListener('beforeunload', () => { clearInterval(timer); clearWave(); marker?.remove(); });
  void refresh();
})();
