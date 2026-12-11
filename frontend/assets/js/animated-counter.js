/**
 * GeoSafe — Lightweight Reusable Animated Number Counter
 * Smoothly animates dashboard & analytics KPIs from 0 on initial load
 * and from the currently displayed value on subsequent real-time/filter updates.
 * Respects `prefers-reduced-motion` and cleans up timers/rAF handles.
 */
(function (global) {
  'use strict';

  const activeHandles = new WeakMap();
  const trackedElements = new Set();

  function prefersReducedMotion() {
    return Boolean(
      typeof global.matchMedia === 'function' &&
        global.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function cancelElement(el) {
    if (!el) return;
    const handle = activeHandles.get(el);
    if (!handle) return;
    if (handle.timerId !== null && handle.timerId !== undefined) {
      global.clearTimeout(handle.timerId);
    }
    if (handle.rafId !== null && handle.rafId !== undefined && typeof global.cancelAnimationFrame === 'function') {
      global.cancelAnimationFrame(handle.rafId);
    }
    activeHandles.delete(el);
    trackedElements.delete(el);
  }

  function cancelAll() {
    Array.from(trackedElements).forEach((el) => cancelElement(el));
    trackedElements.clear();
  }

  function formatNumber(val, opts) {
    if (typeof opts.formatter === 'function') {
      return opts.formatter(val);
    }
    const decimals = Number.isInteger(opts.decimals) && opts.decimals > 0 ? opts.decimals : 0;
    const prefix = opts.prefix || '';
    const suffix = opts.suffix || '';
    let body;
    if (decimals > 0) {
      body = Number(val).toFixed(decimals);
    } else if (opts.useLocale !== false) {
      body = Math.round(Number(val)).toLocaleString();
    } else {
      body = String(Math.round(Number(val)));
    }
    return `${prefix}${body}${suffix}`;
  }

  /**
   * Animate a DOM element's numeric text content.
   * @param {HTMLElement|null} el
   * @param {number|string|null|undefined} targetValue
   * @param {Object} [options]
   */
  function animate(el, targetValue, options = {}) {
    if (!el) return;

    const isUnavailable =
      targetValue === null ||
      targetValue === undefined ||
      targetValue === '' ||
      !Number.isFinite(Number(targetValue));

    if (isUnavailable) {
      cancelElement(el);
      delete el.dataset.gsCounterCurrent;
      delete el.dataset.gsCounterTarget;
      el.textContent = options.emptyText !== undefined ? options.emptyText : '—';
      return;
    }

    const target = Number(targetValue);
    const hasInitialized = el.dataset.gsCounterInitialized === '1';
    const currentRaw = Number(el.dataset.gsCounterCurrent);
    const startValue =
      options.forceFromZero === true
        ? 0
        : hasInitialized && Number.isFinite(currentRaw)
          ? currentRaw
          : 0;

    // If already showing the exact target and no forced restart, keep DOM untouched
    if (
      hasInitialized &&
      options.forceFromZero !== true &&
      Number.isFinite(currentRaw) &&
      Math.abs(currentRaw - target) < 1e-6 &&
      el.dataset.gsCounterSuffix === String(options.suffix || '') &&
      el.dataset.gsCounterPrefix === String(options.prefix || '')
    ) {
      el.textContent = formatNumber(target, options);
      return;
    }

    cancelElement(el);
    el.dataset.gsCounterInitialized = '1';
    el.dataset.gsCounterTarget = String(target);
    el.dataset.gsCounterSuffix = String(options.suffix || '');
    el.dataset.gsCounterPrefix = String(options.prefix || '');

    if (
      prefersReducedMotion() ||
      typeof global.requestAnimationFrame !== 'function' ||
      Math.abs(target - startValue) < 1e-6
    ) {
      el.dataset.gsCounterCurrent = String(target);
      el.textContent = formatNumber(target, options);
      return;
    }

    const duration = Math.max(250, Math.min(2000, Number(options.duration || 950)));
    const delay = hasInitialized && options.forceFromZero !== true ? 0 : Math.max(0, Number(options.delay || 0));

    // Set initial frame immediately so placeholder never flashes
    el.dataset.gsCounterCurrent = String(startValue);
    el.textContent = formatNumber(startValue, options);

    const handle = { timerId: null, rafId: null };
    activeHandles.set(el, handle);
    trackedElements.add(el);

    const startAnimation = () => {
      handle.timerId = null;
      let startTs = null;

      const step = (ts) => {
        if (!activeHandles.has(el)) return;
        if (startTs === null) startTs = ts;
        const elapsed = ts - startTs;
        const progress = Math.min(1, elapsed / duration);
        const eased = easeOutCubic(progress);
        const currentVal = startValue + (target - startValue) * eased;

        el.dataset.gsCounterCurrent = String(currentVal);
        el.textContent = formatNumber(currentVal, options);

        if (progress < 1) {
          handle.rafId = global.requestAnimationFrame(step);
        } else {
          el.dataset.gsCounterCurrent = String(target);
          el.textContent = formatNumber(target, options);
          activeHandles.delete(el);
          trackedElements.delete(el);
        }
      };

      handle.rafId = global.requestAnimationFrame(step);
    };

    if (delay > 0) {
      handle.timerId = global.setTimeout(startAnimation, delay);
    } else {
      startAnimation();
    }
  }

  /**
   * Animate a group of KPI elements with a subtle stagger.
   * @param {Array<{el: HTMLElement|null, value: number|null|undefined, decimals?: number, prefix?: string, suffix?: string, emptyText?: string, formatter?: Function}>} items
   * @param {Object} [baseOptions]
   */
  function animateGroup(items, baseOptions = {}) {
    if (!Array.isArray(items)) return;
    const staggerMs = Number.isFinite(Number(baseOptions.staggerMs)) ? Number(baseOptions.staggerMs) : 55;
    items.forEach((item, idx) => {
      if (!item || !item.el) return;
      animate(item.el, item.value, {
        ...baseOptions,
        ...item,
        delay: item.delay !== undefined ? item.delay : idx * staggerMs,
      });
    });
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('pagehide', cancelAll);
    global.addEventListener('beforeunload', cancelAll);
  }

  global.GeoSafeCounter = {
    animate,
    animateGroup,
    cancelElement,
    cancelAll,
  };
})(typeof window !== 'undefined' ? window : globalThis);
