(() => {
  'use strict';

  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WINDOWS = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: '7 days' },
    { id: 'month', label: '30 days' },
    { id: 'all', label: 'All time' },
  ];
  const WINDOW_TITLE = { today: 'today', week: '7 days', month: '30 days', all: 'all time' };
  const PERIOD_TITLE = { '7': 'last 7 days', '30': 'last 30 days', all: 'all time' };
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const AGENT_PALETTE = [
    'var(--accent)', 'var(--cache-read)', 'var(--output)', 'var(--cache-write)',
    'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)',
    'var(--series-9)', 'var(--series-10)', 'var(--series-11)', 'var(--series-12)',
    'var(--series-13)', 'var(--series-14)', 'var(--series-15)', 'var(--series-16)',
  ];
  const THEME_KEY = 'ccusage-dashboard-theme';

  const state = {
    data: null,
    viewDays: [],
    providers: [],
    providerIndex: new Map(),
    modelIndex: new Map(),
    modelNames: new Map(),
    selectedProvider: 'all',
    selectedWindow: 'month',
    customRange: null,
    heatPeriod: '30',
    rhythmPeriod: '30',
    loading: false,
  };

  const els = {
    metrics: document.getElementById('metrics'),
    chart: document.getElementById('chart'),
    chartTitle: document.getElementById('chart-title'),
    chartSub: document.getElementById('chart-sub'),
    chartFoot: document.getElementById('chart-foot'),
    avgLegend: document.getElementById('avg-legend'),
    chartLegend: document.getElementById('chart-legend'),
    chartWrap: document.querySelector('.chart-wrap'),
    tooltip: document.getElementById('tooltip'),
    models: document.getElementById('models'),
    modelsSub: document.getElementById('models-sub'),
    modelsNote: document.getElementById('models-note'),
    agents: document.getElementById('agents'),
    providerButton: document.getElementById('provider-button'),
    providerMenu: document.getElementById('provider-list'),
    providerValue: document.getElementById('provider-value'),
    dateButton: document.getElementById('date-button'),
    dateValue: document.getElementById('date-value'),
    datePopover: document.getElementById('date-popover'),
    status: document.getElementById('status'),
    statusText: document.getElementById('status-text'),
    refresh: document.getElementById('refresh'),
    themeToggle: document.getElementById('theme-toggle'),
    banner: document.getElementById('banner'),
    heatmap: document.getElementById('heatmap'),
    heatSub: document.getElementById('heat-sub'),
    rhythm: document.getElementById('rhythm'),
    rhythmSub: document.getElementById('rhythm-sub'),
    insights: document.getElementById('insights'),
    insightsSub: document.getElementById('insights-sub'),
    heatTip: document.getElementById('heat-tip'),
    dialog: document.getElementById('model-dialog'),
    dialogTitle: document.getElementById('model-dialog-title'),
    dialogMeta: document.getElementById('dialog-meta'),
    dialogBody: document.getElementById('dialog-body'),
    dialogClose: document.getElementById('dialog-close'),
  };

  let chartPoints = [];
  const datePicker = {
    open: false,
    mode: 'day',
    viewYear: 0,
    viewMonth: 0,
    pendingStart: null,
  };

  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function esc(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTokens(value) {
    const n = Math.max(0, num(value));
    if (n >= 1e9) return `${(n / 1e9).toLocaleString('en-US', { maximumFractionDigits: 2 })}B`;
    if (n >= 1e6) return `${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
    if (n >= 1e3) {
      const digits = n >= 1e5 ? 0 : n >= 1e4 ? 1 : 2;
      return `${(n / 1e3).toLocaleString('en-US', { maximumFractionDigits: digits })}K`;
    }
    return Math.round(n).toLocaleString('en-US');
  }

  function fmtFull(value) {
    return Math.round(num(value)).toLocaleString('en-US');
  }

  function fmtCost(value) {
    const n = num(value);
    if (n === 0) return '$0';
    const abs = Math.abs(n);
    const digits = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }

  function fmtPct(value, digits) {
    return num(value).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function parseIso(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!m) return new Date();
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function isoOf(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDays(date, days) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() + days);
    return d;
  }

  function fmtDay(iso, withYear) {
    const d = parseIso(iso);
    return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}${withYear ? `, ${d.getFullYear()}` : ''}`;
  }

  function fmtRange(startIso, endIso) {
    const a = parseIso(startIso);
    const b = parseIso(endIso);
    const withYear = a.getFullYear() !== b.getFullYear();
    if (startIso === endIso) return fmtDay(startIso, withYear);
    return `${fmtDay(startIso, withYear)} – ${fmtDay(endIso, withYear)}`;
  }

  function fmtShortIso(iso) {
    const d = parseIso(iso);
    return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
  }

  function fmtCustomRange(startIso, endIso) {
    const todayYear = state.data ? parseIso(state.data.today).getFullYear() : new Date().getFullYear();
    const a = parseIso(startIso);
    const b = parseIso(endIso);
    const withYear = a.getFullYear() !== todayYear || b.getFullYear() !== todayYear;
    if (startIso === endIso) return fmtDay(startIso, withYear);
    const endWithYear = withYear || a.getFullYear() !== b.getFullYear();
    return `${fmtDay(startIso, withYear)} – ${fmtDay(endIso, endWithYear)}`;
  }

  function freshTotal(day) {
    return num(day.input) + num(day.output);
  }

  function countDaysInclusive(startIso, endIso) {
    let count = 0;
    const end = parseIso(endIso);
    for (let d = parseIso(startIso); d <= end; d = addDays(d, 1)) count++;
    return Math.max(0, count);
  }

  function periodSpec(id, todayIso) {
    const today = parseIso(todayIso);
    if (id === 'custom') {
      if (!state.customRange) {
        return { start: null, end: null, prevStart: null, prevEnd: null, trendLabel: null };
      }
      const { start, end } = state.customRange;
      const count = Math.max(1, countDaysInclusive(start, end));
      const startDate = parseIso(start);
      const prevEnd = isoOf(addDays(startDate, -1));
      const prevStart = isoOf(addDays(startDate, -count));
      return {
        start,
        end,
        prevStart,
        prevEnd,
        trendLabel: count === 1 ? 'vs previous day' : `vs prior ${count} days`,
      };
    }
    if (id === 'today') {
      const yesterday = isoOf(addDays(today, -1));
      return { start: todayIso, end: todayIso, prevStart: yesterday, prevEnd: yesterday, trendLabel: 'vs yesterday' };
    }
    if (id === 'week') {
      return {
        start: isoOf(addDays(today, -6)),
        end: todayIso,
        prevStart: isoOf(addDays(today, -13)),
        prevEnd: isoOf(addDays(today, -7)),
        trendLabel: 'vs last week',
      };
    }
    if (id === 'month') {
      return {
        start: isoOf(addDays(today, -29)),
        end: todayIso,
        prevStart: isoOf(addDays(today, -59)),
        prevEnd: isoOf(addDays(today, -30)),
        trendLabel: 'vs prior 30d',
      };
    }
    return { start: null, end: todayIso, prevStart: null, prevEnd: null, trendLabel: null };
  }

  function daysInRange(days, start, end) {
    return days.filter((d) => (!end || d.date <= end) && (!start || d.date >= start));
  }

  function filterByProvider(days, provider) {
    if (provider === 'all') return days;
    return days.map((day) => {
      const slice = (day.providers || []).find((item) => item.name === provider);
      if (!slice) {
        return { date: day.date, total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, providers: [], models: [] };
      }
      return {
        date: day.date,
        total: num(slice.total),
        input: num(slice.input),
        output: num(slice.output),
        cacheRead: num(slice.cacheRead),
        cacheWrite: num(slice.cacheWrite),
        cost: num(slice.cost),
        providers: [{
          name: slice.name,
          total: num(slice.total),
          input: num(slice.input),
          output: num(slice.output),
          cacheRead: num(slice.cacheRead),
          cacheWrite: num(slice.cacheWrite),
          cost: num(slice.cost),
          models: slice.models || [],
        }],
        models: slice.models || [],
      };
    });
  }

  function refreshView() {
    state.viewDays = state.data ? filterByProvider(state.data.days, state.selectedProvider) : [];
  }

  function initProviders() {
    const totals = new Map();
    for (const day of state.data.days) {
      for (const item of day.providers || []) totals.set(item.name, (totals.get(item.name) || 0) + num(item.total));
    }
    // Stable provider index per snapshot: all-time total descending, then name.
    // Hourly-only providers (no daily slice) get a stable slot after them.
    for (const dayEntry of Object.values(state.data.hourly || {})) {
      for (const name of Object.keys(dayEntry || {})) {
        if (!totals.has(name)) totals.set(name, 0);
      }
    }
    const ordered = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    state.providerIndex = new Map(ordered.map(([name], i) => [name, i]));
    state.providers = ordered.map(([name, value]) => (value > 0 ? name : null)).filter(Boolean);
    if (state.selectedProvider !== 'all' && !state.providers.includes(state.selectedProvider)) {
      state.selectedProvider = 'all';
    }
    refreshView();
  }

  function providerColorIndex(name) {
    const index = state.providerIndex.get(name);
    return index === undefined ? 0 : index;
  }

  function providerColor(name) {
    return AGENT_PALETTE[providerColorIndex(name) % AGENT_PALETTE.length];
  }

  function providerColorClass(name) {
    return `bar-seg-p${providerColorIndex(name) % AGENT_PALETTE.length}`;
  }

  // Stable model index per snapshot (all-time category totals, keyed by
  // lowercased display name so daily and hourly spellings agree). Daily
  // slices are authoritative; hourly models are only added for days outside
  // the daily list so totals are not double counted.
  function initModels() {
    const totals = new Map();
    const spellings = new Map();
    const add = (name, value) => {
      const key = String(name || '').toLowerCase();
      if (!key) return;
      totals.set(key, (totals.get(key) || 0) + num(value));
      const counts = spellings.get(key) || new Map();
      const label = String(name);
      counts.set(label, (counts.get(label) || 0) + num(value));
      spellings.set(key, counts);
    };
    const dailyDays = new Set();
    for (const day of state.data.days) {
      dailyDays.add(day.date);
      for (const provider of day.providers || []) {
        for (const m of provider.models || []) add(m.name, num(m.input) + num(m.output) + num(m.cacheRead) + num(m.cacheWrite));
      }
    }
    for (const [date, dayEntry] of Object.entries(state.data.hourly || {})) {
      if (dailyDays.has(date)) continue;
      for (const entry of Object.values(dayEntry || {})) {
        for (const m of Object.values(entry.models || {})) {
          add(m.name, (m.input || []).reduce((s, v) => s + num(v), 0) + (m.output || []).reduce((s, v) => s + num(v), 0)
            + (m.cacheRead || []).reduce((s, v) => s + num(v), 0) + (m.cacheWrite || []).reduce((s, v) => s + num(v), 0));
        }
      }
    }
    const ordered = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    state.modelIndex = new Map(ordered.map(([name], i) => [name, i]));
    state.modelNames = new Map();
    for (const [key, counts] of spellings.entries()) {
      const [label] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      state.modelNames.set(key, label);
    }
  }

  function modelDisplayName(name) {
    const raw = String(name || '');
    return state.modelNames.get(raw.toLowerCase()) || raw;
  }

  function modelColorIndex(name) {
    const index = state.modelIndex.get(String(name || '').toLowerCase());
    return index === undefined ? 0 : index;
  }

  function modelColor(name) {
    return AGENT_PALETTE[modelColorIndex(name) % AGENT_PALETTE.length];
  }

  function modelColorClass(name) {
    return `bar-seg-p${modelColorIndex(name) % AGENT_PALETTE.length}`;
  }

  function windowDays(id) {
    if (!state.data) return [];
    const spec = periodSpec(id, state.data.today);
    return daysInRange(state.viewDays, spec.start, spec.end);
  }

  function rangeLabel(id) {
    if (!state.data) return '';
    const spec = periodSpec(id, state.data.today);
    if (id === 'custom' && spec.start) return fmtCustomRange(spec.start, spec.end);
    if (spec.start) return fmtRange(spec.start, spec.end);
    const days = windowDays(id);
    if (!days.length) return fmtDay(state.data.today);
    return fmtRange(days[0].date, days[days.length - 1].date);
  }

  function selectionTitle(id) {
    if (id !== 'custom') return WINDOW_TITLE[id] || '';
    if (!state.customRange) return 'custom';
    const count = countDaysInclusive(state.customRange.start, state.customRange.end);
    return count === 1 ? 'selected day' : `${count} days`;
  }

  function periodRange(period) {
    if (!state.data) return { start: null, end: null };
    const today = parseIso(state.data.today);
    const todayIso = isoOf(today);
    if (period === '7') return { start: isoOf(addDays(today, -6)), end: todayIso };
    if (period === '30') return { start: isoOf(addDays(today, -29)), end: todayIso };
    const days = state.viewDays;
    const firstActive = days.find((d) => num(d.total) > 0);
    const firstAny = days.find((d) => d && d.date);
    let start = firstActive ? firstActive.date : firstAny ? firstAny.date : todayIso;
    if (start > todayIso) start = todayIso;
    return { start, end: todayIso };
  }

  function aggregate(days) {
    const agg = {
      total: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      models: new Map(),
      providers: new Map(),
    };
    for (const day of days) {
      agg.total += num(day.total);
      agg.input += num(day.input);
      agg.output += num(day.output);
      agg.cacheRead += num(day.cacheRead);
      agg.cacheWrite += num(day.cacheWrite);
      agg.cost += num(day.cost);
      for (const item of day.providers || []) {
        const name = item.name || 'unknown';
        const cur = agg.providers.get(name) || { name, total: 0, cost: 0 };
        cur.total += num(item.total);
        cur.cost += num(item.cost);
        agg.providers.set(name, cur);
      }
      for (const m of day.models || []) {
        const name = m.name || 'unknown';
        const cur = agg.models.get(name) || {
          name,
          total: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          cost: 0,
          missing: false,
        };
        cur.input += num(m.input);
        cur.output += num(m.output);
        cur.cacheRead += num(m.cacheRead);
        cur.cacheWrite += num(m.cacheWrite);
        cur.total += num(m.input) + num(m.output) + num(m.cacheRead) + num(m.cacheWrite);
        cur.cost += num(m.cost);
        if (m.missingPricing) cur.missing = true;
        agg.models.set(name, cur);
      }
    }
    return agg;
  }

  function changeFrom(cur, prev) {
    if (prev > 0) {
      const pct = ((cur - prev) / prev) * 100;
      if (Math.abs(pct) < 0.05) return { dir: 'flat', pct: 0, text: '0%' };
      const digits = Math.abs(pct) >= 10 ? 0 : 1;
      return {
        dir: pct > 0 ? 'up' : 'down',
        pct,
        text: `${pct > 0 ? '+' : '−'}${fmtPct(Math.abs(pct), digits)}%`,
      };
    }
    if (cur > 0) return { dir: 'up', pct: null, text: 'new' };
    return { dir: 'flat', pct: 0, text: '—' };
  }

  function trendMarkup(change, label, prevTotal) {
    const arrow = change.dir === 'up' ? '▲' : change.dir === 'down' ? '▼' : '·';
    return `<span class="metric-trend ${change.dir}" title="Previous period: ${fmtTokens(prevTotal)} tokens"><b>${arrow} ${change.text}</b> <em>${label}</em></span>`;
  }

  function trendHtml(id, agg) {
    if (!state.data) return '';
    if (id === 'all') {
      const active = state.viewDays.filter((d) => num(d.total) > 0).length;
      if (!active || agg.total <= 0) return '';
      return `<span class="metric-trend flat"><em>avg</em> ${fmtTokens(agg.total / active)}/day</span>`;
    }
    const spec = periodSpec(id, state.data.today);
    const prev = aggregate(daysInRange(state.viewDays, spec.prevStart, spec.prevEnd));
    if (agg.total <= 0 && prev.total <= 0) return '';
    return trendMarkup(changeFrom(agg.total, prev.total), spec.trendLabel, prev.total);
  }

  function currentTheme() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }

  function renderThemeToggle() {
    const next = currentTheme() === 'light' ? 'dark' : 'light';
    els.themeToggle.setAttribute('aria-label', `Switch to ${next} theme`);
    els.themeToggle.title = `Switch to ${next} theme`;
  }

  function setTheme(theme, persist) {
    document.documentElement.dataset.theme = theme;
    if (persist) {
      try {
        window.localStorage.setItem(THEME_KEY, theme);
      } catch (_) {
        /* storage can be blocked; the theme still changes for this page */
      }
    }
    renderThemeToggle();
  }

  function setBusy(busy) {
    els.refresh.disabled = busy;
    els.refresh.textContent = busy ? 'refreshing…' : 'refresh';
  }

  function showBanner(text, withRetry) {
    els.banner.hidden = false;
    els.banner.innerHTML = `<span>${esc(text)}</span>${withRetry ? '<button class="retry" type="button">retry</button>' : ''}`;
  }

  function hideBanner() {
    els.banner.hidden = true;
    els.banner.innerHTML = '';
  }

  function renderStatus() {
    const data = state.data;
    if (!data) {
      els.status.dataset.state = 'idle';
      els.statusText.textContent = state.loading ? 'querying ccusage…' : 'no data';
      return;
    }
    const time = new Date(data.fetchedAt).toLocaleTimeString('en-GB', { hour12: false });
    if (data.stale) {
      els.status.dataset.state = 'error';
      els.statusText.textContent = `data from ${time} · ccusage failed`;
    } else if (data.cached) {
      els.status.dataset.state = 'cached';
      els.statusText.textContent = `updated ${time} · cached, ${data.ageSeconds} s ago`;
    } else {
      els.status.dataset.state = 'fresh';
      els.statusText.textContent = `updated ${time} · fresh snapshot`;
    }
  }

  function renderDateButton() {
    if (!els.dateButton) return;
    const custom = state.selectedWindow === 'custom' && state.customRange;
    els.dateButton.classList.toggle('is-active', Boolean(custom));
    els.dateButton.setAttribute('aria-expanded', datePicker.open ? 'true' : 'false');
    if (custom) {
      els.dateValue.textContent = fmtCustomRange(custom.start, custom.end);
    } else {
      els.dateValue.textContent = 'Pick date';
    }
    els.dateButton.title = datePicker.open ? 'Close date picker' : 'Pick a date or range';
  }

  function applyCustomSelection(start, end) {
    const [a, b] = start <= end ? [start, end] : [end, start];
    state.customRange = { start: a, end: b };
    state.selectedWindow = 'custom';
    renderDateButton();
    if (!state.data) return;
    renderMetrics();
    renderChart();
    renderModels();
  }

  function closeDatePicker(focusButton) {
    if (!datePicker.open) return;
    datePicker.open = false;
    datePicker.pendingStart = null;
    els.datePopover.hidden = true;
    renderDateButton();
    if (focusButton) els.dateButton.focus();
  }

  function renderDatePicker(focusSelector) {
    if (!datePicker.open) return;
    const today = state.data ? parseIso(state.data.today) : new Date();
    const todayIso = isoOf(today);
    const year = datePicker.viewYear;
    const month = datePicker.viewMonth;
    const first = new Date(year, month, 1);
    const offset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const totalCells = Math.ceil((offset + daysInMonth) / 7) * 7;
    const currentCustom = state.selectedWindow === 'custom' && state.customRange ? state.customRange : null;
    const activeRange = datePicker.pendingStart
      ? { start: datePicker.pendingStart, end: datePicker.pendingStart }
      : currentCustom;
    const cells = [];
    for (let i = 0; i < totalCells; i++) {
      const dayNum = i - offset + 1;
      if (dayNum < 1 || dayNum > daysInMonth) {
        cells.push('<span class="dp-day is-blank" aria-hidden="true"></span>');
        continue;
      }
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const future = iso > todayIso;
      const classes = ['dp-day'];
      if (iso === todayIso) classes.push('is-today');
      if (activeRange) {
        if (iso === activeRange.start) classes.push('is-start');
        if (iso === activeRange.end) classes.push('is-end');
        if (iso > activeRange.start && iso < activeRange.end) classes.push('is-in-range');
      }
      const label = `${MONTHS_LONG[month]} ${dayNum}, ${year}`;
      const pressed = Boolean(activeRange && iso >= activeRange.start && iso <= activeRange.end);
      cells.push(`<button class="${classes.join(' ')}" type="button" data-dp-day="${iso}"${future ? ' disabled' : ''} aria-label="${label}" aria-pressed="${pressed}">${dayNum}</button>`);
    }
    const atTodayMonth = year === today.getFullYear() && month === today.getMonth();
    const nextDisabled = atTodayMonth || year > today.getFullYear() || (year === today.getFullYear() && month > today.getMonth());
    const hint = datePicker.mode === 'range'
      ? (datePicker.pendingStart ? `Start: ${fmtDay(datePicker.pendingStart)} · pick an end day` : 'Pick a start day, then an end day')
      : 'Pick a day';
    els.datePopover.innerHTML = `<div class="dp-head">
        <button class="dp-nav" type="button" data-dp-nav="-1" aria-label="Previous month">‹</button>
        <span class="dp-month">${MONTHS_LONG[month]} ${year}</span>
        <button class="dp-nav" type="button" data-dp-nav="1" aria-label="Next month"${nextDisabled ? ' disabled' : ''}>›</button>
      </div>
      <div class="dp-modes" role="group" aria-label="Selection mode">
        <button class="dp-mode${datePicker.mode === 'day' ? ' is-active' : ''}" type="button" data-dp-mode="day" aria-pressed="${datePicker.mode === 'day'}">Day</button>
        <button class="dp-mode${datePicker.mode === 'range' ? ' is-active' : ''}" type="button" data-dp-mode="range" aria-pressed="${datePicker.mode === 'range'}">Range</button>
      </div>
      <div class="dp-weekdays" aria-hidden="true">${DAY_SHORT.map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="dp-grid" role="group" aria-label="Calendar days">${cells.join('')}</div>
      <div class="dp-foot">${esc(hint)}</div>`;
    if (focusSelector) {
      const target = els.datePopover.querySelector(focusSelector);
      if (target && !target.disabled) target.focus();
    }
  }

  function openDatePicker() {
    const today = state.data ? parseIso(state.data.today) : new Date();
    const custom = state.selectedWindow === 'custom' && state.customRange;
    datePicker.mode = custom && custom.start !== custom.end ? 'range' : 'day';
    datePicker.pendingStart = null;
    const base = custom ? parseIso(custom.start) : today;
    datePicker.viewYear = base.getFullYear();
    datePicker.viewMonth = base.getMonth();
    datePicker.open = true;
    els.datePopover.hidden = false;
    renderDateButton();
    renderDatePicker('[data-dp-day][aria-pressed="true"]');
  }

  function providerLabel(name) {
    return name === 'all' ? 'All providers' : name;
  }

  function setProviderMenu(open) {
    els.providerMenu.hidden = !open;
    els.providerButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.providerMenu.closest('.select-wrap').classList.toggle('is-open', open);
  }

  function renderProviders() {
    const items = [{ name: 'all', label: 'All providers' }, ...state.providers.map((name) => ({ name, label: name }))];
    els.providerValue.textContent = providerLabel(state.selectedProvider);
    els.providerMenu.innerHTML = items
      .map((item) => {
        const selected = item.name === state.selectedProvider;
        return `<button class="provider-option" type="button" role="option" data-provider="${esc(item.name)}" aria-selected="${selected}">${esc(item.label)}</button>`;
      })
      .join('');
  }

  function chooseProvider(provider) {
    setProviderMenu(false);
    if (!provider || provider === state.selectedProvider) {
      els.providerButton.focus();
      return;
    }
    state.selectedProvider = provider;
    refreshView();
    renderAll();
    renderProviders();
    els.providerButton.focus();
  }

  function bdItem(cls, label, value) {
    return `<span class="bd"><i class="dot dot-${cls}"></i>${label} ${fmtTokens(value)}</span>`;
  }

  function sparklineSvg(winId) {
    if (!state.data) return '';
    const today = parseIso(state.data.today);
    const todayIso = isoOf(today);
    let start;
    if (winId === 'today' || winId === 'week') start = addDays(today, -6);
    else if (winId === 'month') start = addDays(today, -29);
    else {
      const first = state.viewDays.find((d) => num(d.total) > 0);
      start = first ? parseIso(first.date) : today;
    }
    if (start > today) start = today;
    const map = new Map(state.viewDays.map((d) => [d.date, d]));
    const values = [];
    for (let d = start; d <= today; d = addDays(d, 1)) {
      const iso = isoOf(d);
      const row = map.get(iso);
      values.push({
        value: row ? freshTotal(row) : 0,
        dim: winId === 'today' && iso !== todayIso,
      });
    }
    const max = Math.max(0, ...values.map((item) => item.value));
    if (max <= 0) return '';
    const W = 88;
    const H = 24;
    const step = W / values.length;
    const gap = Math.min(1, step * 0.25);
    const bw = Math.max(0.5, step - gap);
    const rects = values
      .map((item, i) => {
        if (item.value <= 0) return '';
        const h = Math.max(1.2, (item.value / max) * H);
        const x = i * step + gap / 2;
        const y = H - h;
        return `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${bw.toFixed(2)}" height="${h.toFixed(2)}"${item.dim ? ' opacity="0.35"' : ''}/>`;
      })
      .join('');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${rects}</svg>`;
  }

  function metricCard(win) {
    const agg = aggregate(windowDays(win.id));
    const active = state.selectedWindow === win.id;
    const visible = agg.input + agg.output;
    const pct = (v) => (visible > 0 ? Math.max(0, Math.min(100, (v / visible) * 100)) : 0);
    const segments = [
      ['input', agg.input],
      ['output', agg.output],
    ]
      .filter(([, value]) => value > 0)
      .map(([cls, value]) => `<i class="seg seg-${cls}" style="width:${pct(value).toFixed(3)}%"></i>`)
      .join('');

    let breakdown;
    if (agg.total > 0) {
      breakdown = [
        bdItem('input', 'input', agg.input),
        bdItem('output', 'output', agg.output),
      ].join('');
    } else {
      breakdown = '<span class="bd-empty">no tokens in this period</span>';
    }

    const costHtml = agg.total > 0 ? `≈ ${fmtCost(agg.cost)}` : '—';
    const spark = sparklineSvg(win.id);

    return `<button class="metric${active ? ' is-active' : ''}" type="button" data-window="${win.id}" aria-pressed="${active}">
      <span class="metric-top"><span class="metric-label">${win.label}</span><span class="metric-range">${esc(rangeLabel(win.id))}</span></span>
      <span class="metric-headline">
        <span class="metric-value${agg.total > 0 ? '' : ' is-empty'}">${agg.total > 0 ? fmtTokens(agg.total) : 'no data'}</span>
        ${spark ? `<span class="metric-spark" aria-hidden="true">${spark}</span>` : ''}
      </span>
      <span class="metric-costrow"><span class="metric-cost">${costHtml}</span>${trendHtml(win.id, agg)}</span>
      <span class="metric-meter" aria-hidden="true">${segments}</span>
      <span class="metric-breakdown">${breakdown}</span>
    </button>`;
  }

  function renderMetrics() {
    if (!state.data) return;
    els.metrics.innerHTML = WINDOWS.map(metricCard).join('');
  }

  function hasHourlyProvider(provider) {
    if (!state.data) return false;
    const rhythm = state.data.rhythm || {};
    const hourly = state.data.hourly || {};
    if (provider === 'all') {
      if (Object.keys(rhythm).length > 0) return true;
      return Object.keys(hourly).some((day) => Object.keys(hourly[day] || {}).length > 0);
    }
    if (rhythm[provider]) return true;
    return Object.keys(hourly).some((day) => Boolean(hourly[day] && hourly[day][provider]));
  }

  function hourlyCoverageForRange(startIso, endIso) {
    if (!state.data || !startIso || !endIso) return false;
    if (!hasHourlyProvider(state.selectedProvider)) return false;
    const hourly = state.data.hourly || {};
    const dayMap = new Map(state.viewDays.map((d) => [d.date, d]));
    const end = parseIso(endIso);
    for (let d = parseIso(startIso); d <= end; d = addDays(d, 1)) {
      const iso = isoOf(d);
      const row = dayMap.get(iso);
      if (!row || freshTotal(row) <= 0) continue;
      const dayEntry = hourly[iso];
      const has = state.selectedProvider === 'all'
        ? Boolean(dayEntry && Object.keys(dayEntry).length > 0)
        : Boolean(dayEntry && dayEntry[state.selectedProvider]);
      if (!has) return false;
    }
    return true;
  }

  function chartModeFor(winId) {
    if (!state.data) return 'day';
    const todayIso = state.data.today;
    if (winId === 'today') {
      const spec = periodSpec('today', todayIso);
      return hourlyCoverageForRange(spec.start, spec.end) ? 'hour' : 'day';
    }
    if (winId === 'week') {
      const spec = periodSpec('week', todayIso);
      return hourlyCoverageForRange(spec.start, spec.end) ? 'bucket' : 'day';
    }
    if (winId === 'custom' && state.customRange) {
      const spec = periodSpec('custom', todayIso);
      const count = countDaysInclusive(spec.start, spec.end);
      if (count === 1) return hourlyCoverageForRange(spec.start, spec.end) ? 'hour' : 'day';
      if (count <= 7) return hourlyCoverageForRange(spec.start, spec.end) ? 'bucket' : 'day';
    }
    return 'day';
  }

  function hourlyPoint(iso, startHour, hours, kind) {
    const day = (state.data && state.data.hourly && state.data.hourly[iso]) || {};
    const names = state.selectedProvider === 'all' ? Object.keys(day) : [state.selectedProvider];
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let requests = 0;
    const providers = new Map();
    for (const name of names) {
      const entry = day[name];
      if (!entry) continue;
      let pInput = 0;
      let pOutput = 0;
      let pCacheRead = 0;
      let pCacheWrite = 0;
      for (let h = startHour; h < startHour + hours; h++) {
        pInput += num(entry.input && entry.input[h]);
        pOutput += num(entry.output && entry.output[h]);
        pCacheRead += num(entry.cacheRead && entry.cacheRead[h]);
        pCacheWrite += num(entry.cacheWrite && entry.cacheWrite[h]);
        requests += num(entry.requests && entry.requests[h]);
      }
      input += pInput;
      output += pOutput;
      cacheRead += pCacheRead;
      cacheWrite += pCacheWrite;
      const total = pInput + pOutput + pCacheRead + pCacheWrite;
      if (total > 0) providers.set(name, total);
    }
    const total = input + output + cacheRead + cacheWrite;
    // single-provider mode stacks by model, so hourly points need the same
    // per-model totals the daily points get from provider slices
    let models = [];
    if (state.selectedProvider !== 'all') {
      const entry = day[state.selectedProvider];
      if (entry && entry.models) {
        for (const m of Object.values(entry.models)) {
          let mt = 0;
          for (let h = startHour; h < startHour + hours; h++) {
            mt += num(m.input && m.input[h]) + num(m.output && m.output[h])
              + num(m.cacheRead && m.cacheRead[h]) + num(m.cacheWrite && m.cacheWrite[h]);
          }
          if (mt > 0) models.push({ name: modelDisplayName(m.name), total: mt });
        }
      }
    }
    return {
      kind,
      date: iso,
      hourStart: startHour,
      hourEnd: startHour + hours,
      input,
      output,
      cacheRead,
      cacheWrite,
      total,
      fresh: input + output,
      cost: null,
      requests,
      providers: [...providers.entries()].map(([name, value]) => ({ name, total: value })),
      models,
    };
  }

  function dailyChartPoints(start, end) {
    const map = new Map(state.viewDays.map((d) => [d.date, d]));
    const points = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const iso = isoOf(d);
      const row = map.get(iso);
      const input = row ? num(row.input) : 0;
      const output = row ? num(row.output) : 0;
      const cacheRead = row ? num(row.cacheRead) : 0;
      const cacheWrite = row ? num(row.cacheWrite) : 0;
      const providerEntries = row
        ? (row.providers || []).map((item) => ({
          name: item.name,
          // stack height is the category sum, not slice.total (which also
          // carries reasoning tokens)
          total: item.input !== undefined
            ? num(item.input) + num(item.output) + num(item.cacheRead) + num(item.cacheWrite)
            : num(item.total),
          cost: num(item.cost),
          models: (item.models || []).map((m) => ({
            name: modelDisplayName(m.name),
            total: num(m.input) + num(m.output) + num(m.cacheRead) + num(m.cacheWrite),
          })),
        }))
        : [];
      points.push({
        kind: 'day',
        date: iso,
        input,
        output,
        cacheRead,
        cacheWrite,
        total: input + output + cacheRead + cacheWrite,
        fresh: input + output,
        cost: row ? num(row.cost) : 0,
        requests: null,
        providers: providerEntries,
        // single-provider mode stacks by model
        models: state.selectedProvider !== 'all' ? (providerEntries[0]?.models || []) : [],
      });
    }
    return points;
  }

  function chartPointsFor() {
    const data = state.data;
    if (!data) return [];
    const today = parseIso(data.today);
    const todayIso = isoOf(today);
    const win = state.selectedWindow;
    const spec = periodSpec(win, data.today);
    const mode = chartModeFor(win);
    if (mode === 'hour') {
      const iso = spec.start || todayIso;
      const points = [];
      for (let h = 0; h < 24; h++) points.push(hourlyPoint(iso, h, 1, 'hour'));
      return points;
    }
    if (mode === 'bucket') {
      const start = spec.start ? parseIso(spec.start) : addDays(today, -6);
      const end = spec.end ? parseIso(spec.end) : today;
      const points = [];
      for (let d = start; d <= end; d = addDays(d, 1)) {
        const iso = isoOf(d);
        for (let slot = 0; slot < 6; slot++) points.push(hourlyPoint(iso, slot * 4, 4, 'bucket'));
      }
      return points;
    }
    if (win === 'today') return dailyChartPoints(today, today);
    if (win === 'week') return dailyChartPoints(addDays(today, -6), today);
    if (win === 'month') return dailyChartPoints(addDays(today, -29), today);
    if (win === 'custom') {
      if (!spec.start || !spec.end) return dailyChartPoints(today, today);
      return dailyChartPoints(parseIso(spec.start), parseIso(spec.end));
    }
    const firstActive = state.viewDays.find((d) => num(d.total) > 0);
    let start = firstActive ? parseIso(firstActive.date) : today;
    if (start > today) start = today;
    return dailyChartPoints(start, today);
  }

  function niceCeil(value) {
    if (!(value > 0)) return 1;
    const exp = Math.floor(Math.log10(value));
    const base = Math.pow(10, exp);
    const f = value / base;
    const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return step * base;
  }

  function rollingAverages(points) {
    const totals = new Map(points.map((p) => [p.date, p.total]));
    const firstActive = state.viewDays.find((d) => num(d.total) > 0);
    const firstIso = firstActive ? firstActive.date : points[0]?.date;
    return points.map((p) => {
      const d = parseIso(p.date);
      let sum = 0;
      let count = 0;
      for (let i = 0; i < 7; i++) {
        const iso = isoOf(addDays(d, -i));
        if (firstIso && iso < firstIso) continue;
        count++;
        sum += totals.get(iso) || 0;
      }
      return count ? sum / count : 0;
    });
  }

  function pointTitle(p) {
    const d = parseIso(p.date);
    if (p.kind === 'hour' || p.kind === 'bucket') {
      const hh = (value) => String(value).padStart(2, '0');
      return `${MONTHS_LONG[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}, ${hh(p.hourStart)}:00–${hh(p.hourEnd)}:00`;
    }
    return `${MONTHS_LONG[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }

  function pointPeakLabel(p) {
    if (p.kind === 'hour' || p.kind === 'bucket') {
      const hh = (value) => String(value).padStart(2, '0');
      return `${fmtShortIso(p.date)} ${hh(p.hourStart)}:00–${hh(p.hourEnd)}:00`;
    }
    return fmtDay(p.date);
  }

  function tooltipHtml(p) {
    const title = pointTitle(p);
    // Category rows carry no colour: the bars are stacked by provider, not
    // by input/output/cache. Provider rows use the stable provider colour.
    const rows = [];
    const add = (label, value) => {
      if (value > 0) {
        rows.push(`<div class="tt-row"><span class="tt-label">${label}</span><span class="tt-val">${fmtFull(value)}</span></div>`);
      }
    };
    add('input', p.input);
    add('output', p.output);
    const cacheRows = [
      ['cache read', p.cacheRead],
      ['cache write', p.cacheWrite],
    ].map(([label, value]) => `<div class="tt-row tt-muted"><span class="tt-label">${label}</span><span class="tt-val">${fmtFull(value)}</span></div>`);
    const stackedBy = state.selectedProvider !== 'all' && (p.models || []).some((m) => num(m.total) > 0) ? 'model' : 'provider';
    const cache = `${cacheRows.join('')}<div class="tt-note">bar height includes cache · stacked by ${stackedBy}</div>`;
    // When the bar stacks by model, the provider row carries no colour:
    // only models are coloured there. Provider-coloured fallback bars
    // (no model data for this point) keep the provider dot.
    const providers = (p.providers || [])
      .filter((a) => num(a.total) > 0)
      .map((a) => `<div class="tt-row"><span class="tt-label">${stackedBy === 'provider' ? `<i class="dot" style="background:${providerColor(a.name)}"></i>` : ''}${esc(a.name)}</span><span class="tt-val">${fmtTokens(a.total)}</span></div>`)
      .join('');
    // Single provider: which models made up this bar, in model colours.
    let modelsBlock = '';
    if (state.selectedProvider !== 'all') {
      const models = (p.models || [])
        .filter((m) => num(m.total) > 0)
        .sort((a, b) => num(b.total) - num(a.total) || a.name.localeCompare(b.name));
      if (models.length) {
        const shown = models.slice(0, 8);
        const more = models.length - shown.length;
        modelsBlock = `<div class="tt-models">${shown
          .map((m) => `<div class="tt-row tt-muted"><span class="tt-label"><i class="dot" style="background:${modelColor(m.name)}"></i>${esc(m.name)}</span><span class="tt-val">${fmtTokens(m.total)}</span></div>`)
          .join('')}${more ? `<div class="tt-row tt-muted"><span class="tt-label">… and ${more} more</span></div>` : ''}</div>`;
      }
    }
    const requestsRow = p.requests !== null && p.requests !== undefined
      ? `<div class="tt-row tt-muted"><span class="tt-label">requests</span><span class="tt-val">${fmtFull(p.requests)}</span></div>`
      : '';
    const totalLine = p.cost === null
      ? `<strong>${fmtFull(p.total)}</strong> tokens`
      : `<strong>${fmtFull(p.total)}</strong> tokens · ≈ ${fmtCost(p.cost)}`;
    return `<div class="tt-date">${title}</div>
      <div class="tt-total">${totalLine}</div>
      ${rows.join('')}${requestsRow}${cache}${providers ? `<div class="tt-agents">${providers}</div>` : ''}${modelsBlock}`;
  }

  function positionTooltip(ev) {
    const tip = els.tooltip;
    const wrap = els.chartWrap.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let x = ev.clientX - wrap.left + 14;
    let y = ev.clientY - wrap.top - th - 12;
    if (x + tw > wrap.width - 4) x = ev.clientX - wrap.left - tw - 14;
    x = Math.max(4, Math.min(x, wrap.width - tw - 4));
    if (y < 4) y = ev.clientY - wrap.top + 14;
    y = Math.max(4, Math.min(y, wrap.height - th - 4));
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function renderChart() {
    if (!state.data) return;
    const win = state.selectedWindow;
    const mode = chartModeFor(win);
    const customCount = win === 'custom' && state.customRange
      ? countDaysInclusive(state.customRange.start, state.customRange.end)
      : null;
    chartPoints = chartPointsFor();
    const points = chartPoints;
    const showAverage = mode === 'day' && (win === 'month' || win === 'all' || (win === 'custom' && customCount > 7));
    els.avgLegend.hidden = !showAverage;
    els.chartTitle.textContent = mode === 'hour' ? 'Tokens by hour' : mode === 'bucket' ? 'Tokens by 4 hours' : 'Tokens by day';
    const rangeText = `${selectionTitle(win)} · ${rangeLabel(win)}`;
    const granularity = mode === 'hour' ? 'hourly' : mode === 'bucket' ? '4-hour buckets' : 'daily';
    const hourlyNote = (mode === 'hour' || mode === 'bucket') && state.selectedProvider === 'all'
      ? ' · hourly timestamps'
      : '';
    const wantsHourly = win === 'today' || win === 'week' || (win === 'custom' && customCount !== null && customCount <= 7);
    const fallbackNote = mode === 'day' && wantsHourly ? ' · no hourly timestamps' : '';
    if (!points.length || points.every((p) => p.total <= 0)) {
      els.chartSub.textContent = `${rangeText} · ${granularity}${hourlyNote}${fallbackNote} · total tokens`;
      els.chart.innerHTML = '<div class="chart-placeholder">no tokens</div>';
      els.chartFoot.textContent = '';
      if (els.chartLegend) els.chartLegend.innerHTML = '';
      return;
    }

    els.chartSub.textContent = `${rangeText} · ${granularity}${hourlyNote}${fallbackNote} · total tokens`;

    const W = Math.max(300, Math.round(els.chart.clientWidth || 760));
    const H = Math.max(220, Math.round(els.chart.clientHeight || 320));
    const compact = W < 460;
    const M = { l: compact ? 52 : 56, r: compact ? 6 : 10, t: 14, b: 30 };
    const plotW = W - M.l - M.r;
    const plotH = H - M.t - M.b;
    const maxVal = niceCeil(Math.max(...points.map((p) => p.total), 0));
    const n = points.length;
    const stepX = plotW / n;
    const gap = Math.max(1, Math.min(6, stepX * 0.18));
    let bw = Math.max(1, stepX - gap);
    if (mode !== 'day' || n <= 7) bw = Math.min(bw, 64);

    const grid = [];
    for (let i = 0; i <= 4; i++) {
      const y = M.t + plotH - (plotH * i) / 4;
      const label = fmtTokens((maxVal * i) / 4);
      grid.push(`<line class="grid-line" x1="${M.l}" x2="${M.l + plotW}" y1="${y.toFixed(2)}" y2="${y.toFixed(2)}"/>`);
      grid.push(`<text x="${M.l - 7}" y="${(y + 3.5).toFixed(2)}" text-anchor="end">${label}</text>`);
    }

    // Stack bars by provider (largest first at the bottom), one colour per
    // provider, stable across the chart. With one provider selected, stack
    // by model instead (same largest-first order, stable model colours).
    const modelMode = state.selectedProvider !== 'all'
      && points.some((p) => (p.models || []).some((m) => num(m.total) > 0));
    const stackTotals = new Map();
    for (const p of points) {
      for (const item of (modelMode ? p.models : p.providers) || []) {
        if (num(item.total) > 0) stackTotals.set(item.name, (stackTotals.get(item.name) || 0) + num(item.total));
      }
    }
    const stackOrder = [...stackTotals.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);
    const colorOf = modelMode ? modelColor : providerColor;
    const colorClassOf = modelMode ? modelColorClass : providerColorClass;
    if (els.chartLegend) {
      els.chartLegend.innerHTML = stackOrder
        .map((name) => `<span class="legend-item"><i class="dot" style="background:${colorOf(name)}"></i>${esc(name)}</span>`)
        .join('');
    }

    const bars = [];
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const x = M.l + i * stepX + (stepX - bw) / 2;
      const barH = (p.total / maxVal) * plotH;
      let acc = 0;
      const segs = [];
      const byName = new Map(((modelMode ? p.models : p.providers) || []).map((item) => [item.name, num(item.total)]));
      const present = stackOrder.filter((name) => (byName.get(name) || 0) > 0);
      const presentSum = present.reduce((sum, name) => sum + byName.get(name), 0);
      if (presentSum > 0) {
        for (const name of present) {
          const h = (byName.get(name) / presentSum) * barH;
          const y = M.t + plotH - acc - h;
          const hh = Math.max(h, 0.8);
          segs.push(`<rect class="bar-seg ${colorClassOf(name)}" x="${x.toFixed(2)}" y="${(y - (hh - h)).toFixed(2)}" width="${bw.toFixed(2)}" height="${hh.toFixed(2)}"/>`);
          acc += h;
        }
      } else if (p.total > 0) {
        const hh = Math.max(barH, 0.8);
        const fallback = state.selectedProvider === 'all' ? 'bar-seg-p0' : providerColorClass(state.selectedProvider);
        segs.push(`<rect class="bar-seg ${fallback}" x="${x.toFixed(2)}" y="${(M.t + plotH - hh).toFixed(2)}" width="${bw.toFixed(2)}" height="${hh.toFixed(2)}"/>`);
      }
      const hit = `<rect class="bar-hit" x="${(M.l + i * stepX).toFixed(2)}" y="${M.t}" width="${stepX.toFixed(2)}" height="${plotH}"/>`;
      bars.push(`<g class="bar-group" data-index="${i}">${segs.join('')}${hit}</g>`);
    }

    let trendLine = '';
    if (showAverage && n >= 2) {
      const averages = rollingAverages(points);
      const linePoints = averages
        .map((avg, i) => `${(M.l + (i + 0.5) * stepX).toFixed(2)},${(M.t + plotH - (avg / maxVal) * plotH).toFixed(2)}`)
        .join(' ');
      trendLine = `<polyline class="trend-line" points="${linePoints}"/>`;
    }

    const labels = [];
    if (mode === 'hour') {
      const hours = W < 460 ? [0, 6, 12, 18] : [0, 4, 8, 12, 16, 20];
      for (const h of hours) {
        const i = points.findIndex((p) => p.hourStart === h);
        if (i < 0) continue;
        const lx = M.l + (i + 0.5) * stepX;
        labels.push(`<text x="${lx.toFixed(2)}" y="${H - 10}" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`);
      }
    } else if (mode === 'bucket') {
      const dates = [];
      for (const p of points) {
        if (!dates.includes(p.date)) dates.push(p.date);
      }
      const maxLabels = W < 520 ? 4 : 7;
      const picks = new Set();
      if (dates.length <= maxLabels) {
        dates.forEach((_, i) => picks.add(i));
      } else {
        for (let k = 0; k < maxLabels; k++) picks.add(Math.round((k * (dates.length - 1)) / (maxLabels - 1)));
      }
      for (const di of [...picks].sort((a, b) => a - b)) {
        const date = dates[di];
        let first = -1;
        let count = 0;
        for (let i = 0; i < n; i++) {
          if (points[i].date === date) {
            if (first < 0) first = i;
            count++;
          }
        }
        if (first < 0) continue;
        const lx = M.l + (first + count / 2) * stepX;
        labels.push(`<text x="${lx.toFixed(2)}" y="${H - 10}" text-anchor="middle">${fmtShortIso(date)}</text>`);
      }
    } else {
      const labelIdx = new Set();
      if (n <= 7) {
        for (let i = 0; i < n; i++) labelIdx.add(i);
      } else {
        const maxLabels = W < 460 ? 5 : 7;
        for (let k = 0; k < maxLabels; k++) labelIdx.add(Math.round((k * (n - 1)) / (maxLabels - 1)));
      }
      for (const i of [...labelIdx].sort((a, b) => a - b)) {
        const anchor = n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle';
        const lx = anchor === 'start' ? M.l : anchor === 'end' ? M.l + plotW : M.l + (i + 0.5) * stepX;
        labels.push(`<text x="${lx.toFixed(2)}" y="${H - 10}" text-anchor="${anchor}">${fmtShortIso(points[i].date)}</text>`);
      }
    }

    const peak = points.reduce((a, b) => (b.total > a.total ? b : a), points[0]);
    const modeName = mode === 'hour' ? 'Hourly' : mode === 'bucket' ? '4-hour' : 'Daily';
    const aria = `${modeName} token bars by total tokens including cache, range: ${selectionTitle(win)} ${rangeLabel(win)}. Peak ${pointPeakLabel(peak)}: ${fmtFull(peak.total)} tokens.`;

    const svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(aria)}">
      ${grid.join('')}
      ${bars.join('')}
      ${trendLine}
      <line class="axis-line" x1="${M.l}" x2="${M.l + plotW}" y1="${M.t + plotH}" y2="${M.t + plotH}"/>
      ${labels.join('')}
    </svg>`;
    els.chart.innerHTML = svg;

    const groups = els.chart.querySelectorAll('.bar-group');
    const tip = els.tooltip;
    const show = (group, ev) => {
      const idx = Number(group.dataset.index);
      const p = points[idx];
      if (!p) return;
      tip.innerHTML = tooltipHtml(p);
      tip.hidden = false;
      groups.forEach((g) => g.classList.toggle('is-hover', g === group));
      positionTooltip(ev);
    };
    groups.forEach((group) => {
      group.addEventListener('pointerenter', (ev) => show(group, ev));
      group.addEventListener('pointermove', (ev) => {
        if (tip.hidden) show(group, ev);
        else positionTooltip(ev);
      });
      group.addEventListener('pointerleave', () => {
        tip.hidden = true;
        group.classList.remove('is-hover');
      });
    });

    const active = points.filter((p) => p.total > 0);
    const unit = mode === 'hour' ? 'hours' : mode === 'bucket' ? '4-hour slots' : points.length === 1 ? 'day' : 'days';
    els.chartFoot.innerHTML = `<span>peak: ${esc(pointPeakLabel(peak))} · ${fmtTokens(peak.total)}</span><span>${active.length} of ${points.length} ${unit} with tokens</span>`;
  }

  function renderAgents(agg) {
    if (state.selectedProvider !== 'all') {
      els.agents.innerHTML = '';
      return;
    }
    const entries = [...agg.providers.values()]
      .filter((a) => a.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    if (!entries.length) {
      els.agents.innerHTML = '';
      return;
    }
    const total = entries.reduce((sum, a) => sum + a.total, 0) || 1;
    const bars = entries
      .map((a) => `<i style="width:${((a.total / total) * 100).toFixed(3)}%;background:${providerColor(a.name)}" title="${esc(a.name)}"></i>`)
      .join('');
    const legend = entries
      .map((a) => {
        const pct = ((a.total / total) * 100).toFixed(1);
        return `<span><i class="dot" style="background:${providerColor(a.name)}"></i>${esc(a.name)} <span class="pct">${pct}% · ${fmtTokens(a.total)}</span></span>`;
      })
      .join('');
    els.agents.innerHTML = `<div class="agents-head"><span class="agents-title">Providers</span></div>
      <div class="agents-bar" aria-hidden="true">${bars}</div>
      <div class="agents-legend">${legend}</div>`;
  }

  function parseModelName(name) {
    const m = /^\[([^\]]+)\]\s*(.+)$/.exec(name);
    return m ? { agent: m[1], label: m[2] } : { agent: null, label: name };
  }

  function renderModels() {
    if (!state.data) return;
    const id = state.selectedWindow;
    const agg = aggregate(windowDays(id));
    const providerPrefix = state.selectedProvider === 'all' ? '' : `${state.selectedProvider} · `;
    els.modelsSub.textContent = `${providerPrefix}${selectionTitle(id)} · ${rangeLabel(id)}`;
    renderAgents(agg);
    const rows = [...agg.models.values()].filter((m) => m.total > 0).sort((a, b) => b.total - a.total);
    if (!rows.length) {
      els.models.innerHTML = '<p class="model-empty">No models in this period.</p>';
      els.modelsNote.textContent = '';
      return;
    }
    const total = agg.total || rows.reduce((sum, m) => sum + m.total, 0) || 1;
    const body = rows
      .map((m) => {
        const { agent, label } = parseModelName(m.name);
        const share = Math.min(100, (m.total / total) * 100);
        const shareStr = share >= 10 ? share.toFixed(0) : share.toFixed(1);
        const chip = agent ? `<span class="agent-chip">${esc(agent)}</span>` : '';
        const cost = m.missing
          ? '<span class="noprice" title="Local or unpriced model: no API price">no price</span>'
          : `<span class="model-cost">${fmtCost(m.cost)}</span>`;
        return `<tr class="model-row" data-model="${esc(m.name)}" title="Open model stats">
          <td><button class="model-link" type="button" data-model="${esc(m.name)}"><span class="model-name">${chip}<span class="model-label">${esc(label)}</span></span></button></td>
          <td class="num" title="${fmtFull(m.total)} tokens">${fmtTokens(m.total)}</td>
          <td><div class="share-wrap"><span>${shareStr}%</span><span class="share-track" aria-hidden="true"><span class="share-fill" style="width:${share.toFixed(2)}%"></span></span></div></td>
          <td class="num">${cost}</td>
        </tr>`;
      })
      .join('');
    els.models.innerHTML = `<div class="models-scroll"><table class="models-table">
      <thead><tr><th>Model</th><th class="num col-tokens">Tokens</th><th class="num col-share">Share</th><th class="num col-cost">Cost</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
    els.modelsNote.textContent = 'click a model for detailed stats';
  }

  function renderHeatmap() {
    if (!state.data) return;
    const period = state.heatPeriod;
    const range = periodRange(period);
    const startDate = parseIso(range.start);
    const endDate = parseIso(range.end);
    const todayIso = state.data.today;
    const mondayOffset = (startDate.getDay() + 6) % 7;
    const gridStart = addDays(startDate, -mondayOffset);
    const sundayOffset = (7 - ((endDate.getDay() + 6) % 7) - 1) % 7;
    const gridEnd = addDays(endDate, sundayOffset);
    let totalDays = 0;
    for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) totalDays++;
    const weeks = Math.max(1, Math.ceil(totalDays / 7));
    const map = new Map(state.viewDays.map((d) => [d.date, d]));
    const cells = [];
    let maxFresh = 0;
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(gridStart, i);
      const iso = isoOf(d);
      const inRange = iso >= range.start && iso <= range.end;
      const row = inRange ? map.get(iso) : null;
      const fresh = row ? freshTotal(row) : 0;
      const future = iso > todayIso;
      if (inRange && !future && fresh > maxFresh) maxFresh = fresh;
      cells.push({
        iso,
        fresh,
        inRange,
        future,
        cache: row ? num(row.cacheRead) + num(row.cacheWrite) : 0,
        total: row ? num(row.total) : 0,
        cost: row ? num(row.cost) : 0,
      });
    }
    const scope = state.selectedProvider === 'all' ? 'all providers' : state.selectedProvider;
    els.heatSub.textContent = `${scope} · ${PERIOD_TITLE[period]} · ${fmtRange(range.start, range.end)} · input + output`;
    const html = cells
      .map((cell) => {
        if (!cell.inRange) return '<span class="heat-cell is-outside"></span>';
        const lvl = cell.fresh <= 0 || maxFresh <= 0
          ? 0
          : Math.max(1, Math.min(4, Math.ceil(4 * Math.sqrt(cell.fresh / maxFresh))));
        const tip = `${fmtDay(cell.iso)}: ${fmtTokens(cell.fresh)} input + output · cache ${fmtTokens(cell.cache)} · ${fmtTokens(cell.total)} total · ≈ ${fmtCost(cell.cost)}`;
        return `<span class="heat-cell lvl-${lvl}" data-tip="${esc(tip)}"></span>`;
      })
      .join('');
    els.heatmap.style.setProperty('--heat-weeks', String(weeks));
    const aria = `Activity heatmap, ${PERIOD_TITLE[period]}, ${fmtRange(range.start, range.end)}, input and output tokens`;
    els.heatmap.setAttribute('aria-label', aria);
    els.heatmap.innerHTML = html;
  }

  function rhythmDataForSelected(period) {
    const rhythm = state.data.rhythm || {};
    const hourly = state.data.hourly || {};
    const known = new Set(Object.keys(rhythm));
    for (const day of Object.keys(hourly)) {
      for (const name of Object.keys(hourly[day] || {})) known.add(name);
    }
    if (!known.size) return null;
    if (state.selectedProvider !== 'all' && !known.has(state.selectedProvider)) return null;

    const tokens = new Array(168).fill(0);
    const requests = new Array(168).fill(0);
    if (period === 'all') {
      const names = state.selectedProvider === 'all' ? Object.keys(rhythm) : [state.selectedProvider];
      for (const name of names) {
        const entry = rhythm[name];
        if (!entry || !Array.isArray(entry.tokens)) continue;
        const reqs = Array.isArray(entry.requests) ? entry.requests : [];
        for (let i = 0; i < 168; i++) {
          tokens[i] += num(entry.tokens[i]);
          requests[i] += num(reqs[i]);
        }
      }
      return { tokens, requests };
    }

    const range = periodRange(period);
    const end = parseIso(range.end);
    for (let d = parseIso(range.start); d <= end; d = addDays(d, 1)) {
      const iso = isoOf(d);
      const dayEntry = hourly[iso];
      if (!dayEntry) continue;
      const names = state.selectedProvider === 'all' ? Object.keys(dayEntry) : [state.selectedProvider];
      const weekday = (d.getDay() + 6) % 7;
      for (const name of names) {
        const entry = dayEntry[name];
        if (!entry) continue;
        for (let h = 0; h < 24; h++) {
          const idx = weekday * 24 + h;
          tokens[idx] += num(entry.input && entry.input[h]) + num(entry.output && entry.output[h]);
          requests[idx] += num(entry.requests && entry.requests[h]);
        }
      }
    }
    return { tokens, requests };
  }

  function renderRhythm() {
    if (!state.data) return;
    const period = state.rhythmPeriod;
    const range = periodRange(period);
    const scope = state.selectedProvider === 'all' ? 'all providers' : state.selectedProvider;
    const periodText = `${PERIOD_TITLE[period]} · ${fmtRange(range.start, range.end)}`;
    const data = rhythmDataForSelected(period);
    if (!data) {
      els.rhythmSub.textContent = `${scope} · ${periodText} · no hourly timestamps`;
      els.rhythm.innerHTML = '<div class="panel-empty">Rhythm uses hourly timestamps only</div>';
      return;
    }
    els.rhythmSub.textContent = `Hourly timestamps · ${scope} · ${periodText} · input + output`;
    const max = Math.max(0, ...data.tokens);
    const level = (value) => {
      if (value <= 0 || max <= 0) return 0;
      return Math.max(1, Math.min(4, Math.ceil(4 * Math.sqrt(value / max))));
    };
    const sumNote = period === 'all' ? 'all history' : `sum · ${PERIOD_TITLE[period]}`;
    const hourLabels = `<div class="rhythm-hours" aria-hidden="true"><span></span>${Array.from(
      { length: 24 },
      (_, h) => `<span>${h % 6 === 0 ? String(h).padStart(2, '0') : ''}</span>`,
    ).join('')}</div>`;
    const rows = DAY_NAMES.map((day, di) => {
      const cells = Array.from({ length: 24 }, (_, h) => {
        const idx = di * 24 + h;
        const value = data.tokens[idx];
        const requests = data.requests[idx];
        const tip = `${day} ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00 · ${fmtTokens(value)} input + output · ${fmtFull(requests)} requests · ${sumNote}`;
        return `<span class="rhythm-cell lvl-${level(value)}" data-tip="${esc(tip)}"></span>`;
      }).join('');
      return `<div class="rhythm-row"><span class="rhythm-day">${DAY_SHORT[di]}</span>${cells}</div>`;
    }).join('');
    const aria = `Input and output tokens by local weekday and hour, ${scope}, ${PERIOD_TITLE[period]}, ${fmtRange(range.start, range.end)}`;
    els.rhythm.innerHTML = `<div class="rhythm-grid" role="img" aria-label="${esc(aria)}">${hourLabels}${rows}</div>`;
  }

  function renderInsights() {
    if (!state.data) return;
    const days = state.viewDays;
    const agg = aggregate(days);
    const active = days.filter((d) => num(d.total) > 0);
    const visible = agg.input + agg.output;
    const avgVisible = active.length ? visible / active.length : null;
    const avgCost = active.length ? agg.cost / active.length : null;
    let peakDate = null;
    let peakFresh = 0;
    const weekdayFresh = new Array(7).fill(0);
    for (const day of days) {
      const value = freshTotal(day);
      if (value > peakFresh) {
        peakFresh = value;
        peakDate = day.date;
      }
      const d = parseIso(day.date);
      weekdayFresh[(d.getDay() + 6) % 7] += value;
    }
    let busyIdx = -1;
    let busyVal = 0;
    weekdayFresh.forEach((value, i) => {
      if (value > busyVal) {
        busyVal = value;
        busyIdx = i;
      }
    });
    const activeDates = new Set(active.map((d) => d.date));
    let longest = 0;
    let streak = 0;
    if (days.length) {
      const first = parseIso(days[0].date);
      const last = parseIso(days[days.length - 1].date);
      for (let d = first; d <= last; d = addDays(d, 1)) {
        if (activeDates.has(isoOf(d))) {
          streak++;
          if (streak > longest) longest = streak;
        } else {
          streak = 0;
        }
      }
    }
    const today = parseIso(state.data.today);
    const start30 = isoOf(addDays(today, -29));
    const active30 = days.filter((d) => d.date >= start30 && d.date <= state.data.today && num(d.total) > 0).length;
    const scope = state.selectedProvider === 'all' ? 'all providers' : state.selectedProvider;
    els.insightsSub.textContent = `${scope} · all time`;
    const tiles = [
      {
        label: 'Longest streak',
        value: longest > 0 ? `${longest} days` : '—',
        sub: 'active days in a row',
      },
      {
        label: 'Avg input + output',
        value: avgVisible === null ? '—' : fmtTokens(avgVisible),
        sub: 'per active day',
      },
      {
        label: 'Avg cost / day',
        value: avgCost === null ? '—' : `≈ ${fmtCost(avgCost)}`,
        sub: 'per active day',
      },
      {
        label: 'Peak day',
        value: peakFresh > 0 ? fmtTokens(peakFresh) : '—',
        sub: peakDate ? fmtDay(peakDate) : 'no data',
      },
      {
        label: 'Busiest weekday',
        value: busyIdx >= 0 ? DAY_NAMES[busyIdx] : '—',
        sub: busyIdx >= 0 ? `${fmtTokens(busyVal)} input + output` : 'no data',
      },
      {
        label: 'Active days',
        value: `${active30}/30`,
        sub: 'last 30 days',
      },
    ];
    els.insights.innerHTML = tiles
      .map((t) => `<div class="insight"><span class="insight-label">${t.label}</span><span class="insight-value" title="${esc(t.value)}">${esc(t.value)}</span><span class="insight-sub">${esc(t.sub)}</span></div>`)
      .join('');
  }

  function renderLower() {
    if (!state.data) return;
    hideHeatTip();
    renderHeatmap();
    renderRhythm();
    renderInsights();
  }

  function emptyModel(name) {
    return {
      name,
      total: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      missing: false,
      activeDays: 0,
      lastDate: null,
      peakDate: null,
      peakTotal: 0,
    };
  }

  function aggregateModel(days, name) {
    const m = emptyModel(name);
    for (const day of days) {
      let hit = null;
      for (const model of day.models || []) {
        if ((model.name || 'unknown') === name) {
          hit = model;
          break;
        }
      }
      if (!hit) continue;
      const input = num(hit.input);
      const output = num(hit.output);
      const cacheRead = num(hit.cacheRead);
      const cacheWrite = num(hit.cacheWrite);
      const total = input + output + cacheRead + cacheWrite;
      m.input += input;
      m.output += output;
      m.cacheRead += cacheRead;
      m.cacheWrite += cacheWrite;
      m.total += total;
      m.cost += num(hit.cost);
      if (hit.missingPricing) m.missing = true;
      if (total > 0) {
        m.activeDays++;
        m.lastDate = day.date;
        if (total > m.peakTotal) {
          m.peakTotal = total;
          m.peakDate = day.date;
        }
      }
    }
    return m;
  }

  function breakdownHtml(m) {
    const visible = m.input + m.output;
    const total = visible || 1;
    const parts = [
      ['input', 'input', m.input],
      ['output', 'output', m.output],
    ];
    const segs = parts
      .filter(([, , value]) => value > 0)
      .map(([cls, , value]) => `<i class="seg seg-${cls}" style="width:${((value / total) * 100).toFixed(3)}%"></i>`)
      .join('');
    const rows = parts
      .map(([cls, label, value]) => {
        const pct = ((value / total) * 100).toFixed(1);
        return `<span class="break-item"><i class="dot dot-${cls}"></i>${label} <b>${fmtTokens(value)}</b> <em>${pct}%</em></span>`;
      })
      .join('');
    return `<div class="metric-meter break-meter" aria-hidden="true">${segs}</div><div class="break-grid">${rows}</div>`;
  }

  function sparklineHtml(name) {
    const today = parseIso(state.data.today);
    const modelByDate = new Map();
    for (const day of state.viewDays) {
      for (const model of day.models || []) {
        if ((model.name || 'unknown') === name) {
          modelByDate.set(day.date, model);
          break;
        }
      }
    }
    const bars = [];
    let maxFresh = 0;
    let peakDate = null;
    let peakFresh = 0;
    let active = 0;
    for (let i = 29; i >= 0; i--) {
      const iso = isoOf(addDays(today, -i));
      const hit = modelByDate.get(iso);
      const fresh = hit ? freshTotal(hit) : 0;
      const total = hit ? num(hit.input) + num(hit.output) + num(hit.cacheRead) + num(hit.cacheWrite) : 0;
      if (fresh > 0) {
        active++;
        if (fresh > maxFresh) {
          maxFresh = fresh;
          peakDate = iso;
          peakFresh = fresh;
        }
      }
      bars.push({ iso, fresh, total });
    }
    const cols = bars
      .map((b) => {
        const h = maxFresh > 0 ? Math.max(3, Math.round((b.fresh / maxFresh) * 100)) : 3;
        const tip = `${fmtDay(b.iso)}: ${fmtFull(b.fresh)} input + output, ${fmtFull(b.total)} total`;
        return `<span class="spark-col" title="${tip}"><i class="spark-bar${b.fresh > 0 ? '' : ' is-zero'}" style="height:${b.fresh > 0 ? h : 3}%"></i></span>`;
      })
      .join('');
    const first = bars[0].iso;
    const last = bars[bars.length - 1].iso;
    const foot = active > 0
      ? `peak: ${fmtDay(peakDate)} · ${fmtTokens(peakFresh)} · ${active} of 30 days`
      : 'no input or output tokens in the last 30 days';
    return `<div class="spark" role="img" aria-label="Model input and output tokens by day for the last 30 days">${cols}</div>
      <div class="spark-axis"><span>${fmtDay(first)}</span><span>${fmtDay(last)}</span></div>
      <p class="dsec-foot">${foot}</p>`;
  }

  function openModelDialog(name) {
    if (!state.data) return;
    const id = state.selectedWindow;
    const spec = periodSpec(id, state.data.today);
    const currentDays = windowDays(id);
    const cur = aggregateModel(currentDays, name);
    if (cur.total <= 0) return;
    const periodTotal = aggregate(currentDays).total || 1;
    const share = (cur.total / periodTotal) * 100;
    const { agent, label } = parseModelName(name);

    let trend;
    if (spec.prevStart) {
      const prev = aggregateModel(daysInRange(state.viewDays, spec.prevStart, spec.prevEnd), name);
      trend = trendMarkup(changeFrom(cur.total, prev.total), spec.trendLabel, prev.total);
    } else {
      const avg = cur.activeDays ? cur.total / cur.activeDays : 0;
      trend = cur.activeDays ? `<span class="metric-trend flat"><em>avg</em> ${fmtTokens(avg)}/day</span>` : '';
    }

    els.dialogTitle.textContent = label;
    els.dialogMeta.innerHTML = [
      agent ? `<span class="agent-chip">${esc(agent)}</span>` : '',
      state.selectedProvider !== 'all' ? `<span class="agent-chip">${esc(state.selectedProvider)}</span>` : '',
      `<span>${selectionTitle(id)} · ${esc(rangeLabel(id))}</span>`,
    ]
      .filter(Boolean)
      .join('<span class="meta-sep">·</span>');

    const costValue = cur.missing ? 'no price' : `≈ ${fmtCost(cur.cost)}`;
    const costSub = cur.missing ? 'local or unpriced model' : 'estimate from LiteLLM pricing';
    const shareStr = share >= 10 ? share.toFixed(0) : share.toFixed(1);

    els.dialogBody.innerHTML = `
      <div class="dialog-stats">
        <div class="dstat">
          <span class="dstat-label">Tokens</span>
          <span class="dstat-value" title="${fmtFull(cur.total)} tokens">${fmtTokens(cur.total)}</span>
          <span class="dstat-sub">${shareStr}% of period</span>
          ${trend}
        </div>
        <div class="dstat">
          <span class="dstat-label">Cost</span>
          <span class="dstat-value${cur.missing ? ' is-muted' : ''}">${costValue}</span>
          <span class="dstat-sub">${costSub}</span>
        </div>
        <div class="dstat">
          <span class="dstat-label">Active days</span>
          <span class="dstat-value">${cur.activeDays}</span>
          <span class="dstat-sub">last: ${cur.lastDate ? fmtDay(cur.lastDate) : '—'}</span>
        </div>
        <div class="dstat">
          <span class="dstat-label">Period peak</span>
          <span class="dstat-value">${cur.peakTotal > 0 ? fmtTokens(cur.peakTotal) : '—'}</span>
          <span class="dstat-sub">${cur.peakDate ? fmtDay(cur.peakDate) : 'no tokens'}</span>
        </div>
      </div>
      <section class="dsec">
        <h4>Input + output <span class="dsec-hint">for period</span></h4>
        ${breakdownHtml(cur)}
      </section>
      <section class="dsec">
        <h4>Last 30 days <span class="dsec-hint">input + output</span></h4>
        ${sparklineHtml(name)}
      </section>`;

    if (!els.dialog.open) els.dialog.showModal();
    document.documentElement.classList.add('dialog-open');
    els.dialogClose.focus();
  }

  function renderAll() {
    renderStatus();
    renderMetrics();
    renderDateButton();
    renderChart();
    renderModels();
    renderLower();
  }

  function renderLoading() {
    els.metrics.innerHTML = WINDOWS.map(
      () => `<div class="metric skeleton" aria-hidden="true"><span class="sk sk-sm"></span><span class="sk sk-lg"></span><span class="sk sk-md"></span><span class="sk sk-bar"></span></div>`,
    ).join('');
    els.chartTitle.textContent = 'Tokens by day';
    els.chart.innerHTML = '<div class="chart-placeholder">loading ccusage…</div>';
    els.chartSub.textContent = '30 days · total tokens';
    els.chartFoot.textContent = '';
    els.avgLegend.hidden = true;
    els.agents.innerHTML = '';
    els.models.innerHTML = '<p class="skeleton-text">loading ccusage…</p>';
    els.modelsNote.textContent = '';
    els.modelsSub.textContent = 'choose a period';
    els.heatmap.style.setProperty('--heat-weeks', '24');
    els.heatmap.innerHTML = Array.from({ length: 168 }, () => '<span class="heat-cell"></span>').join('');
    els.heatSub.textContent = 'last 30 days · input + output';
    els.rhythm.innerHTML = '<div class="panel-empty">loading ccusage…</div>';
    els.rhythmSub.textContent = 'Hourly timestamps · last 30 days · input + output';
    els.insights.innerHTML = '';
    els.insightsSub.textContent = 'all time';
  }

  async function loadUsage() {
    if (state.loading) return;
    state.loading = true;
    setBusy(true);
    els.status.dataset.state = 'idle';
    els.statusText.textContent = state.data ? 'checking ccusage cache…' : 'querying ccusage…';
    try {
      const res = await fetch('/api/usage', { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (!Array.isArray(body.days)) throw new Error('unexpected server response');
      state.data = body;
      initProviders();
      initModels();
      renderProviders();
      renderAll();
      if (body.stale && body.error) {
        showBanner(`ccusage failed: ${body.error}. Showing the previous snapshot.`, true);
      } else {
        hideBanner();
      }
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      if (state.data) {
        renderStatus();
        showBanner(`Refresh failed: ${message}. Keeping the previous snapshot.`, true);
      } else {
        els.status.dataset.state = 'error';
        els.statusText.textContent = 'ccusage failed';
        els.metrics.innerHTML = '';
        els.chartTitle.textContent = 'Tokens by day';
        els.chart.innerHTML = '<div class="chart-placeholder">ccusage failed</div>';
        els.chartSub.textContent = '30 days · total tokens';
        els.chartFoot.textContent = '';
        els.avgLegend.hidden = true;
        els.agents.innerHTML = '';
        els.models.innerHTML = '<p class="model-empty">No data. Check the ccusage-dashboard service and press retry.</p>';
        els.modelsNote.textContent = '';
        els.heatmap.innerHTML = '';
        els.heatSub.textContent = 'last 30 days · input + output';
        els.rhythm.innerHTML = '<div class="panel-empty">ccusage failed</div>';
        els.rhythmSub.textContent = 'Hourly timestamps · last 30 days · input + output';
        els.insights.innerHTML = '';
        els.insightsSub.textContent = 'all time';
        showBanner(`Failed to get ccusage data: ${message}`, true);
      }
    } finally {
      state.loading = false;
      setBusy(false);
    }
  }

  els.refresh.addEventListener('click', () => loadUsage());
  els.themeToggle.addEventListener('click', () => {
    setTheme(currentTheme() === 'light' ? 'dark' : 'light', true);
  });
  if (window.matchMedia) {
    const lightQuery = window.matchMedia('(prefers-color-scheme: light)');
    const onSchemeChange = (event) => {
      let saved = null;
      try {
        saved = window.localStorage.getItem(THEME_KEY);
      } catch (_) {
        saved = null;
      }
      if (!saved) setTheme(event.matches ? 'light' : 'dark', false);
    };
    if (lightQuery.addEventListener) lightQuery.addEventListener('change', onSchemeChange);
  }
  els.banner.addEventListener('click', (ev) => {
    if (ev.target.closest('.retry')) loadUsage();
  });
  els.metrics.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-window]');
    if (!btn || btn.classList.contains('skeleton')) return;
    const id = btn.dataset.window;
    if (!WINDOWS.some((w) => w.id === id) || state.selectedWindow === id) return;
    state.selectedWindow = id;
    state.customRange = null;
    renderDateButton();
    renderMetrics();
    renderChart();
    renderModels();
  });
  els.dateButton.addEventListener('click', () => {
    setProviderMenu(false);
    if (datePicker.open) {
      closeDatePicker(false);
    } else {
      openDatePicker();
    }
  });
  els.dateButton.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (!datePicker.open) openDatePicker();
    } else if (ev.key === 'Escape') {
      closeDatePicker(false);
    }
  });
  els.datePopover.addEventListener('click', (ev) => {
    const nav = ev.target.closest('[data-dp-nav]');
    if (nav) {
      const delta = Number(nav.dataset.dpNav);
      const today = state.data ? parseIso(state.data.today) : new Date();
      const next = new Date(datePicker.viewYear, datePicker.viewMonth + delta, 1);
      const todayMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      const bounded = next > todayMonth ? todayMonth : next;
      datePicker.viewYear = bounded.getFullYear();
      datePicker.viewMonth = bounded.getMonth();
      renderDatePicker(`[data-dp-nav="${delta}"]`);
      return;
    }
    const modeBtn = ev.target.closest('[data-dp-mode]');
    if (modeBtn) {
      const mode = modeBtn.dataset.dpMode;
      if (mode !== datePicker.mode) {
        datePicker.mode = mode;
        datePicker.pendingStart = null;
        renderDatePicker(`[data-dp-mode="${mode}"]`);
      }
      return;
    }
    const dayBtn = ev.target.closest('[data-dp-day]');
    if (!dayBtn || dayBtn.disabled) return;
    const iso = dayBtn.dataset.dpDay;
    if (datePicker.mode === 'day') {
      applyCustomSelection(iso, iso);
      closeDatePicker(true);
      return;
    }
    if (!datePicker.pendingStart) {
      datePicker.pendingStart = iso;
      renderDatePicker(`[data-dp-day="${iso}"]`);
      return;
    }
    const start = datePicker.pendingStart;
    const [a, b] = start <= iso ? [start, iso] : [iso, start];
    applyCustomSelection(a, b);
    datePicker.pendingStart = null;
    closeDatePicker(true);
  });
  els.datePopover.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeDatePicker(true);
    }
  });
  els.providerButton.addEventListener('click', () => {
    closeDatePicker(false);
    const willOpen = els.providerMenu.hidden;
    setProviderMenu(willOpen);
    if (willOpen) {
      const selected = els.providerMenu.querySelector('[aria-selected="true"]') || els.providerMenu.querySelector('.provider-option');
      if (selected) selected.focus();
    }
  });
  els.providerButton.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (els.providerMenu.hidden) {
        setProviderMenu(true);
        const selected = els.providerMenu.querySelector('[aria-selected="true"]') || els.providerMenu.querySelector('.provider-option');
        if (selected) selected.focus();
      }
    } else if (ev.key === 'Escape') {
      setProviderMenu(false);
    }
  });
  els.providerMenu.addEventListener('click', (ev) => {
    const option = ev.target.closest('[data-provider]');
    if (!option) return;
    chooseProvider(option.dataset.provider);
  });
  els.providerMenu.addEventListener('keydown', (ev) => {
    const options = [...els.providerMenu.querySelectorAll('.provider-option')];
    const index = options.indexOf(document.activeElement);
    if (!options.length) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      options[(index + 1 + options.length) % options.length].focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      options[(index - 1 + options.length) % options.length].focus();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      options[0].focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      options[options.length - 1].focus();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      setProviderMenu(false);
      els.providerButton.focus();
    } else if (ev.key === 'Tab') {
      setProviderMenu(false);
    }
  });
  document.addEventListener('click', (ev) => {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    const inside = (id) => path.some((node) => node && node.id === id);
    if (!inside('provider-select')) setProviderMenu(false);
    if (!inside('date-select')) closeDatePicker(false);
  });
  els.models.addEventListener('click', (ev) => {
    const target = ev.target.closest('[data-model]');
    if (!target) return;
    openModelDialog(target.dataset.model);
  });
  els.dialogClose.addEventListener('click', () => els.dialog.close());
  els.dialog.addEventListener('click', (ev) => {
    if (ev.target === els.dialog) els.dialog.close();
  });
  els.dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('dialog-open');
  });
  function syncPeriodButtons(selector, active) {
    document.querySelectorAll(selector).forEach((btn) => {
      const value = btn.dataset.heatPeriod || btn.dataset.rhythmPeriod;
      const isOn = value === active;
      btn.classList.toggle('is-active', isOn);
      btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    });
  }

  document.querySelectorAll('[data-heat-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const period = btn.dataset.heatPeriod;
      if (!period || state.heatPeriod === period) return;
      state.heatPeriod = period;
      syncPeriodButtons('[data-heat-period]', period);
      if (state.data) {
        hideHeatTip();
        renderHeatmap();
      }
    });
  });

  document.querySelectorAll('[data-rhythm-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const period = btn.dataset.rhythmPeriod;
      if (!period || state.rhythmPeriod === period) return;
      state.rhythmPeriod = period;
      syncPeriodButtons('[data-rhythm-period]', period);
      if (state.data) {
        hideHeatTip();
        renderRhythm();
      }
    });
  });

  let heatTipVisible = false;
  function moveHeatTip(ev) {
    const pad = 8;
    const tw = els.heatTip.offsetWidth;
    const th = els.heatTip.offsetHeight;
    let x = ev.clientX + 12;
    let y = ev.clientY - th - 10;
    if (x + tw > window.innerWidth - pad) x = ev.clientX - tw - 12;
    if (x < pad) x = pad;
    if (y < pad) y = ev.clientY + 12;
    if (y + th > window.innerHeight - pad) y = window.innerHeight - th - pad;
    els.heatTip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function hideHeatTip() {
    if (!heatTipVisible) return;
    els.heatTip.hidden = true;
    heatTipVisible = false;
  }
  document.addEventListener('pointerover', (ev) => {
    const target = ev.target.closest && ev.target.closest('[data-tip]');
    if (!target) return;
    els.heatTip.textContent = target.dataset.tip;
    els.heatTip.hidden = false;
    heatTipVisible = true;
    moveHeatTip(ev);
  });
  document.addEventListener('pointermove', (ev) => {
    if (heatTipVisible) moveHeatTip(ev);
  });
  document.addEventListener('pointerout', (ev) => {
    const from = ev.target.closest && ev.target.closest('[data-tip]');
    if (!from) return;
    const to = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('[data-tip]');
    if (to !== from) hideHeatTip();
  });
  window.addEventListener('scroll', hideHeatTip, { passive: true });

  let chartResizeTimer = null;
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      clearTimeout(chartResizeTimer);
      chartResizeTimer = setTimeout(() => {
        if (!state.data) return;
        els.tooltip.hidden = true;
        renderChart();
      }, 80);
    });
    observer.observe(els.chart);
  } else {
    window.addEventListener('resize', () => {
      if (!state.data) return;
      els.tooltip.hidden = true;
      renderChart();
    });
  }

  renderThemeToggle();
  renderProviders();
  renderDateButton();
  renderLoading();
  renderStatus();
  loadUsage();
})();
