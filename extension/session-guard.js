// No DOM, password, cookie, storage or page-message reads. The deployed app redirects
// here after logout/expiry and before switching accounts. Only invalidate local data.
if (location.pathname === '/login' || location.pathname === '/login/') {
  chrome.runtime.sendMessage({ type: 'SITE_LOGIN' }).catch(() => {});
}
