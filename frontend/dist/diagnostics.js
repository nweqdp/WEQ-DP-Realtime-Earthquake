(() => {
  'use strict';
  const pending = [], seen = new Map();
  const api = () => window.go?.main?.App;
  function report(kind, value) {
    const message = (kind + ': ' + String(value || 'unknown'))
      .replace(/(https?:\/\/[^\s?#]+)[?#][^\s)]+/g, '$1')
      .slice(0, 3500);
    const now = Date.now();
    if (now - (seen.get(message) || 0) < 30000) return;
    if (seen.size > 100) seen.clear();
    seen.set(message, now);
    if (pending.length >= 40) pending.shift();
    pending.push(message);
    flush();
  }
  function flush() {
    if (!api()?.LogFrontendDiagnostic) return;
    while (pending.length) {
      const message = pending.shift();
      Promise.resolve(api().LogFrontendDiagnostic(message)).catch(() => {});
    }
  }
  window.addEventListener('error', e => report('error', e.error?.stack || e.message || 'resource error'));
  window.addEventListener('unhandledrejection', e => report('unhandled rejection', e.reason?.stack || e.reason));
  const timer = setInterval(() => {
    if (api()?.LogFrontendDiagnostic) {
      clearInterval(timer);
      Promise.resolve(api().LogFrontendDiagnostic('WebView bridge ready')).catch(() => {});
      flush();
    }
  }, 1000);
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.querySelector('#tools-panel');
    if (!menu) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Open diagnostic log';
    button.addEventListener('click', async () => {
      try { await api().OpenDiagnosticLog(); }
      catch (err) { report('open log', err?.message || err); }
    });
    menu.append(button);
  });
})();
