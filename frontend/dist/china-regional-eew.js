(() => {
  const channels = [
    { key: 'SC_EEW', type: 'sc_eew', command: 'query_sceew', label: 'Sichuan EEW', province: '四川省' },
    { key: 'CQ_EEW', type: 'cq_eew', command: 'query_cqeew', label: 'Chongqing EEW', province: '重庆市' },
    { key: 'FJ_EEW', type: 'fj_eew', command: 'query_fjeew', label: 'Fujian EEW', province: '福建省' }
  ];
  const sockets = new Map();
  const retries = new Map(channels.map(channel => [channel.key, 1000]));
  const reconnectTimers = new Map();
  const lastReports = new Map();
  const MAX_AGE_MS = 10 * 60 * 1000;

  function parseChinaTime(value) {
    const text = String(value || '').trim().replaceAll('/', '-').replace(' ', 'T');
    if (!text) return NaN;
    return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}+08:00`);
  }

  function publish(channel, payload) {
    let item = payload;
    if (typeof item === 'string') {
      try { item = JSON.parse(item); } catch { return; }
    }
    if (!item || typeof item !== 'object' || item.type === 'heartbeat' || item.type === 'pong') return;
    if (item.type && item.type !== channel.type) return;

    const originMs = parseChinaTime(item.OriginTime);
    const reportMs = parseChinaTime(item.ReportTime);
    const lat = Number(item.Latitude), lon = Number(item.Longitude), magnitude = Number(item.Magnitude ?? item.Magunitude);
    const depthValue = item.Depth == null || item.Depth === '' ? null : Number(item.Depth);
    const depth = Number.isFinite(depthValue) && depthValue >= 0 ? depthValue : null;
    const reportNum = Number(item.ReportNum) || 1;
    const intensity = item.MaxIntensity == null || item.MaxIntensity === '' ? null : item.MaxIntensity;
    const eventId = String(item.EventID ?? '').trim();
    const location = String(item.HypoCenter ?? '').trim();
    if (!eventId || !Number.isFinite(originMs) || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(magnitude)) return;
    const age = Date.now() - originMs;
    if (age < -30_000 || age > MAX_AGE_MS) return;

    const signature = [eventId, reportNum, item.ID ?? '', item.ReportTime ?? '', lat, lon, magnitude, depth ?? '', intensity ?? ''].join('|');
    const key = `${channel.key}:${eventId}`;
    if (lastReports.get(key) === signature) return;
    lastReports.set(key, signature);

    const detail = {
      source: channel.label,
      agency: channel.label,
      id: eventId,
      reportNum,
      location: location || channel.province,
      lat,
      lon,
      magnitude,
      ...(depth == null ? {} : {depth}),
      intensity: intensity == null ? '—' : String(intensity),
      rank: Number(intensity) || 0,
      updatedAt: Number.isFinite(reportMs) ? reportMs : Date.now(),
      originTime: new Date(originMs).toISOString(),
      warning: false
    };
    window.showEewTab?.(detail);

    const spoken = [`地震预警，第${reportNum}报。${detail.location}发生地震，震级${magnitude.toFixed(1)}。`];
    if (depth != null) spoken.push(`震源深度${depth.toFixed(0)}千米。`);
    if (intensity != null) spoken.push(`预计最大烈度${intensity}度。`);
    if (typeof voice === 'undefined' || voice) {
      if (typeof speechQueue !== 'undefined') {
        speechQueue = speechQueue.then(async () => { if (window.playGeneralEEWSound) await window.playGeneralEEWSound('chinaEEW'); await speakAnnouncement(spoken.join(''), 'zh'); }).catch(() => {});
      }
    }
  }

  function connect(channel) {
    if (sourceEnabled(channel.key) === false || sockets.has(channel.key) || typeof WebSocket !== 'function') return;
    let socket;
    try { socket = new WebSocket(`wss://ws-api.wolfx.jp/${channel.type}`); }
    catch { scheduleReconnect(channel); return; }
    sockets.set(channel.key, socket);
    socket.onopen = () => {
      retries.set(channel.key, 1000);
      try { socket.send(channel.command); } catch {}
    };
    socket.onmessage = message => {
      let packet;
      try { packet = JSON.parse(message.data); } catch { return; }
      if (packet?.type === 'heartbeat') { try { socket.send('ping'); } catch {} return; }
      publish(channel, packet);
    };
    socket.onclose = () => {
      if (sockets.get(channel.key) === socket) sockets.delete(channel.key);
      scheduleReconnect(channel);
    };
    socket.onerror = () => socket.close();
  }

  function scheduleReconnect(channel) {
    if (sourceEnabled(channel.key) === false || reconnectTimers.has(channel.key)) return;
    const delay = retries.get(channel.key) || 1000;
    reconnectTimers.set(channel.key, setTimeout(() => {
      reconnectTimers.delete(channel.key);
      connect(channel);
    }, delay));
    retries.set(channel.key, Math.min(delay * 2, 30_000));
  }

  function applySettings() {
    for (const channel of channels) {
      if (sourceEnabled(channel.key) === false) {
        clearTimeout(reconnectTimers.get(channel.key));
        reconnectTimers.delete(channel.key);
        sockets.get(channel.key)?.close();
        sockets.delete(channel.key);
      } else connect(channel);
    }
  }

  window.addEventListener('weq-source-settings-changed', applySettings);
  window.addEventListener('beforeunload', () => {
    for (const timer of reconnectTimers.values()) clearTimeout(timer);
    for (const socket of sockets.values()) socket.close();
    sockets.clear();
  }, {once: true});
  applySettings();
})();
