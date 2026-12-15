(() => {
  const monitor = document.querySelector('.monitor');
  const buttons = [...document.querySelectorAll('.panel-tabs button[data-view]')];
  const sourcePanel = document.querySelector('.network');
  const shakePanel = document.querySelector('.mmi-legend');
    const tsunamiPanel = document.querySelector('.tsunami-view');
  const feedParts = [
    document.querySelector('.panel-title'),
    document.querySelector('.list-head'),
    document.querySelector('#events'),
  ].filter(Boolean);

  const select = (view, animate = true) => {
    const button = buttons.find(item => item.dataset.view === view) || buttons[0];
    if (!button || !monitor || !sourcePanel || !shakePanel) return;
    const next = button.dataset.view;
    const changed = monitor.dataset.activeView !== next;
    buttons.forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });

    const sources = next === 'sources';
    const shakemap = next === 'mmi';
    const eew = next === 'eew';
    const autoEew = next === 'auto-eew';
    const tsunami = next === 'tsunami';
    sourcePanel.classList.toggle('panel-visible', sources);
    sourcePanel.style.display = sources ? 'block' : 'none';
    sourcePanel.style.zIndex = sources ? '21' : '';
    shakePanel.classList.toggle('panel-visible', shakemap);
    shakePanel.style.display = shakemap ? 'grid' : 'none';
    shakePanel.style.zIndex = shakemap ? '21' : '';
    feedParts.forEach(part => part.classList.toggle('view-hidden', eew || autoEew || tsunami));

    const eewPanel = document.querySelector('.eew-view:not(.auto-eew-view)');
    const autoPanel = document.querySelector('.auto-eew-view');
    if (autoPanel) autoPanel.style.display = autoEew ? 'block' : 'none';
    if (eewPanel) {
      eewPanel.classList.toggle('active', eew);
      eewPanel.style.display = eew ? 'block' : 'none';
    }
    if (tsunamiPanel) {
      tsunamiPanel.classList.toggle('active', tsunami);
      tsunamiPanel.style.display = tsunami ? 'block' : 'none';
    }
    document.body.classList.toggle('eew-mode', eew || autoEew);
    monitor.dataset.activeView = next;

    if (!changed || !animate) return;
    if (window.flashWilleTransition) window.flashWilleTransition(monitor);
    if (next === 'sources') window.pgrTabWipe?.(sourcePanel);
    else if (next === 'mmi') window.pgrTabWipe?.(shakePanel);
    else if (next === 'eew') window.pgrTabWipe?.(eewPanel);
    else if (autoEew) window.pgrTabWipe?.(autoPanel);
    else if (next === 'tsunami') window.pgrTabWipe?.(tsunamiPanel);
    else feedParts.forEach(part => window.pgrTabWipe?.(part));
  };

  window.selectMonitorView = view => select(view);
  buttons.forEach(button => {
    button.type = 'button';
    button.style.pointerEvents = 'auto';
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      select(button.dataset.view);
    }, true);
  });
  select('feed', false);
})();
