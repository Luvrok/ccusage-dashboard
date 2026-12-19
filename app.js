(() => {
  'use strict';

  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const WINDOWS = [
    { id: 'today', label: 'Сегодня' },
    { id: 'week', label: '7 дней' },
    { id: 'month', label: '30 дней' },
    { id: 'all', label: 'Всё время' },
  ];
  const WINDOW_TITLE = { today: 'сегодня', week: '7 дней', month: '30 дней', all: 'всё время' };
  const RANGE_TITLE = { '30': '30 дней', '90': '90 дней', all: 'всё время' };
  const AGENT_PALETTE = ['var(--accent)', 'var(--cache-read)', 'var(--output)', 'var(--cache-write)', '#8fa3bd'];

  const state = {
    data: null,
    selectedWindow: 'month',
    chartRange: '30',
    loading: false,
  };

  const els = {
    metrics: document.getElementById('metrics'),
    chart: document.getElementById('chart'),
    chartSub: document.getElementById('chart-sub'),
    chartFoot: document.getElementById('chart-foot'),
    chartWrap: document.querySelector('.chart-wrap'),
    tooltip: document.getElementById('tooltip'),
    models: document.getElementById('models'),
    modelsSub: document.getElementById('models-sub'),
    agents: document.getElementById('agents'),
    status: document.getElementById('status'),
    statusText: document.getElementById('status-text'),
    refresh: document.getElementById('refresh'),
    banner: document.getElementById('banner'),
  };

  let chartPoints = [];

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
    if (n >= 1e9) return `${(n / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} млрд`;
    if (n >= 1e6) return `${(n / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} млн`;
    if (n >= 1e3) {
      const digits = n >= 1e5 ? 0 : n >= 1e4 ? 1 : 2;
      return `${(n / 1e3).toLocaleString('ru-RU', { maximumFractionDigits: digits })} тыс`;
    }
    return Math.round(n).toLocaleString('ru-RU');
  }

  function fmtFull(value) {
    return Math.round(num(value)).toLocaleString('ru-RU');
  }

  function fmtCost(value) {
    const n = num(value);
    if (n === 0) return '$0';
    const abs = Math.abs(n);
    const digits = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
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
    return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ''}`;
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
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function startIsoFor(id, todayIso) {
    const today = parseIso(todayIso);
    if (id === 'today') return todayIso;
    if (id === 'week') return isoOf(addDays(today, -6));
    if (id === 'month') return isoOf(addDays(today, -29));
    return null;
  }

  function windowDays(id) {
    if (!state.data) return [];
    const start = startIsoFor(id, state.data.today);
    const end = state.data.today;
    return state.data.days.filter((d) => d.date <= end && (!start || d.date >= start));
  }

  function rangeLabel(id) {
    if (!state.data) return '';
    const start = startIsoFor(id, state.data.today);
    if (start) return fmtRange(start, state.data.today);
    const days = windowDays(id);
    if (!days.length) return fmtDay(state.data.today);
    return fmtRange(days[0].date, days[days.length - 1].date);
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
      agents: new Map(),
    };
    for (const day of days) {
      agg.total += num(day.total);
      agg.input += num(day.input);
      agg.output += num(day.output);
      agg.cacheRead += num(day.cacheRead);
      agg.cacheWrite += num(day.cacheWrite);
      agg.cost += num(day.cost);
      for (const a of day.agents || []) {
        const name = a.name || 'неизвестно';
        const cur = agg.agents.get(name) || { name, total: 0, cost: 0 };
        cur.total += num(a.total);
        cur.cost += num(a.cost);
        agg.agents.set(name, cur);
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

  function setBusy(busy) {
    els.refresh.disabled = busy;
    els.refresh.textContent = busy ? 'обновляю…' : 'обновить';
  }

  function showBanner(text, withRetry) {
    els.banner.hidden = false;
    els.banner.innerHTML = `<span>${esc(text)}</span>${withRetry ? '<button class="retry" type="button">повторить</button>' : ''}`;
  }

  function hideBanner() {
    els.banner.hidden = true;
    els.banner.innerHTML = '';
  }

  function renderStatus() {
    const data = state.data;
    if (!data) {
      els.status.dataset.state = 'idle';
      els.statusText.textContent = state.loading ? 'запрос ccusage…' : 'нет данных';
      return;
    }
    const time = new Date(data.fetchedAt).toLocaleTimeString('ru-RU', { hour12: false });
    if (data.stale) {
      els.status.dataset.state = 'error';
      els.statusText.textContent = `данные от ${time} · ccusage не ответил`;
    } else if (data.cached) {
      els.status.dataset.state = 'cached';
      els.statusText.textContent = `обновлено ${time} · из кэша, ${data.ageSeconds} с назад`;
    } else {
      els.status.dataset.state = 'fresh';
      els.statusText.textContent = `обновлено ${time} · свежий снимок`;
    }
  }

  function bdItem(cls, label, value) {
    return `<span class="bd"><i class="dot dot-${cls}"></i>${label} ${fmtTokens(value)}</span>`;
  }

  function metricCard(win) {
    const agg = aggregate(windowDays(win.id));
    const active = state.selectedWindow === win.id;
    const unpriced = [...agg.models.values()].filter((m) => m.missing).map((m) => m.name);
    const pct = (v) => (agg.total > 0 ? Math.max(0, Math.min(100, (v / agg.total) * 100)) : 0);
    const segments = [
      ['cache', agg.cacheRead],
      ['input', agg.input],
      ['output', agg.output],
      ['write', agg.cacheWrite],
    ]
      .filter(([, value]) => value > 0)
      .map(([cls, value]) => `<i class="seg seg-${cls}" style="width:${pct(value).toFixed(3)}%"></i>`)
      .join('');

    let breakdown;
    if (agg.total > 0) {
      const parts = [
        bdItem('input', 'вход', agg.input),
        bdItem('output', 'выход', agg.output),
        bdItem('cache', 'кэш чтение', agg.cacheRead),
      ];
      if (agg.cacheWrite > 0) parts.push(bdItem('write', 'кэш запись', agg.cacheWrite));
      breakdown = parts.join('');
    } else {
      breakdown = '<span class="bd-empty">нет токенов за период</span>';
    }

    const costHtml = agg.total > 0
      ? `≈ ${fmtCost(agg.cost)}${unpriced.length ? ` <span class="metric-unpriced" title="Без прайса: ${esc(unpriced.join(', '))}">· ${unpriced.length} без цены</span>` : ''}`
      : '—';

    return `<button class="metric${active ? ' is-active' : ''}" type="button" data-window="${win.id}" aria-pressed="${active}">
      <span class="metric-top"><span class="metric-label">${win.label}</span><span class="metric-range">${esc(rangeLabel(win.id))}</span></span>
      <span class="metric-value${agg.total > 0 ? '' : ' is-empty'}">${agg.total > 0 ? fmtTokens(agg.total) : 'нет данных'}</span>
      <span class="metric-cost">${costHtml}</span>
      <span class="metric-meter" aria-hidden="true">${segments}</span>
      <span class="metric-breakdown">${breakdown}</span>
    </button>`;
  }

  function renderMetrics() {
    if (!state.data) return;
    els.metrics.innerHTML = WINDOWS.map(metricCard).join('');
  }

  function chartPointsFor() {
    const data = state.data;
    if (!data) return [];
    const today = parseIso(data.today);
    let start;
    if (state.chartRange === '30') start = addDays(today, -29);
    else if (state.chartRange === '90') start = addDays(today, -89);
    else {
      start = data.days.length ? parseIso(data.days[0].date) : today;
      if (start > today) start = today;
    }
    const map = new Map(data.days.map((d) => [d.date, d]));
    const points = [];
    for (let d = start; d <= today; d = addDays(d, 1)) {
      const iso = isoOf(d);
      const row = map.get(iso);
      points.push({
        date: iso,
        total: row ? num(row.total) : 0,
        input: row ? num(row.input) : 0,
        output: row ? num(row.output) : 0,
        cacheRead: row ? num(row.cacheRead) : 0,
        cacheWrite: row ? num(row.cacheWrite) : 0,
        cost: row ? num(row.cost) : 0,
        agents: row ? row.agents || [] : [],
      });
    }
    return points;
  }

  function niceCeil(value) {
    if (!(value > 0)) return 1;
    const exp = Math.floor(Math.log10(value));
    const base = Math.pow(10, exp);
    const f = value / base;
    const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return step * base;
  }

  function tooltipHtml(p) {
    const d = parseIso(p.date);
    const title = `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`;
    const rows = [];
    const add = (cls, label, value) => {
      if (value > 0) {
        rows.push(`<div class="tt-row"><span class="tt-label"><i class="dot dot-${cls}"></i>${label}</span><span class="tt-val">${fmtFull(value)}</span></div>`);
      }
    };
    add('cache', 'кэш чтение', p.cacheRead);
    add('input', 'вход', p.input);
    add('output', 'выход', p.output);
    add('write', 'кэш запись', p.cacheWrite);
    const agents = p.agents
      .filter((a) => num(a.total) > 0)
      .map((a) => `<div class="tt-row"><span class="tt-label">${esc(a.name)}</span><span class="tt-val">${fmtTokens(a.total)}</span></div>`)
      .join('');
    return `<div class="tt-date">${title}</div>
      <div class="tt-total"><strong>${fmtFull(p.total)}</strong> токенов · ≈ ${fmtCost(p.cost)}</div>
      ${rows.join('')}${agents ? `<div class="tt-agents">${agents}</div>` : ''}`;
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
    chartPoints = chartPointsFor();
    const points = chartPoints;
    if (!points.length || points.every((p) => p.total <= 0)) {
      els.chart.innerHTML = '<div class="chart-placeholder">данных ccusage пока нет</div>';
      els.chartSub.textContent = `${RANGE_TITLE[state.chartRange]} · суточные итоги ccusage`;
      els.chartFoot.textContent = '';
      return;
    }

    els.chartSub.textContent = `${RANGE_TITLE[state.chartRange]} · ${fmtRange(points[0].date, points[points.length - 1].date)}`;

    const W = Math.max(300, Math.round(els.chart.clientWidth || 760));
    const H = 300;
    const compact = W < 460;
    const M = { l: compact ? 52 : 56, r: compact ? 6 : 10, t: 14, b: 32 };
    const plotW = W - M.l - M.r;
    const plotH = H - M.t - M.b;
    const maxVal = niceCeil(Math.max(...points.map((p) => p.total), 0));
    const n = points.length;
    const stepX = plotW / n;
    const gap = Math.max(1, Math.min(6, stepX * 0.18));
    const bw = Math.max(1, stepX - gap);

    const grid = [];
    for (let i = 0; i <= 4; i++) {
      const y = M.t + plotH - (plotH * i) / 4;
      const label = fmtTokens((maxVal * i) / 4);
      grid.push(`<line class="grid-line" x1="${M.l}" x2="${M.l + plotW}" y1="${y.toFixed(2)}" y2="${y.toFixed(2)}"/>`);
      grid.push(`<text x="${M.l - 7}" y="${(y + 3.5).toFixed(2)}" text-anchor="end">${label}</text>`);
    }

    const bars = [];
    const stack = [
      ['cacheRead', 'cacheRead'],
      ['input', 'input'],
      ['output', 'output'],
      ['cacheWrite', 'cacheWrite'],
    ];
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const x = M.l + i * stepX + gap / 2;
      let acc = 0;
      const segs = [];
      for (const [key, cls] of stack) {
        const value = p[key];
        if (value <= 0) continue;
        const h = (value / maxVal) * plotH;
        const y = M.t + plotH - acc - h;
        const hh = Math.max(h, 0.8);
        segs.push(`<rect class="bar-seg bar-seg-${cls}" x="${x.toFixed(2)}" y="${(y - (hh - h)).toFixed(2)}" width="${bw.toFixed(2)}" height="${hh.toFixed(2)}"/>`);
        acc += h;
      }
      const hit = `<rect class="bar-hit" x="${(M.l + i * stepX).toFixed(2)}" y="${M.t}" width="${stepX.toFixed(2)}" height="${plotH}"/>`;
      bars.push(`<g class="bar-group" data-index="${i}">${segs.join('')}${hit}</g>`);
    }

    const labels = [];
    const labelIdx = new Set();
    if (n <= 7) {
      for (let i = 0; i < n; i++) labelIdx.add(i);
    } else {
      for (let k = 0; k < 7; k++) labelIdx.add(Math.round((k * (n - 1)) / 6));
    }
    for (const i of [...labelIdx].sort((a, b) => a - b)) {
      const anchor = n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle';
      const lx = anchor === 'start' ? M.l : anchor === 'end' ? M.l + plotW : M.l + (i + 0.5) * stepX;
      labels.push(`<text x="${lx.toFixed(2)}" y="${H - 10}" text-anchor="${anchor}">${fmtShortIso(points[i].date)}</text>`);
    }

    const peak = points.reduce((a, b) => (b.total > a.total ? b : a), points[0]);
    const aria = `Столбчатая диаграмма токенов по дням, диапазон: ${RANGE_TITLE[state.chartRange]}. Пик ${fmtDay(peak.date)}: ${fmtFull(peak.total)} токенов.`;

    const svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
      ${grid.join('')}
      ${bars.join('')}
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
    els.chartFoot.innerHTML = `<span>пик: ${fmtDay(peak.date)} · ${fmtTokens(peak.total)}</span><span>${active.length} из ${points.length} дн. с токенами</span>`;
  }

  function renderAgents(agg) {
    const entries = [...agg.agents.values()].filter((a) => a.total > 0).sort((a, b) => b.total - a.total);
    if (!entries.length) {
      els.agents.innerHTML = '';
      return;
    }
    const total = entries.reduce((sum, a) => sum + a.total, 0) || 1;
    const bars = entries
      .map((a, i) => `<i style="width:${((a.total / total) * 100).toFixed(3)}%;background:${AGENT_PALETTE[i % AGENT_PALETTE.length]}" title="${esc(a.name)}"></i>`)
      .join('');
    const legend = entries
      .map((a, i) => {
        const pct = ((a.total / total) * 100).toFixed(1).replace('.', ',');
        return `<span><i class="dot" style="background:${AGENT_PALETTE[i % AGENT_PALETTE.length]}"></i>${esc(a.name)} <span class="pct">${pct}% · ${fmtTokens(a.total)}</span></span>`;
      })
      .join('');
    els.agents.innerHTML = `<div class="agents-head"><span class="agents-title">Агенты</span></div>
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
    els.modelsSub.textContent = `${WINDOW_TITLE[id]} · ${rangeLabel(id)}`;
    renderAgents(agg);
    const rows = [...agg.models.values()].filter((m) => m.total > 0).sort((a, b) => b.total - a.total);
    if (!rows.length) {
      els.models.innerHTML = '<p class="model-empty">Нет моделей за этот период.</p>';
      return;
    }
    const total = agg.total || rows.reduce((sum, m) => sum + m.total, 0) || 1;
    const body = rows
      .map((m) => {
        const { agent, label } = parseModelName(m.name);
        const share = Math.min(100, (m.total / total) * 100);
        const shareStr = share >= 10 ? share.toFixed(0) : share.toFixed(1).replace('.', ',');
        const chip = agent ? `<span class="agent-chip">${esc(agent)}</span>` : '';
        const cost = m.missing
          ? '<span class="noprice" title="Модели нет в прайсе LiteLLM">без цены</span>'
          : `<span class="model-cost">${fmtCost(m.cost)}</span>`;
        return `<tr>
          <td><span class="model-name">${chip}<span class="model-label" title="${esc(m.name)}">${esc(label)}</span></span></td>
          <td class="num" title="${fmtFull(m.total)} токенов">${fmtTokens(m.total)}</td>
          <td><div class="share-wrap"><span>${shareStr}%</span><span class="share-track" aria-hidden="true"><span class="share-fill" style="width:${share.toFixed(2)}%"></span></span></div></td>
          <td class="num">${cost}</td>
        </tr>`;
      })
      .join('');
    els.models.innerHTML = `<div class="models-scroll"><table class="models-table">
      <thead><tr><th>Модель</th><th class="num col-tokens">Токены</th><th class="num col-share">Доля</th><th class="num col-cost">Цена</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
  }

  function renderAll() {
    renderStatus();
    renderMetrics();
    renderChart();
    renderModels();
  }

  function renderLoading() {
    els.metrics.innerHTML = WINDOWS.map(
      () => `<div class="metric skeleton" aria-hidden="true"><span class="sk sk-sm"></span><span class="sk sk-lg"></span><span class="sk sk-md"></span><span class="sk sk-bar"></span></div>`,
    ).join('');
    els.chart.innerHTML = '<div class="chart-placeholder">считываю ccusage…</div>';
    els.chartSub.textContent = 'суточные итоги ccusage';
    els.chartFoot.textContent = '';
    els.agents.innerHTML = '';
    els.models.innerHTML = '<p class="skeleton-text">считываю ccusage…</p>';
    els.modelsSub.textContent = 'выберите период';
  }

  async function loadUsage() {
    if (state.loading) return;
    state.loading = true;
    setBusy(true);
    els.status.dataset.state = 'idle';
    els.statusText.textContent = state.data ? 'проверяю кэш ccusage…' : 'запрос ccusage…';
    try {
      const res = await fetch('/api/usage', { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (!Array.isArray(body.days)) throw new Error('неожиданный ответ сервера');
      state.data = body;
      renderAll();
      if (body.stale && body.error) {
        showBanner(`ccusage не ответил: ${body.error}. Показан предыдущий снимок.`, true);
      } else {
        hideBanner();
      }
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      if (state.data) {
        renderStatus();
        showBanner(`Не удалось обновить данные: ${message}. Оставлен прежний снимок.`, true);
      } else {
        els.status.dataset.state = 'error';
        els.statusText.textContent = 'ccusage не ответил';
        els.metrics.innerHTML = '';
        els.chart.innerHTML = '<div class="chart-placeholder">ccusage не ответил</div>';
        els.chartSub.textContent = 'суточные итоги ccusage';
        els.chartFoot.textContent = '';
        els.agents.innerHTML = '';
        els.models.innerHTML = '<p class="model-empty">Нет данных. Проверьте сервис ccusage-dashboard и нажмите «повторить».</p>';
        showBanner(`Не удалось получить данные ccusage: ${message}`, true);
      }
    } finally {
      state.loading = false;
      setBusy(false);
    }
  }

  els.refresh.addEventListener('click', () => loadUsage());
  els.banner.addEventListener('click', (ev) => {
    if (ev.target.closest('.retry')) loadUsage();
  });
  els.metrics.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-window]');
    if (!btn || btn.classList.contains('skeleton')) return;
    const id = btn.dataset.window;
    if (!WINDOWS.some((w) => w.id === id) || state.selectedWindow === id) return;
    state.selectedWindow = id;
    renderMetrics();
    renderModels();
  });
  document.querySelectorAll('.segmented button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const range = btn.dataset.range;
      if (!range || state.chartRange === range) return;
      state.chartRange = range;
      document.querySelectorAll('.segmented button').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      if (state.data) renderChart();
    });
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!state.data) return;
      els.tooltip.hidden = true;
      renderChart();
    }, 150);
  });

  renderLoading();
  renderStatus();
  loadUsage();
})();
