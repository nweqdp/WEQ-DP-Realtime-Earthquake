(() => {
  const storageKey = 'weq-dp-iigea-webhook-v1';
  const button = document.createElement('button');
  button.id = 'iigea-webhook-settings';
  button.title = 'IIGEA generic webhook receiver';
  button.innerHTML = '<span>MX</span>IIGEA webhook';
  document.querySelector('#source-settings')?.insertAdjacentElement('afterend', button);

  const modal = document.createElement('section');
  modal.className = 'modal';
  modal.id = 'iigea-webhook-modal';
  modal.innerHTML = `<div class="modal-card iigea-webhook-card">
    <small>ALERTA SÍSMICA MX · IIGEA</small>
    <h2>Generic webhook receiver</h2>
    <p>Starts a private receiver on this computer. For alerts outside your network, expose the local URL through an HTTPS tunnel and paste that public URL into IIGEA.</p>
    <label>Local port<input id="iigea-webhook-port" type="number" min="1024" max="65535" value="8765"></label>
    <label>Private token<input id="iigea-webhook-token" type="password" autocomplete="off"></label>
    <div class="iigea-webhook-actions"><button id="iigea-webhook-show" type="button">Show token</button><button id="iigea-webhook-copy-token" type="button">Copy token</button><button id="iigea-webhook-copy-url" type="button">Copy local URL</button></div>
    <div class="engine-status" id="iigea-webhook-status">Receiver stopped</div>
    <div class="engine-status" id="iigea-webhook-url"></div>
    <div class="iigea-webhook-actions"><button id="iigea-webhook-public" type="button">Start public receiver</button><button id="iigea-webhook-copy-public" type="button">Copy public URL</button></div>
    <div class="engine-status" id="iigea-webhook-public-url">Public receiver stopped</div>
    <footer><button id="iigea-webhook-stop">Stop</button><button id="iigea-webhook-close">Close</button><button id="iigea-webhook-start">Start receiver</button></footer>
  </div>`;
  document.body.append(modal);

  const portInput = modal.querySelector('#iigea-webhook-port');
  const tokenInput = modal.querySelector('#iigea-webhook-token');
  const status = modal.querySelector('#iigea-webhook-status');
  const urlOutput = modal.querySelector('#iigea-webhook-url');
  const publicOutput = modal.querySelector('#iigea-webhook-public-url');
  let lastSequence = 0;
  let configured = false;
  const mexicoStateCenters = {
    'aguascalientes':[21.8853,-102.2916],'baja california':[30.8406,-115.2838],'baja california sur':[26.0444,-111.6661],
    'campeche':[19.8301,-90.5349],'chiapas':[16.7569,-93.1292],'chihuahua':[28.633,-106.0691],
    'ciudad de mexico':[19.4326,-99.1332],'cdmx':[19.4326,-99.1332],'coahuila':[27.0587,-101.7068],
    'colima':[19.2452,-103.7241],'durango':[24.0277,-104.6532],'estado de mexico':[19.4969,-99.7233],
    'mexico':[19.4969,-99.7233],'guanajuato':[21.019,-101.2574],'guerrero':[17.4392,-99.5451],
    'hidalgo':[20.0911,-98.7624],'jalisco':[20.6597,-103.3496],'michoacan':[19.5665,-101.7068],
    'morelos':[18.6813,-99.1013],'nayarit':[21.7514,-104.8455],'nuevo leon':[25.5922,-99.9962],
    'oaxaca':[17.0732,-96.7266],'puebla':[19.0414,-98.2063],'queretaro':[20.5888,-100.3899],
    'quintana roo':[19.1817,-88.4791],'san luis potosi':[22.1565,-100.9855],'sinaloa':[24.8091,-107.394],
    'sonora':[29.2972,-110.3309],'tabasco':[17.8409,-92.6189],'tamaulipas':[24.2669,-98.8363],
    'tlaxcala':[19.3139,-98.2404],'veracruz':[19.1738,-96.1342],'yucatan':[20.7099,-89.0943],
    'zacatecas':[22.7709,-102.5832]
  };
  const plain = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const fallbackCoordinates = alert => {
    const candidates = [alert.state, alert.city, alert.description].map(plain).filter(Boolean);
    for (const candidate of candidates) {
      const state = Object.keys(mexicoStateCenters).find(name => candidate === name || candidate.includes(name));
      if (state) {
        const [lat, lon] = mexicoStateCenters[state];
        return {lat, lon, coordinateEstimate:`Estimated from ${state}`};
      }
    }
    return {};
  };
  const makeToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), value => value.toString(16).padStart(2, '0')).join('');
  const readSettings = () => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{}'); } catch { return {}; }
  };
  const saveSettings = settings => localStorage.setItem(storageKey, JSON.stringify(settings));
  const start = async (quiet = false) => {
    const port = Number(portInput.value || 8765);
    const token = tokenInput.value.trim() || makeToken();
    tokenInput.value = token;
    try {
      const url = await window.go.main.App.ConfigureIIGEAWebhook(port, token);
      configured = true;
      button.classList.add('active');
      status.textContent = 'Receiver active · waiting for IIGEA alerts';
      urlOutput.textContent = url;
      saveSettings({port, token, enabled:true});
    } catch (error) {
      configured = false;
      button.classList.remove('active');
      status.textContent = `Could not start · ${String(error)}`;
      if (!quiet) modal.classList.add('open');
    }
  };

  button.onclick = () => modal.classList.add('open');
  modal.querySelector('#iigea-webhook-close').onclick = () => modal.classList.remove('open');
  modal.querySelector('#iigea-webhook-start').onclick = () => start(false);
  modal.querySelector('#iigea-webhook-show').onclick = event => {
    const showing = tokenInput.type === 'text';
    tokenInput.type = showing ? 'password' : 'text';
    event.currentTarget.textContent = showing ? 'Show token' : 'Hide token';
  };
  const copyText = async (value, label) => {
    if (!value) {
      status.textContent = `Start the receiver before copying the ${label}.`;
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = `${label[0].toUpperCase()}${label.slice(1)} copied to clipboard`;
    } catch {
      const temporary = document.createElement('textarea');
      temporary.value = value;
      temporary.style.position = 'fixed';
      temporary.style.opacity = '0';
      document.body.append(temporary);
      temporary.select();
      document.execCommand('copy');
      temporary.remove();
      status.textContent = `${label[0].toUpperCase()}${label.slice(1)} copied to clipboard`;
    }
  };
  modal.querySelector('#iigea-webhook-copy-token').onclick = () => copyText(tokenInput.value.trim(), 'token');
  modal.querySelector('#iigea-webhook-copy-url').onclick = () => copyText(urlOutput.textContent.trim(), 'URL');
  modal.querySelector('#iigea-webhook-public').onclick = async () => {
    if (!configured) await start(false);
    publicOutput.textContent = 'Creating secure public URL…';
    try {
      const publicURL = await window.go.main.App.StartIIGEAPublicTunnel();
      publicOutput.textContent = publicURL;
      status.textContent = 'Public receiver active · paste the public URL into IIGEA';
    } catch (error) {
      publicOutput.textContent = `Public receiver failed · ${String(error)}`;
    }
  };
  modal.querySelector('#iigea-webhook-copy-public').onclick = () => {
    const value = publicOutput.textContent.trim();
    copyText(value.startsWith('https://') ? value : '', 'public URL');
  };
  modal.querySelector('#iigea-webhook-stop').onclick = async () => {
    await window.go.main.App.StopIIGEAWebhook();
    configured = false;
    button.classList.remove('active');
    status.textContent = 'Receiver stopped';
    const saved = readSettings();
    saveSettings({...saved, enabled:false});
  };

  const saved = readSettings();
  portInput.value = saved.port || 8765;
  tokenInput.value = saved.token || makeToken();
  if (saved.enabled) setTimeout(() => start(true), 800);

  setInterval(async () => {
    if (!configured) return;
    try {
      const raw = await window.go.main.App.GetLatestIIGEAWebhook(lastSequence);
      if (!raw) return;
      const alert = JSON.parse(raw);
      lastSequence = Number(alert.sequence) || lastSequence;
      const location = alert.location || alert.description || [alert.city, alert.state].filter(Boolean).join(', ') || 'Mexico';
      const rawLatitude = alert.lat ?? alert.latitude;
      const rawLongitude = alert.lon ?? alert.longitude;
      const usableCoordinate = value => {
        if (value === null || value === undefined) return false;
        const text = String(value).trim();
        return text !== '' && !text.includes('{{') && Number.isFinite(Number(text));
      };
      const latitude = usableCoordinate(rawLatitude) ? Number(rawLatitude) : NaN;
      const longitude = usableCoordinate(rawLongitude) ? Number(rawLongitude) : NaN;
      const hasCoordinates = Number.isFinite(latitude) && Number.isFinite(longitude) &&
        latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180 &&
        !(latitude === 0 && longitude === 0);
      const coordinates = hasCoordinates
        ? {lat:latitude, lon:longitude, latitude, longitude}
        : {lat:undefined, lon:undefined, latitude:undefined, longitude:undefined};
      window.showEewTab?.({
        ...alert,
        ...coordinates,
        source: 'IIGEA',
        agency: 'IIGEA',
        location,
        intensity: alert.intensity || alert.severity || '—',
        report: alert.report || alert.sequence,
        warning: true
      });
    } catch (error) {
      status.textContent = `Receiver error · ${String(error)}`;
    }
  }, 500);
})();
