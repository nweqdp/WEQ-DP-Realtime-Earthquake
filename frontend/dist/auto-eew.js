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
  let busy = false, signature = '';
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
      const reports = (snapshot.candidates || []).filter(c => Date.now() - c.updatedMs < 180000)
        .sort((a,b) => b.updatedMs - a.updatedMs);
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
  window.addEventListener('beforeunload', () => clearInterval(timer));
  void refresh();
})();
