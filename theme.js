(() => {
  'use strict';

  const STORAGE_KEY = 'ccusage-dashboard-theme';
  let saved = null;
  try {
    saved = window.localStorage.getItem(STORAGE_KEY);
  } catch (_) {
    saved = null;
  }
  const prefersLight =
    window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  const theme =
    saved === 'light' || saved === 'dark' ? saved : prefersLight ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
})();
