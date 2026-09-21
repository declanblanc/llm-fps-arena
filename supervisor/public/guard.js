// Injected into the game page before any game code. Reports uncaught errors and boot status to the
// supervisor overlay (parent window) so a broken deploy can be rolled back automatically.
(function () {
  var sent = 0;
  function post(msg) {
    try {
      if (window.parent !== window) window.parent.postMessage(msg, '*');
    } catch (e) {}
  }
  function report(message) {
    message = String(message || 'Unknown error');
    if (message === 'Script error.' || /ResizeObserver loop/.test(message)) return;
    if (sent++ > 20) return;
    post({ type: 'game-error', message: message.slice(0, 500) });
  }
  window.addEventListener(
    'error',
    function (e) {
      var t = e.target;
      if (t && t !== window && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
        report('Failed to load ' + (t.src || t.href));
        return;
      }
      var where = e.filename ? ' (' + e.filename.replace(location.origin, '') + ':' + e.lineno + ')' : '';
      report((e.error && e.error.stack ? e.error.stack.split('\n').slice(0, 3).join(' | ') : e.message) + where);
    },
    true
  );
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    report('Unhandled promise rejection: ' + (r && (r.stack || r.message) ? r.stack || r.message : r));
  });
  window.addEventListener('load', function () {
    setTimeout(function () {
      var c = document.querySelector('canvas');
      if (c && c.width > 0) post({ type: 'game-booted', fallback: true });
    }, 2500);
  });
})();
