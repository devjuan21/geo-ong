/**
 * GeoSafe — Reusable My Ongoing Reports & Rescue Requests Component
 * Mounted on both Resident Home Dashboard (index.html) and Report / Rescue (report-rescue.html).
 * Renders only the authenticated Resident's active records from genuine PostgreSQL APIs.
 */
(function (global) {
  'use strict';

  const CLOSED_STATUSES = new Set([
    'resolved',
    'completed',
    'cancelled',
    'false_alarm',
    'dismissed',
    'rejected',
  ]);

  const REALTIME_EVENTS = new Set([
    'new-report',
    'new-incident-report',
    'new-rescue-request',
    'rescue-assignment-updated',
    'rescue-status-updated',
    'status-update',
    'report-verification-result',
    'incident-resolved',
    'assignment:outcome',
    'rescue:transport-updated',
    'reconnect-sync',
  ]);

  let inFlightFetch = null;
  let cachedOngoingItems = [];
  const mountedInstances = new Map();
  let realtimeBound = false;

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-PH', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function isOngoingRecord(item) {
    if (!item) return false;
    const raw = String(item.rawStatus || '').trim().toLowerCase();
    const display = String(item.status || '').trim().toLowerCase();
    return !CLOSED_STATUSES.has(raw) && !CLOSED_STATUSES.has(display);
  }

  function getStatusBadgeClasses(status) {
    const s = String(status || '').toLowerCase();
    if (s.includes('resolved') || s.includes('completed')) {
      return {
        pill: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        dot: 'bg-emerald-500',
      };
    }
    if (s.includes('on scene') || s.includes('responding') || s.includes('en route') || s.includes('in progress')) {
      return {
        pill: 'bg-blue-50 text-blue-700 border-blue-200',
        dot: 'bg-blue-500 animate-pulse',
      };
    }
    if (s.includes('verified') || s.includes('assigned')) {
      return {
        pill: 'bg-blue-50 text-blue-700 border-blue-200',
        dot: 'bg-blue-500',
      };
    }
    return {
      pill: 'bg-amber-50 text-amber-800 border-amber-200',
      dot: 'bg-amber-500',
    };
  }

  function normalizeRecords(reportsRes, rescuesRes) {
    const reports = Array.isArray(reportsRes) ? reportsRes : [];
    const rescues = Array.isArray(rescuesRes) ? rescuesRes : [];

    const normalizedReports = reports.map((r) => ({
      kind: 'report',
      dbId: r.databaseId || null,
      typeLabel: 'Incident Report',
      ref: r.referenceNumber || r.id || '',
      title: r.title || r.incidentType || 'Incident Report',
      category: r.incidentType || r.incident_type || 'Incident',
      description: r.description || '',
      location: r.location || r.address || 'Barangay Bayanan',
      status: r.status || 'Pending Verification',
      rawStatus: r.rawStatus || r.status || 'pending',
      latestAt: r.submittedAt || r.created_at || r.createdAt || null,
      submittedAt: r.submittedAt || r.created_at || r.createdAt || null,
    }));

    const normalizedRescues = rescues.map((q) => {
      const updates = Array.isArray(q.updates) ? q.updates : [];
      const latestUpdate = updates.length ? updates[updates.length - 1] : null;
      return {
        kind: 'rescue',
        dbId: q.dbId || null,
        typeLabel: 'Rescue Request',
        ref: q.referenceNumber || q.id || '',
        title: q.emergencyType || q.emergency_type || 'Rescue Request',
        category: q.emergencyType || q.emergency_type || 'Emergency Rescue',
        description: q.description || q.vulnerableDetails || '',
        location: q.location || q.address || 'Barangay Bayanan',
        status: q.status || 'Pending Dispatch',
        rawStatus: q.status || 'Pending Dispatch',
        latestAt: (latestUpdate && latestUpdate.timestamp) || q.requestDate || q.created_at || q.createdAt || null,
        submittedAt: q.requestDate || q.created_at || q.createdAt || null,
      };
    });

    return [...normalizedReports, ...normalizedRescues]
      .filter(isOngoingRecord)
      .sort((a, b) => {
        const ta = a.latestAt ? new Date(a.latestAt).getTime() : 0;
        const tb = b.latestAt ? new Date(b.latestAt).getTime() : 0;
        return tb - ta;
      });
  }

  async function fetchOngoingRecords() {
    if (!global.geoSafeStore) return [];
    if (inFlightFetch) return inFlightFetch;

    inFlightFetch = Promise.all([
      global.geoSafeStore.getReports(),
      global.geoSafeStore.getRescueRequests(),
    ])
      .then(([reportsRes, rescuesRes]) => {
        cachedOngoingItems = normalizeRecords(reportsRes, rescuesRes);
        return cachedOngoingItems;
      })
      .finally(() => {
        inFlightFetch = null;
      });

    return inFlightFetch;
  }

  function renderCardHtml(item, idx) {
    const isRescue = item.kind === 'rescue';
    const iconSvg = isRescue
      ? '<svg class="w-4 h-4 text-[#D93636]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="4"></circle><line x1="4.93" y1="4.93" x2="9.17" y2="9.17"></line><line x1="14.83" y1="14.83" x2="19.07" y2="19.07"></line><line x1="14.83" y1="9.17" x2="19.07" y2="4.93"></line><line x1="4.93" y1="19.07" x2="9.17" y2="14.83"></line></svg>'
      : '<svg class="w-4 h-4 text-[#2563EB]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>';
    const iconWrap = isRescue
      ? 'bg-red-50 border-red-200'
      : 'bg-blue-50 border-blue-200';
    const typePill = isRescue
      ? 'bg-red-50 text-[#D93636] border-red-200'
      : 'bg-amber-50 text-amber-800 border-amber-200';
    const statusStyle = getStatusBadgeClasses(item.status);
    const dateText = formatDateTime(item.latestAt || item.submittedAt);
    const showCategory = item.category && item.title && item.category.toLowerCase() !== item.title.toLowerCase();

    return `
      <button type="button" data-ongoing-idx="${idx}"
        class="w-full text-left p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-[#2563EB] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] transition-all space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2 min-w-0 flex-wrap">
            <span class="w-7 h-7 rounded-md border ${iconWrap} flex items-center justify-center flex-shrink-0">
              ${iconSvg}
            </span>
            <span class="inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-bold ${typePill}">
              ${esc(item.typeLabel)}
            </span>
            ${item.ref ? `<span class="font-mono text-[11px] font-bold text-[#0F172A] gs-tabular">${esc(item.ref)}</span>` : ''}
          </div>
          <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10px] font-bold flex-shrink-0 ${statusStyle.pill}">
            <span class="w-1.5 h-1.5 rounded-full ${statusStyle.dot}" aria-hidden="true"></span>
            <span>${esc(item.status)}</span>
          </span>
        </div>

        <div class="min-w-0">
          <p class="text-xs sm:text-sm font-bold text-[#0F172A] leading-snug truncate">${esc(item.title || item.category)}</p>
          ${showCategory ? `<p class="text-[11px] font-medium text-[#475569] truncate mt-0.5">${esc(item.category)}</p>` : ''}
        </div>

        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[#64748B] pt-1 border-t border-slate-200/80">
          <span class="inline-flex items-center gap-1 min-w-0 flex-1">
            <svg class="w-3.5 h-3.5 text-[#F5B900] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"></path>
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"></path>
            </svg>
            <span class="truncate">${esc(item.location)}</span>
          </span>
          ${dateText ? `<span class="whitespace-nowrap flex-shrink-0 gs-tabular">${esc(dateText)}</span>` : ''}
        </div>
      </button>
    `;
  }

  function renderIntoContainer(containerId, items, options) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!Array.isArray(items) || items.length === 0) {
      container.innerHTML = '';
      container.classList.add('hidden');
      return;
    }

    container.className = 'bg-white rounded-lg border border-slate-200 p-3.5 sm:p-4 space-y-2.5 shadow-subtle';
    container.setAttribute('aria-label', 'My Ongoing Reports and Rescue Requests');
    container.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-2 h-2 rounded-full bg-[#2563EB] flex-shrink-0 animate-pulse" aria-hidden="true"></span>
          <h2 class="text-xs sm:text-sm font-bold text-[#0F172A] truncate">My Ongoing Reports &amp; Rescue Requests</h2>
        </div>
        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 flex-shrink-0 gs-tabular">
          ${items.length} Active
        </span>
      </div>
      <div class="space-y-2" data-ongoing-list>
        ${items.map((item, idx) => renderCardHtml(item, idx)).join('')}
      </div>
    `;

    container.querySelectorAll('[data-ongoing-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-ongoing-idx'));
        const item = items[idx];
        if (!item) return;
        if (options && typeof options.onOpenItem === 'function') {
          options.onOpenItem(item);
          return;
        }
        const targetRef = item.ref || item.dbId;
        if (targetRef) {
          global.location.href = `report-rescue.html?openRef=${encodeURIComponent(String(targetRef))}`;
        } else {
          global.location.href = 'report-rescue.html';
        }
      });
    });
  }

  function renderErrorIntoContainer(containerId, message) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.className = 'bg-white rounded-lg border border-red-200 p-3.5 text-xs text-red-700 shadow-subtle';
    container.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold">${esc(message || 'Unable to load ongoing reports and rescue requests.')}</span>
      </div>
    `;
  }

  async function refreshAll() {
    if (mountedInstances.size === 0) return [];
    try {
      const items = await fetchOngoingRecords();
      mountedInstances.forEach((opts, containerId) => {
        renderIntoContainer(containerId, items, opts);
      });
      return items;
    } catch (err) {
      mountedInstances.forEach((_opts, containerId) => {
        renderErrorIntoContainer(containerId, err && err.message ? err.message : 'Unable to load ongoing requests.');
      });
      return [];
    }
  }

  function bindRealtime() {
    if (realtimeBound || typeof global.addEventListener !== 'function') return;
    realtimeBound = true;
    global.addEventListener('geosafe:realtime-update', (ev) => {
      const evtName = ev && ev.detail ? ev.detail.event : '';
      if (!evtName || REALTIME_EVENTS.has(evtName)) {
        refreshAll();
      }
    });
  }

  async function mount(containerId, options = {}) {
    if (!containerId) return [];
    mountedInstances.set(containerId, options);
    bindRealtime();
    return refreshAll();
  }

  function renderFromExisting(containerId, allItems, options = {}) {
    if (!containerId) return;
    mountedInstances.set(containerId, options);
    bindRealtime();
    const ongoing = (Array.isArray(allItems) ? allItems : [])
      .map((item) => ({
        ...item,
        latestAt: item.latestAt || (Array.isArray(item.updates) && item.updates.length ? item.updates[item.updates.length - 1].timestamp : null) || item.submittedAt,
      }))
      .filter(isOngoingRecord);
    cachedOngoingItems = ongoing;
    renderIntoContainer(containerId, ongoing, options);
  }

  global.GeoSafeOngoingRequests = {
    mount,
    refreshAll,
    renderFromExisting,
    isOngoingRecord,
    getCached: () => cachedOngoingItems,
  };
})(window);
