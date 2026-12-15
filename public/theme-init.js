// Applies the saved theme before the page paints, so there is no flash of the wrong colours.
// Kept as an external file because the Content-Security-Policy blocks inline scripts.
(function () {
  try {
    var saved = localStorage.getItem('plmahanap-theme');
    var dark = saved === 'dark' || (saved !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0A111E' : '#0B192C');
  } catch (e) {
    /* storage blocked: keep the light theme */
  }
})();
