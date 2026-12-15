// Give Mangxu Project API earthquake reports the same Chinese TTS format as CENC.
// This wrapper runs after app.js and before agency-specific announcement wrappers.
(() => {
  const previousAnnouncementFor = window.announcementFor || announcementFor;
  window.announcementFor = announcementFor = event => {
    if (!String(event?.source || '').startsWith('MANGXU ·')) {
      return previousAnnouncementFor(event);
    }

    const magnitude = Number(event.mag);
    const depth = Number(event.depth);
    const time = eventTime(event, 'zh-CN', 'Asia/Shanghai', '2-digit');
    const magText = Number.isFinite(magnitude) ? magnitude.toFixed(1) : '未知';
    const depthText = Number.isFinite(depth) ? depth.toFixed(1) : '未知';
    const place = event.place || '中国地区';

    return {
      language: 'zh',
      text: `地震信息，${time}，${place}发生了一次规模${magText}的地震。震源深度${depthText}公里。`
    };
  };
})();
