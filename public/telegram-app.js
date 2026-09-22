// Telegram Mini App integration — activates only when the page is opened
// inside Telegram (as a Mini App / WebApp). In a normal browser it does nothing.
(function () {
  if (!window.Telegram || !window.Telegram.WebApp || !window.Telegram.WebApp.initData) return;

  var tg = window.Telegram.WebApp;
  tg.ready();
  tg.expand();
  tg.setHeaderColor('#0f172a');
  tg.setBackgroundColor('#0f172a');

  // Lock viewport scrolling behavior to the app container inside Telegram
  document.documentElement.style.overscrollBehavior = 'none';

  // Expose for pages that want Telegram user info (future auto-login)
  window.tgUser = tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;

  // Auto-login inside Telegram: exchange signed initData for app tokens
  if (!localStorage.getItem('token')) {
    fetch('/api/auth/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: tg.initData })
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data) return;
        localStorage.setItem('token', data.accessToken);
        localStorage.setItem('accessToken', data.accessToken);
        localStorage.setItem('refreshToken', data.refreshToken);
        localStorage.setItem('user', JSON.stringify(data.user));
        window.location.reload();
      })
      .catch(function () { /* fall back to normal auth page */ });
  }
})();
