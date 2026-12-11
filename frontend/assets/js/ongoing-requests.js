/**
 * GeoSafe — Reusable "My Ongoing Reports & Rescue Requests" Component
 * Shared across Resident Home Dashboard (index.html) and Report / Rescue (report-rescue.html).
 * Uses genuine PostgreSQL records via window.geoSafeStore with in-flight request coalescing.
 */
(function (global) {
  'use strict';

  var CLOSED_STATUSES = new Set([
    'resolved',
    'completed',
    'cancelled',
    'false_alarm',
    'dismissed',
    'rejected',
  ]);

  var inFlightFetch = null;

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isOngoing(item) {
    if (!item) return false;
    var raw = String(item.rawStatus || '').trim().toLowerCase();
    var display = String(item.status || '').trim().toLowerCase();
    return !CLOSED_STATUSES.has(raw) && !CLOSED_STATUSES.has(display);
  }

  function formatTimestamp(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function formatDisplayStatus(status) {
    var s = String(status || '').trim();
    if (!s || s.toLowerCase() === 'pending dispatch') {
      return 'Pending Acceptance';
    }
    return s;
  }

  function getStatusBadgeClasses(status) {
    var s = String(status || '').toLowerCase();
    if (s.includes('resolved') || s.includes('completed')) {
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    }
    if (s.includes('pending')) {
      return 'bg-amber-50 text-amber-800 border-amber-200';
    }
    if (
      s.includes('verified') ||
      s.includes('assigned') ||
      s.includes('responding') ||
      s.includes('en route') ||
      s.includes('on scene') ||
      s.includes('on site') ||
      s.includes('in progress') ||
      s.includes('accepted')
    ) {
      return 'bg-blue-50 text-blue-700 border-blue-200';
    }
    if (s.includes('rejected') || s.includes('cancelled') || s.includes('dismissed')) {
      return 'bg-red-50 text-red-700 border-red-200';
    }
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }

  function normalizeRecords(reportsRes, rescuesRes) {
    var reports = Array.isArray(reportsRes) ? reportsRes : [];
    var rescues = Array.isArray(rescuesRes) ? rescuesRes : [];

    var normalizedReports = reports.map(function (r) {
      return {
        kind: 'report',
        dbId: r.databaseId || r.id || null,
        typeLabel: 'Incident Report',
        ref: r.referenceNumber || r.id || '',
        title: r.title || r.incidentType || 'Incident Report',
        category: r.incidentType || r.incident_type || 'Incident',
        location: r.location || r.address || 'Barangay Bayanan',
        status: r.status || 'Pending Verification',
        rawStatus: r.rawStatus || r.status || 'pending',
        submittedAt: r.submittedAt || r.created_at || r.createdAt || null,
        latestUpdateAt: r.submittedAt || r.created_at || r.createdAt || null,
      };
    });

    var normalizedRescues = rescues.map(function (q) {
      var updates = Array.isArray(q.updates) ? q.updates : [];
      var lastTs = updates.length
        ? updates[updates.length - 1].timestamp || q.requestDate || q.created_at
        : q.requestDate || q.created_at || q.createdAt || null;

      return {
        kind: 'rescue',
        dbId: q.dbId || null,
        typeLabel: 'Rescue Request',
        ref: q.referenceNumber || q.id || '',
        title: q.emergencyType || q.emergency_type || 'Rescue Request',
        category: q.emergencyType || q.emergency_type || 'Emergency Rescue',
        location: q.location || q.address || 'Barangay Bayanan',
        status: formatDisplayStatus(q.status || 'Pending Acceptance'),
        rawStatus: q.status || 'Pending Dispatch',
        submittedAt: q.requestDate || q.created_at || q.createdAt || null,
        latestUpdateAt: lastTs,
      };
    });

    return normalizedReports
      .concat(normalizedRescues)
      .filter(isOngoing)
      .sort(function (a, b) {
        var ta = a.latestUpdateAt ? new Date(a.latestUpdateAt).getTime() : 0;
        var tb = b.latestUpdateAt ? new Date(b.latestUpdateAt).getTime() : 0;
        return tb - ta;
      });
  }

  async function fetchOngoing(opts) {
    var force = opts && opts.force;
    if (!global.geoSafeStore) return [];
    if (inFlightFetch && !force) return inFlightFetch;

    inFlightFetch = Promise.all([
      global.geoSafeStore.getReports(),
      global.geoSafeStore.getRescueRequests(),
    ])
      .then(function (results) {
        return normalizeRecords(results[0], results[1]);
      })
      .finally(function () {
        inFlightFetch = null;
      });

    return inFlightFetch;
  }

  function buildCardHtml(item, idx) {
    var isRescue = item.kind === 'rescue';
    var iconSvg = isRescue
      ? '<svg class="w-4 h-4 text-[#D93636]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="4"></circle><line x1="4.93" y1="4.93" x2="9.17" y2="9.17"></line><line x1="14.83" y1="14.83" x2="19.07" y2="19.07"></line><line x1="14.83" y1="9.17" x2="19.07" y2="4.93"></line><line x1="4.93" y1="19.07" x2="9.17" y2="14.83"></line></svg>'
      : '<svg class="w-4 h-4 text-[#2563EB]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>';
    var iconWrapClass = isRescue
      ? 'bg-red-50 border-red-200'
      : 'bg-blue-50 border-blue-200';
    var typePillClass = isRescue
      ? 'bg-red-50 text-red-700 border-red-200'
      : 'bg-amber-50 text-amber-800 border-amber-200';
    var displayStatus = formatDisplayStatus(item.status);
    var statusClass = getStatusBadgeClasses(displayStatus);
    var dateStr = formatTimestamp(item.latestUpdateAt || item.submittedAt);
    var showCategoryLine =
      item.category &&
      item.title &&
      String(item.category).trim().toLowerCase() !== String(item.title).trim().toLowerCase();

    return (
      '<button type="button" data-ongoing-idx="' + idx + '" ' +
      'data-ongoing-ref="' + esc(item.ref) + '" ' +
      'data-ongoing-kind="' + esc(item.kind) + '" ' +
      'aria-label="Open ' + esc(item.typeLabel) + ' ' + esc(item.ref || item.title) + ' details" ' +
      'class="w-full text-left p-3 sm:p-3.5 rounded-[10px] border border-slate-200 bg-slate-50 hover:bg-white hover:border-[#2563EB] active:scale-[0.995] transition-all flex items-start gap-3 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]">' +
        '<div class="w-9 h-9 rounded-[8px] border ' + iconWrapClass + ' flex items-center justify-center flex-shrink-0 mt-0.5">' +
          iconSvg +
        '</div>' +
        '<div class="min-w-0 flex-1 space-y-1.5">' +
          '<div class="flex items-center justify-between gap-2 flex-wrap">' +
            '<div class="flex items-center gap-1.5 min-w-0 flex-wrap">' +
              '<span class="inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-bold ' + typePillClass + '">' + esc(item.typeLabel) + '</span>' +
              (item.ref ? '<span class="font-mono text-[11px] font-bold text-[#202020]">' + esc(item.ref) + '</span>' : '') +
            '</div>' +
            '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full border text-[10px] font-bold flex-shrink-0 ' + statusClass + '">' + esc(displayStatus) + '</span>' +
          '</div>' +
          '<p class="text-xs sm:text-sm font-bold text-[#202020] leading-snug truncate">' + esc(item.title) + '</p>' +
          '<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#64748B]">' +
            (showCategoryLine ? '<span class="font-medium truncate">' + esc(item.category) + '</span>' : '') +
            '<span class="inline-flex items-center gap-1 min-w-0 max-w-full">' +
              '<svg class="w-3 h-3 flex-shrink-0 text-[#64748B]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"></path><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>' +
              '<span class="truncate">' + esc(item.location) + '</span>' +
            '</span>' +
            (dateStr ? '<span class="whitespace-nowrap">' + esc(dateStr) + '</span>' : '') +
          '</div>' +
        '</div>' +
      '</button>'
    );
  }

  function renderIntoSection(sectionEl, items, options) {
    if (!sectionEl) return;
    var list = Array.isArray(items) ? items : [];

    if (list.length === 0) {
      sectionEl.innerHTML = '';
      sectionEl.classList.add('hidden');
      return;
    }

    var cardsHtml = list.map(buildCardHtml).join('');
    sectionEl.className = 'bg-white rounded-[10px] border border-slate-200 p-3.5 sm:p-4 space-y-2.5 shadow-sm';
    sectionEl.setAttribute('aria-label', 'My Ongoing Reports and Rescue Requests');
    sectionEl.innerHTML =
      '<div class="flex items-center justify-between gap-2">' +
        '<div class="flex items-center gap-2 min-w-0">' +
          '<span class="w-2 h-2 rounded-full bg-[#2563EB] flex-shrink-0 animate-pulse" aria-hidden="true"></span>' +
          '<h2 class="text-xs sm:text-sm font-bold text-[#202020] truncate">My Ongoing Reports &amp; Rescue Requests</h2>' +
        '</div>' +
        '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 flex-shrink-0 gs-tabular">' +
          list.length + ' Active' +
        '</span>' +
      '</div>' +
      '<div class="space-y-2">' + cardsHtml + '</div>';

    var onSelect = options && typeof options.onSelect === 'function' ? options.onSelect : null;
    sectionEl.querySelectorAll('[data-ongoing-idx]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-ongoing-idx'));
        var chosen = list[idx];
        if (!chosen) return;
        if (onSelect) {
          onSelect(chosen);
          return;
        }
        var targetUrl = chosen.ref
          ? 'report-rescue.html?openRef=' + encodeURIComponent(chosen.ref)
          : 'report-rescue.html';
        global.location.href = targetUrl;
      });
    });
  }

  async function loadAndRender(sectionId, options) {
    var sectionEl = document.getElementById(sectionId);
    if (!sectionEl) return [];
    try {
      var items = await fetchOngoing(options);
      renderIntoSection(sectionEl, items, options);
      return items;
    } catch (err) {
      console.warn('[OngoingRequests] Failed to load ongoing records:', err.message);
      sectionEl.innerHTML = '';
      sectionEl.classList.add('hidden');
      return [];
    }
  }

  global.GeoSafeOngoingRequests = {
    isOngoing: isOngoing,
    fetchOngoing: fetchOngoing,
    renderIntoSection: renderIntoSection,
    loadAndRender: loadAndRender,
  };
})(window);
