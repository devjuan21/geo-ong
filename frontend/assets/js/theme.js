/**
 * GeoSafe — Centralized Theme Controller (Light / Dark Mode)
 * Loaded synchronously in <head> across all pages to prevent FOUC.
 * Persists explicit user choice in localStorage ('geosafe_theme') and
 * falls back to OS prefers-color-scheme when no explicit preference is saved.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'geosafe_theme';
  var TRANSITION_CLASS = 'gs-theme-transitioning';
  var TRANSITION_DURATION_MS = 360;
  var transitionTimer = null;

  var mediaQuery = typeof global.matchMedia === 'function'
    ? global.matchMedia('(prefers-color-scheme: dark)')
    : null;

  function prefersReducedMotion() {
    return Boolean(
      typeof global.matchMedia === 'function' &&
      global.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function getSavedPreference() {
    try {
      var val = global.localStorage ? global.localStorage.getItem(STORAGE_KEY) : null;
      return val === 'light' || val === 'dark' ? val : null;
    } catch (_) {
      return null;
    }
  }

  function resolveEffectiveTheme() {
    var saved = getSavedPreference();
    if (saved) return saved;
    return mediaQuery && mediaQuery.matches ? 'dark' : 'light';
  }

  function applyThemeToDocument(theme, animate) {
    var isDark = theme === 'dark';
    var root = document.documentElement;
    if (!root) return;

    var shouldAnimate = Boolean(animate) && !prefersReducedMotion();

    if (shouldAnimate) {
      if (transitionTimer) {
        clearTimeout(transitionTimer);
        transitionTimer = null;
      }
      root.classList.add(TRANSITION_CLASS);
      // Force style flush so browsers register starting colors with transitions active
      void root.offsetWidth;
      transitionTimer = setTimeout(function () {
        root.classList.remove(TRANSITION_CLASS);
        transitionTimer = null;
      }, TRANSITION_DURATION_MS);
    } else if (!animate) {
      root.classList.remove(TRANSITION_CLASS);
    }

    root.classList.toggle('dark', isDark);
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
  }

  // Apply immediately before first paint (without transition) to prevent theme flash
  applyThemeToDocument(resolveEffectiveTheme(), false);

  var DUAL_ICON_HTML =
    '<span class="gs-theme-icon-stack" aria-hidden="true">' +
    '<svg class="gs-theme-icon-sun" fill="none" stroke="currentColor" viewBox="0 0 24 24">' +
    '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" ' +
    'd="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z">' +
    '</path></svg>' +
    '<svg class="gs-theme-icon-moon" fill="none" stroke="currentColor" viewBox="0 0 24 24">' +
    '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" ' +
    'd="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z">' +
    '</path></svg>' +
    '</span>';

  function syncToggleButtons() {
    var theme = resolveEffectiveTheme();
    var isDark = theme === 'dark';
    var buttons = document.querySelectorAll('[data-geosafe-theme-toggle]');
    buttons.forEach(function (btn) {
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btn.setAttribute('aria-label', isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode');
      btn.setAttribute('title', isDark ? 'Dark Mode active — Switch to Light Mode' : 'Light Mode active — Switch to Dark Mode');

      var iconHost = btn.querySelector('[data-theme-icon]');
      if (iconHost && !iconHost.querySelector('.gs-theme-icon-stack')) {
        iconHost.innerHTML = DUAL_ICON_HTML;
      }
      var labelHost = btn.querySelector('[data-theme-label]');
      if (labelHost) {
        labelHost.textContent = isDark ? 'Dark' : 'Light';
      }
    });
  }

  function setTheme(nextTheme, opts) {
    var persist = !opts || opts.persist !== false;
    var animate = !opts || opts.animate !== false;
    var theme = nextTheme === 'dark' ? 'dark' : 'light';
    if (persist) {
      try {
        if (global.localStorage) {
          global.localStorage.setItem(STORAGE_KEY, theme);
        }
      } catch (_) {}
    }
    applyThemeToDocument(theme, animate);
    syncToggleButtons();
    try {
      global.dispatchEvent(new CustomEvent('geosafe:theme-changed', { detail: { theme: theme } }));
    } catch (_) {}
    return theme;
  }

  function toggle() {
    var current = resolveEffectiveTheme();
    return setTheme(current === 'dark' ? 'light' : 'dark', { persist: true, animate: true });
  }

  function renderToggleButton(options) {
    var opts = options || {};
    var showLabel = opts.showLabel !== false;
    var extraClass = opts.className || '';
    var theme = resolveEffectiveTheme();
    var isDark = theme === 'dark';
    var labelText = isDark ? 'Dark' : 'Light';

    return (
      '<button type="button" data-geosafe-theme-toggle ' +
      'onclick="window.GeoSafeTheme && window.GeoSafeTheme.toggle()" ' +
      'aria-pressed="' + (isDark ? 'true' : 'false') + '" ' +
      'aria-label="' + (isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode') + '" ' +
      'title="' + (isDark ? 'Dark Mode active — Switch to Light Mode' : 'Light Mode active — Switch to Dark Mode') + '" ' +
      'class="gs-theme-toggle inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors flex-shrink-0 ' + extraClass + '">' +
      '<span data-theme-icon class="inline-flex items-center justify-center">' + DUAL_ICON_HTML + '</span>' +
      (showLabel ? '<span data-theme-label class="hidden sm:inline">' + labelText + '</span>' : '') +
      '</button>'
    );
  }

  if (mediaQuery) {
    var handleSystemChange = function () {
      if (!getSavedPreference()) {
        var next = resolveEffectiveTheme();
        applyThemeToDocument(next, true);
        syncToggleButtons();
        try {
          global.dispatchEvent(new CustomEvent('geosafe:theme-changed', { detail: { theme: next } }));
        } catch (_) {}
      }
    };
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemChange);
    } else if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleSystemChange);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', syncToggleButtons);
    } else {
      syncToggleButtons();
    }
  }

  global.GeoSafeTheme = {
    STORAGE_KEY: STORAGE_KEY,
    getTheme: resolveEffectiveTheme,
    isDark: function () { return resolveEffectiveTheme() === 'dark'; },
    setTheme: setTheme,
    toggle: toggle,
    syncToggleButtons: syncToggleButtons,
    renderToggleButton: renderToggleButton,
  };
})(window);
