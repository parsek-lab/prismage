import { LIGHT_PREFERENCE_QUERY, THEME_STORAGE_KEY } from './theme';

/**
 * Runs before the app bundle to apply the same rule as `resolveTheme` before
 * the first paint. `web/index.html` embeds this exact text; `theme.test.tsx`
 * fails when the two drift apart.
 */
export const THEME_INIT_SCRIPT = `(function () {
  var stored = null;
  try { stored = localStorage.getItem('${THEME_STORAGE_KEY}'); } catch (error) { stored = null; }
  var theme = stored === 'light' || stored === 'dark' || stored === 'sgajo' || stored === 'system' ? stored : 'system';
  var prefersLight = false;
  try { prefersLight = window.matchMedia('${LIGHT_PREFERENCE_QUERY}').matches === true; } catch (error) { prefersLight = false; }
  var resolved = theme === 'light' ? 'light' : theme === 'dark' || theme === 'sgajo' ? 'dark' : prefersLight ? 'light' : 'dark';
  var root = document.documentElement;
  if (resolved === 'dark') { root.classList.add('dark'); } else { root.classList.remove('dark'); }
  if (theme === 'sgajo') { root.dataset.theme = 'sgajo'; } else { delete root.dataset.theme; }
  root.style.colorScheme = resolved;
})();`;
