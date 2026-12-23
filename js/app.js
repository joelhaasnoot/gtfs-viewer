// Hash router and views.
(function () {
  const GT = window.GT;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];

  const NETEX_URL = 'https://joelhaasnoot.github.io/netex-viewer/';
  const KV1_URL = 'https://joelhaasnoot.github.io/kv1-viewer/';

  const state = {
    m: null,
    date: '',
    maps: [],
    abort: null, // running search on the Files page
  };

  // ---------- helpers ----------

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  const enc = encodeURIComponent;
  const fmtN = (n) => Number(n).toLocaleString('en-US');
  const plural = (n, one, many) => fmtN(n) + ' ' + (n === 1 ? one : many || one + 's');
  const T = GT.fmtTime;
  const day = () => GT.isoDay(state.date);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  function fmtBytes(n) {
    if (n < 1e6) {
      return Math.max(1, Math.round(n / 1e3)) + ' kB';
    }
    return n < 1e9 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' MB' : (n / 1e9).toFixed(2) + ' GB';
  }

  // Links from the feed: only http(s) becomes a link.
  function extLink(url, text) {
    if (!url) {
      return '';
    }
    return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text || url)}</a>` : esc(url);
  }

  function badge(r, big, link) {
    if (!r) {
      return '';
    }
    const attrs = `class="line-badge${big ? ' lg' : ''}" style="background:${esc(r.color)};color:${esc(r.textColor)}" title="${esc(r.typeLabel + ' ' + r.short + (r.long ? ': ' + r.long : ''))}"`;
    return link === false ? `<span ${attrs}>${esc(r.label)}</span>` : `<a ${attrs} href="#/route/${enc(r.id)}">${esc(r.label)}</a>`;
  }

  function badges(list, max) {
    const shown = max ? list.slice(0, max) : list;
    return shown.map((r) => badge(r)).join('') + (list.length > shown.length ? `<span class="muted small">+${fmtN(list.length - shown.length)}</span>` : '');
  }

  const stopName = (i) => (i >= 0 ? state.m.stops[i].name : 'on-demand zone');
  function stopLink(i) {
    return i >= 0 ? `<a href="#/stop/${enc(state.m.stops[i].id)}">${esc(state.m.stops[i].name)}</a>` : '<span class="muted">on-demand zone</span>';
  }

  // Raw rows of a file: exact value in a column.
  function rowsLink(file, col, value, text) {
    return state.m.files.some((f) => f.name === file) ? `<a href="#/files/${enc(file)}?c=${enc(col)}&v=${enc(value)}">${esc(text || file)}</a>` : '';
  }

  const isoDate = (iso) => new Date(iso + 'T12:00:00');
  function fmtDate(iso) {
    return isoDate(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtShort(iso) {
    return isoDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const at = h.indexOf('?');
    const decode = (s) => {
      try {
        return decodeURIComponent(s);
      } catch (e) {
        return s;
      }
    };
    const parts = (at < 0 ? h : h.slice(0, at)).split('/').map(decode);
    return { parts, q: new URLSearchParams(at < 0 ? '' : h.slice(at + 1)) };
  }

  function setQuery(updates) {
    const { parts, q } = parseHash();
    for (const [k, v] of Object.entries(updates)) {
      if (v === null || v === undefined || v === '') {
        q.delete(k);
      } else {
        q.set(k, v);
      }
    }
    const qs = q.toString();
    const next = '#/' + parts.map(enc).join('/') + (qs ? '?' + qs : '');
    if (next !== location.hash) {
      location.hash = next;
    }
  }

  function routeSort(a, b) {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    const modes = Object.keys(GT.MODES);
    return modes.indexOf(a.mode) - modes.indexOf(b.mode) || collator.compare(a.short || a.long, b.short || b.long) || a.i - b.i;
  }

  function routesAt(stops) {
    const m = state.m;
    const set = new Set();
    for (const s of stops) {
      for (const p of m.patternsAt(s)) {
        set.add(m.patterns[p].route);
      }
    }
    return [...set].map((r) => m.routes[r]).sort(routeSort);
  }

  // A stop with everything below it: platforms of a station, boarding areas of a platform.
  function family(s) {
    const out = [s];
    const seen = new Set(out);
    for (let k = 0; k < out.length; k++) {
      for (const c of out[k].children) {
        if (!seen.has(c)) {
          seen.add(c);
          out.push(c);
        }
      }
    }
    return out;
  }

  function serviceDaysLabel(s) {
    const m = state.m;
    const w = m.weekly[s];
    if (w && w.on.some(Boolean)) {
      return GT.daysLabel(w.on) + (m.exceptions[s] ? ' + exceptions' : '');
    }
    const on = new Array(7).fill(false);
    GT.serviceDays(m, s).forEach((d) => (on[GT.weekday(d)] = true));
    return GT.daysLabel(on);
  }

  // ---------- maps ----------

  function destroyMaps() {
    for (const map of state.maps) {
      // Removing a map takes its canvas away before the shapes on it, which still ask for a redraw.
      const canvases = [];
      map.eachLayer((l) => l instanceof L.Canvas && canvases.push(l));
      map.remove();
      canvases.forEach((c) => L.Util.cancelAnimFrame(c._redrawRequest));
    }
    state.maps = [];
  }

  function isDark() {
    const forced = document.documentElement.getAttribute('data-theme');
    if (forced) {
      return forced === 'dark';
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function makeMap(el) {
    const map = L.map(el, { preferCanvas: true, zoomControl: true });
    // The MapLibre layer needs a view before it is added; callers fit bounds afterwards.
    map.setView([50, 8], 4);
    if (L.maplibreGL && window.maplibregl) {
      L.maplibreGL({
        style: 'https://tiles.openfreemap.org/styles/' + (isDark() ? 'dark' : 'positron'),
        attribution:
          '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
      }).addTo(map);
    } else {
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        className: 'base-tiles',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);
      if (isDark()) {
        el.classList.add('dark-tiles');
      }
    }
    state.maps.push(map);
    return map;
  }

  class Bounds {
    constructor() {
      this.s = this.w = Infinity;
      this.n = this.e = -Infinity;
    }
    add(pts) {
      for (const [la, lo] of pts) {
        this.s = Math.min(this.s, la);
        this.n = Math.max(this.n, la);
        this.w = Math.min(this.w, lo);
        this.e = Math.max(this.e, lo);
      }
    }
    fit(map, maxZoom) {
      if (this.s <= this.n) {
        map.fitBounds([[this.s, this.w], [this.n, this.e]], { padding: [24, 24], maxZoom: maxZoom || 17, animate: false });
      }
    }
  }

  function stopPopup(s) {
    return `<div><a href="#/stop/${enc(s.id)}"><strong>${esc(s.name)}</strong></a>${s.platform ? ' platform ' + esc(s.platform) : ''}
      <div class="muted mono">${esc(s.code || s.id)}</div>
      <div class="badges" style="margin-top:4px">${badges(routesAt(family(s).map((x) => x.i)), 30)}</div></div>`;
  }

  // ---------- tooltip for column descriptions ----------

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    const tip = $('#tooltip');
    if (!el) {
      tip.hidden = true;
      return;
    }
    tip.textContent = el.getAttribute('data-tip');
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = Math.min(320, tip.offsetWidth);
    tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    tip.style.top = r.bottom + 6 + 'px';
  });

  // ---------- loading ----------

  function loadRow(name, note) {
    const row = document.createElement('div');
    row.className = 'loadrow';
    row.innerHTML = `<div class="loadname">${esc(name)} <span class="muted small">${esc(note || '')}</span></div>
      <div class="bar"><div class="fill" style="width:0"></div></div><div class="loadinfo muted small">waiting</div>`;
    return {
      row,
      set(frac, text) {
        $('.fill', row).style.width = (Math.min(1, frac) * 100).toFixed(1) + '%';
        $('.loadinfo', row).textContent = text;
      },
    };
  }

  // sources: [{name, blob}] or [{name, url}]
  async function load(sources) {
    if (state.loading) {
      return;
    }
    state.loading = true;
    $('#error').hidden = true;
    const list = $('#loadlist');
    list.hidden = false;
    list.innerHTML = '';
    const t0 = performance.now();
    try {
      for (const s of sources) {
        if (s.blob) {
          continue;
        }
        const ui = loadRow(s.name, /^https?:/.test(s.url) ? new URL(s.url).host : '');
        list.append(ui.row);
        const t = performance.now();
        s.blob = await GT.fetchBlob(s.url, (got, total) => {
          const secs = Math.max((performance.now() - t) / 1000, 0.001);
          ui.set(total ? got / total : 0, `Downloading ${fmtBytes(got)}${total ? ' of ' + fmtBytes(total) : ''} · ${(got / 1e6 / secs).toFixed(1)} MB/s`);
        });
      }
      const feed = await GT.expand(sources);
      if (!feed.files.length) {
        throw notGtfs(feed.names);
      }
      const files = GT.orderFiles(feed.files);
      const rows = files.map((f) => loadRow(f.name, fmtBytes(f.rawSize)));
      list.append(...rows.map((r) => r.row));
      list.scrollIntoView({ block: 'nearest' });
      const ld = new GT.Loader();
      for (let i = 0; i < files.length; i++) {
        const t = performance.now();
        const info = await ld.read(files[i], {
          onProgress: (read, raw, n) => rows[i].set(files[i].size ? read / files[i].size : 1, `${fmtN(n)} records · ${(raw / 1e6 / Math.max((performance.now() - t) / 1000, 0.001)).toFixed(0)} MB/s`),
        });
        rows[i].set(1, `${fmtN(info.rows)} records · ${((performance.now() - t) / 1000).toFixed(1)} s`);
      }
      const last = loadRow('Building indexes…');
      last.set(1, '');
      list.append(last.row);
      await new Promise((r) => setTimeout(r, 20));
      const m = GT.build(ld, feed.source);
      m.notes = feed.notes;
      m.loadMs = Math.round(performance.now() - t0);
      state.m = m;
      window.gtfs = m; // handy for poking around in the console
      start();
    } catch (e) {
      console.error(e);
      list.hidden = true;
      const err = $('#error');
      err.hidden = false;
      if (e.html) {
        err.innerHTML = e.html;
      } else {
        const failed = sources.filter((s) => s.url && String(e.message).includes(s.url));
        err.innerHTML = esc('Could not read the feed: ' + (e.message || e)) +
          (failed.length ? ' You can download ' + failed.map((s) => extLink(s.url, s.name)).join(', ') + ' yourself and drop it here.' : '');
      }
    } finally {
      state.loading = false;
    }
  }

  // Files that are not GTFS may be meant for one of the sibling viewers.
  function notGtfs(names) {
    const e = new Error('No GTFS files found.');
    let hint = '';
    if (names.some((n) => /\.tmi$/i.test(n) || /(^|\/)(kv1|PUJO|JOPA|USRSTOP)[^/]*\.(csv|xml|zip)$/i.test(n))) {
      hint = `This looks like a KV1 export: open it in the <a href="${KV1_URL}">KV1 Viewer</a>.`;
    } else if (names.some((n) => /\.xml(\.gz)?$/i.test(n))) {
      hint = `If this is a NeTEx export, open it in the <a href="${NETEX_URL}">NeTEx Viewer</a>.`;
    }
    e.html = 'No GTFS files found. Expected <code>stops.txt</code>, <code>routes.txt</code>, <code>trips.txt</code>, <code>stop_times.txt</code> and so on, in a <code>.zip</code> or loose. ' + hint;
    return e;
  }

  function defaultDate(m) {
    const now = new Date();
    const today = Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
    // Today, else the first day after it with trips, else the first day with trips.
    for (let d = Math.max(today, m.first); d <= m.last; d++) {
      if (m.dayCounts[d - m.d0]) {
        return GT.dayIso(d);
      }
    }
    return GT.dayIso(m.first);
  }

  function setDate(iso) {
    state.date = iso;
    $('#date').value = iso;
    render();
  }

  function start() {
    const m = state.m;
    state.date = defaultDate(m);
    const di = $('#date');
    di.value = state.date;
    di.min = GT.dayIso(m.first);
    di.max = GT.dayIso(m.last);
    $('#dataset').textContent = m.source;
    $('#dataset').title = m.source;
    $('#landing').hidden = true;
    $('#view').hidden = false;
    $('#nav').hidden = false;
    $('#topbar-right').hidden = false;
    $('#issue-count').textContent = m.issues.filter((i) => i.severity === 'error').length || '';
    if (/^#?\/?$/.test(location.hash)) {
      history.replaceState(null, '', '#/overview');
    }
    render();
  }

  function initLanding() {
    const drop = $('#drop');
    const file = $('#file');
    file.addEventListener('change', () => {
      if (file.files.length) {
        load([...file.files].map((f) => ({ name: f.name, blob: f })));
      }
    });
    ['dragenter', 'dragover'].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.add('over');
      })
    );
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', async (e) => {
      e.preventDefault();
      const inputs = await droppedFiles(e.dataTransfer);
      if (inputs.length) {
        load(inputs);
      }
    });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => e.preventDefault());

    $('#unload').addEventListener('click', () => {
      location.href = location.pathname;
    });
    $('#date').addEventListener('change', (e) => {
      if (e.target.value) {
        setDate(e.target.value);
      }
    });

    if (/^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(location.hostname)) {
      findSamples().then((ok) => {
        if (!ok.length) {
          return;
        }
        $('#samples').hidden = false;
        $('#sample-list').innerHTML = ok.map((s) => `<button class="btn" data-sample="${esc(s)}">${esc(s.split('/').pop())}</button>`).join('');
        $$('[data-sample]').forEach((b) => b.addEventListener('click', () => loadUrls([b.getAttribute('data-sample')])));
      });
    }
    const src = new URLSearchParams(location.search).get('src');
    if (src) {
      loadUrls(src.split(','));
    }
  }

  // Zips in input/, from the folder listing that python's http.server makes.
  async function findSamples() {
    try {
      const res = await fetch('input/');
      if (!res.ok || !/html/.test(res.headers.get('content-type') || '')) {
        return [];
      }
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      return [...doc.querySelectorAll('a[href]')]
        .map((a) => decodeURIComponent(a.getAttribute('href')))
        .filter((h) => !h.includes('/') && /\.zip$/i.test(h))
        .sort()
        .map((h) => 'input/' + h);
    } catch (e) {
      return [];
    }
  }

  function loadUrls(urls) {
    load(urls.map((u) => ({ name: decodeURIComponent(u.split(/[?#]/)[0].split('/').pop()) || u, url: u })));
  }

  // Files from a drop, descending into dropped folders.
  async function droppedFiles(dt) {
    const entries = [...(dt.items || [])].map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
    if (!entries.length) {
      return [...dt.files].map((f) => ({ name: f.name, blob: f }));
    }
    const out = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        out.push({ name: file.name, path: prefix + file.name, blob: file });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const child of batch) {
            await walk(child, prefix + entry.name + '/');
          }
        } while (batch.length);
      }
    };
    for (const en of entries) {
      await walk(en, '');
    }
    return out;
  }

  // ---------- router ----------

  const views = {
    overview: viewOverview,
    routes: viewRoutes,
    route: viewRoute,
    trip: viewTrip,
    service: viewService,
    stops: viewStops,
    stop: viewStop,
    calendar: viewCalendar,
    map: viewMap,
    files: viewFiles,
    issues: viewIssues,
  };
  const NAV = { route: 'routes', trip: 'routes', stop: 'stops', service: 'calendar' };

  let lastKey = '';
  function render() {
    if (!state.m) {
      return;
    }
    if (state.abort) {
      state.abort.abort();
      state.abort = null;
    }
    const { parts, q } = parseHash();
    const name = views[parts[0]] ? parts[0] : 'overview';
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.getAttribute('data-nav') === (NAV[name] || name)));
    destroyMaps();
    const view = $('#view');
    const key = parts.join('/');
    const y = window.scrollY;
    view.innerHTML = '';
    views[name](view, parts.slice(1), q);
    window.scrollTo(0, key === lastKey ? y : 0);
    lastKey = key;
  }
  window.addEventListener('hashchange', render);

  function bindRowLinks(el) {
    $$('tr[data-href]', el).forEach((tr) =>
      tr.addEventListener('click', (e) => {
        if (!e.target.closest('a')) {
          location.hash = tr.getAttribute('data-href');
        }
      })
    );
  }

  function bindSearch(input, fn) {
    let to = null;
    input.addEventListener('input', () => {
      clearTimeout(to);
      to = setTimeout(() => fn(input.value), 300);
    });
    // Keep focus and caret after the re-render triggered by the hash change.
    if (input.value) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  const notFound = (el, what, id) => {
    el.innerHTML = `<div class="empty-note">${esc(what)} <code>${esc(id)}</code> is not in this feed.</div>`;
  };

  // ---------- overview ----------

  function stat(label, value, hint) {
    return `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${value}</div>${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  }

  function issueRow(i) {
    return `<details class="issue">
      <summary><span class="tag ${i.severity}">${i.severity}</span><span>${esc(i.title)}</span>${i.count > 1 ? `<span class="count">${fmtN(i.count)}</span>` : ''}</summary>
      ${i.examples.length ? `<div class="examples">${i.examples.map((x) => `<div>${x.href ? `<a href="${esc(x.href)}">${esc(x.text)}</a>` : esc(x.text)}</div>`).join('')}${i.count > i.examples.length ? `<div>… and ${fmtN(i.count - i.examples.length)} more</div>` : ''}</div>` : ''}
    </details>`;
  }

  function byMode(routes) {
    const out = new Map();
    for (const k of Object.keys(GT.MODES)) {
      const l = routes.filter((r) => r.mode === k);
      if (l.length) {
        out.set(k, l);
      }
    }
    return out;
  }

  function viewOverview(el) {
    const m = state.m;
    const modes = byMode(m.routes);
    const n = { error: 0, warn: 0, info: 0 };
    m.issues.forEach((i) => n[i.severity]++);
    const type = (t) => m.stops.filter((s) => s.type === t).length;
    const agencies = [...m.agencies.values()].sort((a, b) => b.trips - a.trips);
    const info = m.feedInfo[0] || {};
    const ymd = (v) => (/^\d{8}$/.test(v || '') ? fmtShort(v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6)) : v || '?');

    el.innerHTML = `
      ${(m.notes || []).map((x) => `<div class="callout">${esc(x)}</div>`).join('')}
      <div class="page-head"><h1>Overview</h1><span class="sub">${esc(info.feed_publisher_name || (agencies[0] || {}).name || m.source)}</span></div>
      <div class="stats">
        ${stat('Period', m.serviceDayCount ? esc(fmtShort(GT.dayIso(m.first)) + ' – ' + fmtShort(GT.dayIso(m.last))) : '–', fmtN(m.serviceDayCount) + ' days with trips')}
        ${stat('Routes', fmtN(m.routes.length), [...modes].map(([k, l]) => fmtN(l.length) + ' ' + GT.MODES[k].label.toLowerCase()).join(', '))}
        ${stat('Trips', fmtN(m.nT), fmtN(m.patterns.length) + ' stop patterns' + (m.freq.size ? ', ' + fmtN(m.freq.size) + ' with a headway' : ''))}
        ${stat('Stop times', fmtN(m.st.n))}
        ${stat('Stops', fmtN(type(0)), plural(type(1), 'station'))}
        ${stat('Services', fmtN(m.serviceIds.n), fmtN(m.weekly.filter(Boolean).length) + ' with weekdays')}
        ${stat('Checks', `<a href="#/issues">${plural(n.error, 'error')}</a>`, plural(n.warn, 'warning') + ', ' + plural(n.info, 'note'))}
      </div>
      <div class="grid grid-2">
        <div class="stack">
          <div class="card">
            <h2>Files</h2>
            <div class="table-wrap"><table class="data">
              <thead><tr><th>File</th><th>Content</th><th class="num">Records</th><th class="num">Size</th></tr></thead>
              <tbody>${m.files.map((f) => `<tr>
                <td><a href="#/files/${enc(f.name)}">${esc(f.name)}</a></td>
                <td class="muted">${GT.SCHEMA[f.name] ? esc(GT.SCHEMA[f.name].title) : '<span class="tag">not in the GTFS reference</span>'}</td>
                <td class="num">${f.header.length ? fmtN(f.rows) : ''}</td>
                <td class="num">${esc(fmtBytes(f.rawSize))}</td>
              </tr>`).join('')}</tbody>
            </table></div>
          </div>
          <div class="card">
            <h2>Agencies</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Agency</th><th>Id</th><th class="num">Routes</th><th class="num">Trips</th></tr></thead>
              <tbody>${agencies.map((a) => `<tr class="clickable" data-href="#/routes?agency=${enc(a.id)}">
                <td class="wrap">${extLink(a.url, a.name) || esc(a.name)}</td><td class="mono">${esc(a.id)}</td><td class="num">${fmtN(a.routes)}</td><td class="num">${fmtN(a.trips)}</td></tr>`).join('')}</tbody>
            </table></div>
          </div>
        </div>
        <div class="stack">
          <div class="card">
            <h2>Routes by mode</h2>
            ${[...modes].map(([k, l]) => `<div style="margin-bottom:10px">
              <div class="muted small" style="margin-bottom:4px"><a href="#/routes?mode=${k}">${esc(GT.MODES[k].label)}</a></div>
              <div class="badges">${badges(l.sort(routeSort), 80)}</div></div>`).join('') || '<div class="empty-note">No routes.</div>'}
          </div>
          <div class="card">
            <h2>Most important checks</h2>
            ${m.issues.slice(0, 6).map(issueRow).join('') || '<div class="empty-note">No problems found.</div>'}
            ${m.issues.length > 6 ? `<a href="#/issues">All ${m.issues.length} checks →</a>` : ''}
          </div>
          <div class="card">
            <h2>Feed</h2>
            <dl class="kv">
              <dt>Loaded</dt><dd>${esc(m.source)}</dd>
              ${info.feed_publisher_name ? `<dt>Publisher</dt><dd>${extLink(info.feed_publisher_url, info.feed_publisher_name) || esc(info.feed_publisher_name)}</dd>` : ''}
              ${info.feed_version ? `<dt>Version</dt><dd class="mono">${esc(info.feed_version)}</dd>` : ''}
              ${info.feed_start_date || info.feed_end_date ? `<dt>Declared period</dt><dd>${esc(ymd(info.feed_start_date))} – ${esc(ymd(info.feed_end_date))}</dd>` : ''}
              <dt>Time zone</dt><dd>${esc([...new Set(agencies.map((a) => a.tz))].join(', '))}</dd>
              <dt>Load time</dt><dd>${(m.loadMs / 1000).toFixed(1)} s</dd>
            </dl>
          </div>
        </div>
      </div>`;
    bindRowLinks(el);
  }

  function viewIssues(el) {
    const m = state.m;
    el.innerHTML = `
      <div class="page-head"><h1>Checks</h1><span class="sub">References, times and calendar. For all rules of the specification, use the <a href="https://gtfs-validator.mobilitydata.org/" target="_blank" rel="noopener">Canonical GTFS Validator</a>.</span></div>
      ${m.issues.map(issueRow).join('') || '<div class="empty-note">No problems found.</div>'}`;
  }

  // ---------- routes ----------

  function chips(attr, options, on) {
    return `<div class="chips">${[['', 'All'], ...options].map(([v, label]) => `<button class="chip ${on === v ? 'on' : ''}" data-${attr}="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
  }

  function agencySelect(q) {
    const m = state.m;
    if (m.agencies.size < 2) {
      return '';
    }
    const list = [...m.agencies.values()].filter((a) => a.routes).sort((a, b) => collator.compare(a.name, b.name));
    return `<select class="sel" id="agency" aria-label="Agency"><option value="">All agencies</option>${list.map((a) => `<option value="${esc(a.id)}" ${q.get('agency') === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>`;
  }

  function filterRoutes(q) {
    const mode = q.get('mode') || '';
    const agency = q.get('agency') || '';
    return state.m.routes.filter((r) => (!mode || r.mode === mode) && (!agency || (r.agency && r.agency.id === agency)));
  }

  function bindRouteFilters(el) {
    $$('[data-mode]', el).forEach((b) => b.addEventListener('click', () => setQuery({ mode: b.getAttribute('data-mode'), n: null })));
    const sel = $('#agency', el);
    if (sel) {
      sel.addEventListener('change', () => setQuery({ agency: sel.value, n: null }));
    }
  }

  // Departures of the trips of a pattern on a day: [{t, shift, start}], in order of time.
  function runsOf(p, test) {
    const m = state.m;
    const out = [];
    for (const t of p.trips) {
      if (!test(m.trips.service[t])) {
        continue;
      }
      const s = GT.tripStart(m, t);
      for (const shift of GT.shifts(m, t)) {
        out.push({ t, shift, start: s + shift });
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  function countOn(p, d) {
    const m = state.m;
    let n = 0;
    for (const t of p.trips) {
      if (GT.runsOn(m, m.trips.service[t], d)) {
        n += m.freq.size ? GT.shifts(m, t).length : 1;
      }
    }
    return n;
  }

  function viewRoutes(el, _, q) {
    const m = state.m;
    const text = (q.get('q') || '').toLowerCase().trim();
    const limit = +(q.get('n') || 300);
    const list = filterRoutes(q).filter((r) => !text || (r.short + ' ' + r.long + ' ' + r.id).toLowerCase().includes(text)).sort(routeSort);
    const d = day();
    el.innerHTML = `
      <div class="page-head"><h1>Routes</h1><span class="sub">${fmtN(list.length)} of ${fmtN(m.routes.length)}</span></div>
      <div class="controls">
        <input class="search" id="q" placeholder="Filter by number, name or id" value="${esc(q.get('q') || '')}">
        ${agencySelect(q)}
        ${chips('mode', [...byMode(m.routes).keys()].map((k) => [k, GT.MODES[k].label]), q.get('mode') || '')}
      </div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Route</th><th>Name</th><th>Type</th><th>Agency</th><th>Id</th><th class="num">Patterns</th><th class="num">Trips</th><th class="num">Trips on ${esc(fmtShort(state.date))}</th></tr></thead>
        <tbody>${list.slice(0, limit).map((r) => {
          const n = r.patterns.reduce((x, p) => x + countOn(p, d), 0);
          return `<tr class="clickable" data-href="#/route/${enc(r.id)}">
            <td>${badge(r)}</td><td class="wrap">${esc(r.long)}</td><td class="muted">${esc(r.typeLabel)}</td><td class="muted">${esc(r.agency ? r.agency.name : '')}</td>
            <td class="mono">${esc(r.id)}</td><td class="num">${fmtN(r.patterns.length)}</td><td class="num">${fmtN(r.trips)}</td>
            <td class="num ${n ? '' : 'muted'}">${n ? fmtN(n) : 'not running'}</td></tr>`;
        }).join('') || '<tr><td colspan="8" class="muted">No routes match.</td></tr>'}</tbody>
      </table></div>
      ${pager(list.length, limit)}`;
    bindRowLinks(el);
    bindRouteFilters(el);
    bindPager(el, limit);
    bindSearch($('#q', el), (v) => setQuery({ q: v, n: null }));
  }

  function pager(total, limit) {
    return total > limit ? `<div class="pager">Showing ${fmtN(limit)} of ${fmtN(total)} <button class="btn" id="more">Show more</button></div>` : '';
  }
  function bindPager(el, limit) {
    const b = $('#more', el);
    if (b) {
      b.addEventListener('click', () => setQuery({ n: limit + 500 }));
    }
  }

  // ---------- route ----------

  const dirLabel = (d) => (d < 0 ? '–' : String(d));

  // Headsigns of the trips of a pattern, most used first.
  function headsigns(p) {
    const m = state.m;
    const n = new Map();
    for (const t of p.trips) {
      const h = m.trips.headsign[t];
      if (h) {
        n.set(h, (n.get(h) || 0) + 1);
      }
    }
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => m.text.str(h));
  }

  function viewRoute(el, args, q) {
    const m = state.m;
    const r = m.routes[m.routeIds.get(args[0])];
    if (!r) {
      notFound(el, 'Route', args[0]);
      return;
    }
    const d = day();
    const sSel = q.get('s') ? m.serviceIds.get(q.get('s')) : -1;
    const test = sSel >= 0 ? (s) => s === sSel : (s) => GT.runsOn(m, s, d);
    const counts = new Map(r.patterns.map((p) => [p, p.trips.reduce((n, t) => n + (test(m.trips.service[t]) ? GT.shifts(m, t).length : 0), 0)]));
    // Default pattern: the busiest in the current selection.
    const pSel = r.patterns[+q.get('p') - 1] || r.patterns.slice().sort((a, b) => counts.get(b) - counts.get(a) || a.no - b.no)[0];
    const patterns = r.patterns.slice().sort((a, b) => a.dir - b.dir || a.no - b.no);

    const services = new Map();
    for (const p of r.patterns) {
      for (const t of p.trips) {
        const s = m.trips.service[t];
        services.set(s, (services.get(s) || 0) + 1);
      }
    }
    const MAX = 200;
    const svc = [...services].filter(([s]) => s >= 0).sort((a, b) => GT.runsOn(m, b[0], d) - GT.runsOn(m, a[0], d) || b[1] - a[1]);
    const today = r.patterns.reduce((n, p) => n + countOn(p, d), 0);

    el.innerHTML = `
      <div class="crumbs"><a href="#/routes">Routes</a>${r.agency ? ` / <a href="#/routes?agency=${enc(r.agency.id)}">${esc(r.agency.name)}</a>` : ''}</div>
      <div class="page-head">
        ${badge(r, true, false)}
        <div><h1>${esc(r.long || r.short || r.id)}</h1>
        <div class="sub">${esc(r.typeLabel)} · <code>${esc(r.id)}</code> · ${plural(r.trips, 'trip')} · ${rowsLink('routes.txt', 'route_id', r.id, 'routes.txt')} · ${rowsLink('trips.txt', 'route_id', r.id, 'trips.txt')}${r.url ? ' · ' + extLink(r.url, 'website') : ''}</div></div>
      </div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card">
            <h2>Stop patterns</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th title="direction_id">Dir</th><th>#</th><th>From → to</th><th class="num">Stops</th><th class="num">Trips</th><th class="num">${sSel >= 0 ? 'In service' : 'On date'}</th></tr></thead>
              <tbody>${patterns.map((p) => `<tr class="clickable ${p === pSel ? 'sel' : ''}" data-p="${p.no}">
                <td>${dirLabel(p.dir)}</td><td class="mono">${p.no}</td>
                <td class="wrap">${esc(stopName(p.stops[0]))} <span class="dir-arrow">→</span> ${esc(stopName(p.stops[p.stops.length - 1]))}
                  <div class="muted small">${esc(headsigns(p).join(' / '))}</div></td>
                <td class="num">${p.stops.length}</td><td class="num">${fmtN(p.n)}</td>
                <td class="num ${counts.get(p) ? '' : 'muted'}">${fmtN(counts.get(p))}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">This route has no trips.</td></tr>'}</tbody>
            </table></div>
          </div>
          <div class="card">
            <h2>Services</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Service</th><th>Days</th><th>Period</th><th class="num">Days</th><th class="num">Trips</th></tr></thead>
              <tbody>
                <tr class="clickable ${sSel < 0 ? 'sel' : ''}" data-s=""><td colspan="3"><strong>All running on ${esc(fmtShort(state.date))}</strong></td><td class="num">1</td><td class="num">${fmtN(today)}</td></tr>
                ${svc.slice(0, MAX).map(([s, n]) => {
                  const days = GT.serviceDays(m, s);
                  const id = m.serviceIds.str(s);
                  return `<tr class="clickable ${s === sSel ? 'sel' : ''}" data-s="${esc(id)}"><td class="mono wrap">${esc(id)} ${GT.runsOn(m, s, d) ? '<span class="tag ok">on date</span>' : ''}</td>
                    <td>${esc(serviceDaysLabel(s))}</td><td class="small">${days.length ? esc(GT.dayIso(days[0]) + ' – ' + GT.dayIso(days[days.length - 1])) : 'never'}</td>
                    <td class="num">${days.length}</td><td class="num">${fmtN(n)}</td></tr>`;
                }).join('')}
              </tbody>
            </table></div>
            ${svc.length > MAX ? `<div class="muted small" style="margin-top:6px">Showing ${MAX} of ${fmtN(svc.length)} services.</div>` : ''}
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Map</h2><span class="muted small" id="shape-note"></span></div>
          <div class="map" id="route-map" style="height:560px"></div>
        </div>
      </div>
      <div class="card" style="margin-top:16px" id="tt-card"></div>`;

    $$('tr[data-p]', el).forEach((tr) => tr.addEventListener('click', () => setQuery({ p: tr.getAttribute('data-p') })));
    $$('tr[data-s]', el).forEach((tr) => tr.addEventListener('click', () => setQuery({ s: tr.getAttribute('data-s') })));

    const map = makeMap($('#route-map', el));
    const b = new Bounds();
    // The other patterns faintly below the selected one; the same path is drawn once.
    const drawn = new Set();
    for (const p of r.patterns.slice(0, 100)) {
      const shape = m.trips.shape[p.trips[0]];
      if (p === pSel || (shape >= 0 && drawn.has(shape))) {
        continue;
      }
      drawn.add(shape);
      const path = GT.tripPath(m, p.trips[0]).coords;
      if (path.length > 1) {
        L.polyline(path, { color: r.lineColor, weight: 3, opacity: 0.25 }).on('click', () => setQuery({ p: p.no })).addTo(map);
        b.add(path);
      }
    }
    if (pSel) {
      const path = GT.tripPath(m, pSel.trips[0]);
      if (path.coords.length > 1) {
        L.polyline(path.coords, { color: r.lineColor, weight: 5, opacity: 0.9 }).addTo(map);
        b.add(path.coords);
      }
      $('#shape-note', el).textContent = path.shape ? 'path from shapes.txt' : 'no shape: straight lines between stops';
      drawStops(map, b, pSel.stops, r.lineColor, (i) => stopName(pSel.stops[i]));
    }
    b.fit(map);
    renderTimetable($('#tt-card', el), r, pSel, sSel, test);
  }

  function drawStops(map, b, stops, color, tip) {
    stops.forEach((i, k) => {
      const s = i >= 0 ? state.m.stops[i] : null;
      if (!s || s.lat === null) {
        return;
      }
      L.circleMarker([s.lat, s.lon], { radius: k === 0 || k === stops.length - 1 ? 6 : 4, color, weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindPopup(() => stopPopup(s)).bindTooltip(esc(tip(k))).addTo(map);
      b.add([[s.lat, s.lon]]);
    });
  }

  const tripHref = (t) => '#/trip/' + enc(state.m.tripIds.str(t));

  function renderTimetable(card, r, p, service, test) {
    const m = state.m;
    if (!p) {
      card.innerHTML = '<h2>Timetable</h2><div class="empty-note">This route has no trips.</div>';
      return;
    }
    const runs = runsOf(p, test);
    const other = r.patterns.reduce((n, x) => n + (x === p ? 0 : x.trips.filter((t) => test(m.trips.service[t])).length), 0);
    const head = `<div class="card-head"><h2>Timetable</h2>
      <span class="muted">pattern <code>${p.no}</code> · ${service >= 0 ? `service <a href="#/service/${enc(m.serviceIds.str(service))}"><code>${esc(m.serviceIds.str(service))}</code></a>` : esc(fmtDate(state.date))} · ${plural(runs.length, 'trip')}</span>
      <span class="spacer"></span>${other ? `<span class="muted small">${plural(other, 'more trip')} ${service >= 0 ? 'of this service' : 'on this date'} with other patterns</span>` : ''}</div>`;
    if (!runs.length) {
      card.innerHTML = head + `<div class="empty-note">No trips with this pattern ${service >= 0 ? 'in this service.' : 'on this date. Pick another date, pattern or service.'}</div>`;
      return;
    }
    const byTrip = new Map();
    const passes = runs.map((x) => {
      if (!byTrip.has(x.t)) {
        byTrip.set(x.t, GT.passes(m, x.t));
      }
      return byTrip.get(x.t);
    });
    // Short name, or a short id; the end of a long id says little, so those trips are numbered.
    const cols = runs.map((x, c) => {
      const id = m.tripIds.str(x.t);
      const label = m.text.str(m.trips.name[x.t]) || (id.length <= 12 ? id : String(c + 1));
      const freq = m.freq.get(x.t);
      return `<th class="jcol"><a href="${esc(tripHref(x.t))}" title="Trip ${esc(id)}${freq ? ' (frequencies.txt)' : ''}">${esc(label)}</a>${freq ? '<sup title="repeated by frequencies.txt">f</sup>' : ''}</th>`;
    }).join('');
    const body = Array.from(p.stops, (s, k) => {
      const cells = runs.map((x, c) => {
        const ps = passes[c][k];
        if (ps.dep < 0) {
          return `<td class="empty" title="${ps.window ? 'on demand' : 'no time'}">·</td>`;
        }
        const notes = [GT.PICKUP[ps.pickup], GT.DROPOFF[ps.dropoff]].filter(Boolean);
        const title = 'arr ' + T(ps.arr + x.shift, true) + ' · dep ' + T(ps.dep + x.shift, true) + (ps.est ? ' (interpolated)' : ps.approx ? ' (approximate)' : '') + (notes.length ? ' · ' + notes.join(', ') : '');
        // The ends always have no boarding or no alighting; only mark it elsewhere.
        const mark = (ps.pickup && k < p.stops.length - 1) || (ps.dropoff && k > 0) ? '<sup>*</sup>' : '';
        return `<td class="${ps.est || ps.approx ? 'est' : ''}" title="${esc(title)}">${T(ps.dep + x.shift)}${mark}</td>`;
      }).join('');
      return `<tr><td class="stopcol">${stopLink(s)}${s >= 0 && m.stops[s].platform ? ` <span class="muted small">${esc(m.stops[s].platform)}</span>` : ''}</td>${cells}</tr>`;
    }).join('');
    card.innerHTML = head + `
      <div class="controls"><span class="muted small">Departure times. Italic = approximate or interpolated, * = boarding or alighting is limited. Hover a time for details.</span></div>
      <div class="table-wrap tall"><table class="data tt"><thead><tr><th class="stopcol">Stop</th>${cols}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  // ---------- trip ----------

  function viewTrip(el, args) {
    const m = state.m;
    const t = m.tripIds.get(args[0]);
    if (t < 0) {
      notFound(el, 'Trip', args[0]);
      return;
    }
    const tr = m.trips;
    const r = m.routes[tr.route[t]];
    const p = m.patterns[m.tripPattern[t]];
    const s = tr.service[t];
    const passes = GT.passes(m, t);
    const first = passes[0];
    const last = passes[passes.length - 1];
    const days = GT.serviceDays(m, s);
    const name = m.text.str(tr.name[t]);
    const freq = m.freq.get(t);
    const sid = m.serviceIds.str(s);
    const has = (f) => passes.some(f);
    const cHead = has((x) => x.headsign);
    const cDist = has((x) => x.dist >= 0);
    const cNote = has((x) => x.pickup || x.dropoff || x.est || x.approx || x.window);
    const cPlat = has((x) => x.stop >= 0 && m.stops[x.stop].platform);

    // The block on the selected date, or on the first day of this trip.
    const block = tr.block[t];
    const bDay = GT.runsOn(m, s, day()) ? day() : days[0];
    const inBlock = [];
    if (block && days.length) {
      for (let x = 0; x < m.nT; x++) {
        if (tr.block[x] === block && GT.runsOn(m, tr.service[x], bDay)) {
          inBlock.push(x);
        }
      }
      inBlock.sort((a, b) => GT.tripStart(m, a) - GT.tripStart(m, b));
    }
    const links = [];
    for (let i = 0; i < m.transfers.n; i++) {
      if (m.transfers.fromTrip[i] === t || m.transfers.toTrip[i] === t) {
        links.push(i);
      }
    }

    el.innerHTML = `
      <div class="crumbs"><a href="#/routes">Routes</a>${r ? ` / <a href="#/route/${enc(r.id)}${p ? '?p=' + p.no : ''}">${esc((r.short + ' ' + r.long).trim() || r.id)}</a>` : ''}</div>
      <div class="page-head">${badge(r, true)}
        <div><h1>Trip ${esc(name || args[0])}</h1>
        <div class="sub">${first ? `${esc(stopName(first.stop))} ${T(first.dep)} → ${esc(stopName(last.stop))} ${T(last.arr)} · ${passes.length} stops${last.arr >= 0 && first.dep >= 0 ? ' · ' + Math.round((last.arr - first.dep) / 60) + ' min' : ''}` : 'no stop times'}</div></div>
      </div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card"><dl class="kv">
            <dt>Trip id</dt><dd class="mono">${esc(args[0])}</dd>
            <dt>Route</dt><dd>${r ? badge(r) + ' ' + esc(r.long) : '<span class="tag error">not in routes.txt</span>'}</dd>
            ${tr.headsign[t] ? `<dt>Headsign</dt><dd>${esc(m.text.str(tr.headsign[t]))}</dd>` : ''}
            ${name ? `<dt>Short name</dt><dd>${esc(name)}</dd>` : ''}
            ${p ? `<dt>Pattern</dt><dd><a href="#/route/${enc(r.id)}?p=${p.no}">${p.no}</a>${p.dir >= 0 ? ' · direction ' + p.dir : ''} · ${plural(p.n, 'trip')}</dd>` : ''}
            <dt>Service</dt><dd><a href="#/service/${enc(sid)}"><code>${esc(sid)}</code></a> · ${esc(serviceDaysLabel(s))} · ${plural(days.length, 'day')} ${GT.runsOn(m, s, day()) ? `<span class="tag ok">runs on ${esc(fmtShort(state.date))}</span>` : `<span class="tag">not on ${esc(fmtShort(state.date))}</span>`}</dd>
            ${freq ? `<dt>Headway</dt><dd>${freq.map((f) => `every ${f.headway % 60 ? f.headway + ' s' : f.headway / 60 + ' min'} from ${T(f.start)} to ${T(f.end)}${f.exact ? ' (exact)' : ''}`).join('<br>')}</dd>` : ''}
            <dt>Wheelchair</dt><dd>${GT.YESNO[tr.wheelchair[t]] || 'unknown'}</dd>
            <dt>Bikes</dt><dd>${GT.YESNO[tr.bikes[t]] || 'unknown'}</dd>
            ${tr.shape[t] >= 0 ? `<dt>Shape</dt><dd><code>${esc(m.shapeIds.str(tr.shape[t]))}</code> · ${fmtN(m.sh.count[tr.shape[t]])} points</dd>` : ''}
            <dt>Raw records</dt><dd>${[rowsLink('trips.txt', 'trip_id', args[0]), rowsLink('stop_times.txt', 'trip_id', args[0]), freq ? rowsLink('frequencies.txt', 'trip_id', args[0]) : ''].filter(Boolean).join(' · ')}</dd>
          </dl></div>
          <div class="card">
            <h2>Stop times</h2>
            ${freq ? '<div class="muted small" style="margin-bottom:8px">Times as in stop_times.txt; frequencies.txt repeats them.</div>' : ''}
            <div class="table-wrap tall"><table class="data">
              <thead><tr><th class="num">Seq</th><th>Stop</th>${cPlat ? '<th>Platform</th>' : ''}<th class="num">Arrival</th><th class="num">Departure</th>${cHead ? '<th>Headsign</th>' : ''}${cDist ? '<th class="num">Distance</th>' : ''}${cNote ? '<th>Notes</th>' : ''}</tr></thead>
              <tbody>${passes.map((x) => `<tr>
                <td class="num muted">${x.seq}</td><td>${stopLink(x.stop)}</td>${cPlat ? `<td>${esc(x.stop >= 0 ? m.stops[x.stop].platform : '')}</td>` : ''}
                <td class="num mono ${x.est ? 'est' : ''}">${T(x.arr, true)}</td><td class="num mono ${x.est ? 'est' : ''}">${T(x.dep, true)}</td>
                ${cHead ? `<td>${esc(m.text.str(x.headsign))}</td>` : ''}${cDist ? `<td class="num muted">${x.dist >= 0 ? fmtN(Math.round(x.dist * 100) / 100) : ''}</td>` : ''}
                ${cNote ? `<td class="muted small">${[x.est ? 'interpolated' : '', x.approx ? 'approximate' : '', x.window ? 'on demand' : '', GT.PICKUP[x.pickup], GT.DROPOFF[x.dropoff]].filter(Boolean).join(', ')}</td>` : ''}</tr>`).join('') || '<tr><td class="muted">No stop times.</td></tr>'}</tbody>
            </table></div>
          </div>
        </div>
        <div class="stack">
          <div class="card"><div class="map" id="t-map" style="height:480px"></div></div>
          ${block ? `<div class="card"><div class="card-head"><h2>Block <code>${esc(m.text.str(block))}</code></h2><span class="muted">${inBlock.length ? 'on ' + esc(fmtShort(GT.dayIso(bDay))) : ''}</span></div>
            ${tripTable(inBlock, t)}</div>` : ''}
          ${links.length ? `<div class="card"><h2>Transfers of this trip</h2><div class="table-wrap mid"><table class="data">
            <thead><tr><th></th><th>Trip</th><th>At</th><th>Type</th></tr></thead><tbody>${links.slice(0, 200).map((i) => {
              const x = m.transfers;
              const from = x.fromTrip[i] === t;
              const o = from ? x.toTrip[i] : x.fromTrip[i];
              const at = from ? x.from[i] : x.to[i];
              return `<tr><td class="muted">${from ? 'to' : 'from'}</td><td>${o >= 0 ? badge(m.routes[tr.route[o]]) + ` <a href="${esc(tripHref(o))}">${esc(m.text.str(tr.name[o]) || m.tripIds.str(o))}</a>` : 'any trip'}</td><td>${at >= 0 ? stopLink(at) : ''}</td><td>${transferLabel(i)}</td></tr>`;
            }).join('')}</tbody></table></div></div>` : ''}
          <div class="card"><h2>Days</h2>${daysCalendar(days)}</div>
        </div>
      </div>`;

    bindRowLinks(el);
    bindDays(el);
    const map = makeMap($('#t-map', el));
    const b = new Bounds();
    const color = r ? r.lineColor : '#333333';
    const path = GT.tripPath(m, t).coords;
    if (path.length > 1) {
      L.polyline(path, { color, weight: 5, opacity: 0.85 }).addTo(map);
      b.add(path);
    }
    drawStops(map, b, passes.map((x) => x.stop), color, (k) => T(passes[k].dep) + ' ' + stopName(passes[k].stop));
    b.fit(map);
  }

  function transferLabel(i) {
    const x = state.m.transfers;
    return esc(GT.TRANSFER_TYPES[x.type[i]] || 'Type ' + x.type[i]) + (x.min[i] >= 0 ? ' · ' + (x.min[i] >= 60 ? Math.round(x.min[i] / 6) / 10 + ' min' : x.min[i] + ' s') : '');
  }

  function tripTable(list, sel) {
    const m = state.m;
    if (!list.length) {
      return '<div class="empty-note">No trips.</div>';
    }
    return `<div class="table-wrap mid"><table class="data"><thead><tr><th>Route</th><th>Trip</th><th class="num">Dep</th><th>From → to</th><th class="num">Arr</th></tr></thead><tbody>
      ${list.map((t) => {
        const ps = GT.passes(m, t);
        const a = ps[0];
        const z = ps[ps.length - 1];
        return `<tr class="clickable ${t === sel ? 'sel' : ''}" data-href="${esc(tripHref(t))}"><td>${badge(m.routes[m.trips.route[t]])}</td><td class="mono">${esc(m.text.str(m.trips.name[t]) || m.tripIds.str(t))}</td>
          ${a ? `<td class="num mono">${T(a.dep)}</td><td class="wrap">${esc(stopName(a.stop))} <span class="dir-arrow">→</span> ${esc(stopName(z.stop))}</td><td class="num mono">${T(z.arr)}</td>` : '<td colspan="3" class="muted">no stop times</td>'}</tr>`;
      }).join('')}</tbody></table></div>`;
  }

  // ---------- calendars ----------

  // Month grids from..to (day numbers). level(d) returns -1 (no service) or 0..4.
  function calendarMonths(from, to, level, title) {
    const out = [];
    const a = new Date(from * 86400000);
    let y = a.getUTCFullYear();
    let mo = a.getUTCMonth();
    for (;;) {
      const first = Math.round(Date.UTC(y, mo, 1) / 86400000);
      const next = Math.round(Date.UTC(y, mo + 1, 1) / 86400000);
      if (first > to) {
        break;
      }
      let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<div class="dow">${x}</div>`).join('') + '<div></div>'.repeat(GT.weekday(first));
      for (let d = first; d < next; d++) {
        const lv = d >= from && d <= to ? level(d) : -1;
        const iso = GT.dayIso(d);
        cells += `<div class="day ${lv < 0 ? 'none' : 'h' + lv}${iso === state.date ? ' sel' : ''}" data-date="${iso}" title="${esc(title ? title(d) : iso)}">${d - first + 1}</div>`;
      }
      const label = new Date(first * 86400000).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      out.push(`<div class="month"><h3>${label}</h3><div class="month-grid">${cells}</div></div>`);
      mo++;
      if (mo > 11) {
        mo = 0;
        y++;
      }
    }
    return `<div class="months">${out.join('')}</div>`;
  }

  // A long period (some feeds run until 2099) is shown per year.
  const LONG = 550;

  function daysCalendar(days) {
    if (!days.length) {
      return '<div class="empty-note">Never runs.</div>';
    }
    const set = new Set(days);
    const from = days[0];
    const to = days[days.length - 1];
    const cut = Math.min(to, from + LONG);
    return calendarMonths(from, cut, (d) => (set.has(d) ? 4 : -1)) + (cut < to ? `<div class="muted small" style="margin-top:8px">Runs until ${esc(fmtShort(GT.dayIso(to)))}; later months are not shown.</div>` : '');
  }

  function bindDays(el) {
    $$('.day[data-date]', el).forEach((x) => {
      if (!x.classList.contains('none')) {
        x.addEventListener('click', () => setDate(x.getAttribute('data-date')));
      }
    });
  }

  function viewCalendar(el, _, q) {
    const m = state.m;
    if (!m.serviceDayCount) {
      el.innerHTML = '<div class="page-head"><h1>Calendar</h1></div><div class="empty-note">No trip runs on any day in this feed.</div>';
      return;
    }
    let max = 0;
    let min = Infinity;
    for (const c of m.dayCounts) {
      if (c) {
        max = Math.max(max, c);
        min = Math.min(min, c);
      }
    }
    const count = (d) => m.dayCounts[d - m.d0] || 0;
    // Shade relative to the range in this feed so weekday/weekend differences stand out.
    const level = (d) => {
      const n = count(d);
      if (!n) {
        return -1;
      }
      return max === min ? 4 : Math.min(4, 1 + Math.floor(((n - min) / (max - min)) * 3.999));
    };
    let from = m.first;
    let to = m.last;
    let years = '';
    if (to - from > LONG) {
      const y0 = +GT.dayIso(from).slice(0, 4);
      const y1 = +GT.dayIso(to).slice(0, 4);
      const y = Math.min(y1, Math.max(y0, +(q.get('y') || state.date.slice(0, 4))));
      from = Math.max(from, GT.isoDay(y + '-01-01'));
      to = Math.min(to, GT.isoDay(y + '-12-31'));
      years = `<div class="controls"><button class="btn" data-y="${y - 1}" ${y <= y0 ? 'disabled' : ''}>← ${y - 1}</button><strong>${y}</strong><button class="btn" data-y="${y + 1}" ${y >= y1 ? 'disabled' : ''}>${y + 1} →</button></div>`;
    }
    const d = day();
    const rows = m.routes.map((r) => ({ r, n: r.patterns.reduce((x, p) => x + countOn(p, d), 0) }));
    const running = rows.filter((x) => x.n).sort((a, b) => routeSort(a.r, b.r));
    let services = 0;
    for (let s = 0; s < m.serviceIds.n; s++) {
      services += GT.runsOn(m, s, d) ? 1 : 0;
    }
    const MAX = 400;

    el.innerHTML = `
      <div class="page-head"><h1>Calendar</h1><span class="sub">Trips per service day. Click a day to select it.</span></div>
      <div class="grid grid-side">
        <div class="card">
          <div class="card-head"><h2>${esc(GT.dayIso(m.first))} – ${esc(GT.dayIso(m.last))}</h2><span class="spacer"></span>
            <span class="legend">fewer <span class="day h1"></span><span class="day h2"></span><span class="day h3"></span><span class="day h4"></span> more trips</span></div>
          ${years}${calendarMonths(from, to, level, (x) => fmtDate(GT.dayIso(x)) + ': ' + (count(x) ? fmtN(count(x)) + ' trips' : 'no service'))}
        </div>
        <div class="card">
          <div class="card-head"><h2>${esc(fmtDate(state.date))}</h2><span class="muted">${fmtN(count(d))} trips, ${fmtN(services)} services, ${fmtN(running.length)} of ${fmtN(m.routes.length)} routes</span></div>
          <div class="table-wrap tall"><table class="data"><thead><tr><th>Route</th><th>Name</th><th class="num">Trips</th></tr></thead><tbody>
            ${running.slice(0, MAX).map(({ r, n }) => `<tr class="clickable" data-href="#/route/${enc(r.id)}"><td>${badge(r)}</td><td class="wrap">${esc(r.long)}</td><td class="num">${fmtN(n)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No service on this date.</td></tr>'}
          </tbody></table></div>
          ${running.length > MAX ? `<div class="muted small" style="margin-top:6px">Showing ${MAX} routes; see <a href="#/routes">Routes</a> for all.</div>` : ''}
        </div>
      </div>`;
    bindRowLinks(el);
    bindDays(el);
    $$('[data-y]', el).forEach((b) => b.addEventListener('click', () => setQuery({ y: b.getAttribute('data-y') })));
  }

  function viewService(el, args) {
    const m = state.m;
    const s = m.serviceIds.get(args[0]);
    if (s < 0) {
      notFound(el, 'Service', args[0]);
      return;
    }
    const days = GT.serviceDays(m, s);
    const w = m.weekly[s];
    const per = new Map();
    for (let t = 0; t < m.nT; t++) {
      if (m.trips.service[t] === s && m.trips.route[t] >= 0) {
        per.set(m.trips.route[t], (per.get(m.trips.route[t]) || 0) + 1);
      }
    }
    const rows = [...per].map(([r, n]) => ({ r: m.routes[r], n })).sort((a, b) => routeSort(a.r, b.r));
    el.innerHTML = `
      <div class="crumbs"><a href="#/calendar">Calendar</a></div>
      <div class="page-head"><div><h1>Service <code>${esc(args[0])}</code></h1><div class="sub">${esc(serviceDaysLabel(s) || 'never')} · ${plural(days.length, 'day')}</div></div></div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card"><dl class="kv">
            <dt>calendar.txt</dt><dd>${w ? esc((GT.daysLabel(w.on) || 'no weekdays') + ', ' + GT.dayIso(w.from) + ' – ' + GT.dayIso(w.to)) + ' · ' + rowsLink('calendar.txt', 'service_id', args[0], 'record') : '<span class="muted">not listed</span>'}</dd>
            <dt>calendar_dates.txt</dt><dd>${m.exceptions[s] ? fmtN(m.exceptions[s]) + ' dates · ' + rowsLink('calendar_dates.txt', 'service_id', args[0], 'records') : '<span class="muted">not listed</span>'}</dd>
          </dl></div>
          <div class="card"><h2>Days</h2>${daysCalendar(days)}</div>
        </div>
        <div class="card"><h2>Trips per route</h2>
          <div class="table-wrap tall"><table class="data"><thead><tr><th>Route</th><th>Name</th><th class="num">Trips</th></tr></thead><tbody>
            ${rows.map(({ r, n }) => `<tr class="clickable" data-href="#/route/${enc(r.id)}?s=${enc(args[0])}"><td>${badge(r)}</td><td class="wrap">${esc(r.long)}</td><td class="num">${fmtN(n)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No trips use this service.</td></tr>'}
          </tbody></table></div></div>
      </div>`;
    bindRowLinks(el);
    bindDays(el);
  }

  // ---------- stops ----------

  function viewStops(el, _, q) {
    const m = state.m;
    const text = (q.get('q') || '').toLowerCase().trim();
    const limit = +(q.get('n') || 200);
    // Stations and stops without one; the rest is listed under its station.
    if (!m.topStops) {
      m.topStops = m.stops.filter((s) => !s.parent).sort((a, b) => collator.compare(a.name, b.name));
    }
    const hit = (s) => (s.name + ' ' + s.id + ' ' + s.code).toLowerCase().includes(text);
    const list = text ? m.topStops.filter((s) => family(s).some(hit)) : m.topStops;
    el.innerHTML = `
      <div class="page-head"><h1>Stops</h1><span class="sub">${fmtN(list.length)} stations and separate stops · ${fmtN(m.stops.length)} records in stops.txt</span></div>
      <div class="controls"><input class="search" id="q" placeholder="Search name, code or id" value="${esc(q.get('q') || '')}"></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Name</th><th>Type</th><th>Id</th><th>Stops</th><th>Routes</th></tr></thead>
        <tbody>${list.slice(0, limit).map((s) => {
          const fam = family(s);
          const kids = fam.filter((x) => x !== s && x.type === 0);
          return `<tr><td><a href="#/stop/${enc(s.id)}">${esc(s.name)}</a></td><td class="muted">${esc(GT.LOCATION_TYPES[s.type] || s.type)}</td><td class="mono">${esc(s.id)}</td>
            <td class="wrap">${kids.slice(0, 24).map((x) => `<a class="mono" href="#/stop/${enc(x.id)}" title="${esc(x.id + ' ' + x.name)}">${esc(x.platform || x.code || x.id)}</a>`).join(' ')}${kids.length > 24 ? ` <span class="muted small">+${kids.length - 24}</span>` : ''}</td>
            <td class="wrap"><div class="badges">${badges(routesAt(fam.map((x) => x.i)), 24)}</div></td></tr>`;
        }).join('') || '<tr><td colspan="5" class="muted">No stops match.</td></tr>'}</tbody>
      </table></div>
      ${pager(list.length, limit)}`;
    bindPager(el, limit);
    bindSearch($('#q', el), (v) => setQuery({ q: v, n: null }));
  }

  function viewStop(el, args, q) {
    const m = state.m;
    const s = m.stops[m.stopIds.get(args[0])];
    if (!s) {
      notFound(el, 'Stop', args[0]);
      return;
    }
    const fam = family(s);
    const ids = fam.map((x) => x.i);
    const siblings = s.parent ? s.parent.children.filter((x) => x !== s) : [];
    const deps = GT.departures(m, ids, day());
    const limit = +(q.get('n') || 500);
    const many = fam.length > 1;
    const set = new Set(ids);
    const tf = [];
    let tripTf = 0;
    for (let i = 0; i < m.transfers.n; i++) {
      if (set.has(m.transfers.from[i]) || set.has(m.transfers.to[i])) {
        if (m.transfers.fromTrip[i] >= 0 || m.transfers.toTrip[i] >= 0) {
          tripTf++;
        } else {
          tf.push(i);
        }
      }
    }
    const kids = [1, 0, 4, 2, 3].map((t) => [t, fam.filter((x) => x !== s && x.type === t)]).filter(([, l]) => l.length);
    const chip = (x) => `<a href="#/stop/${enc(x.id)}" class="mono" title="${esc(x.id + ' ' + x.name)}">${esc(x.platform || x.code || x.id)}</a>`;

    el.innerHTML = `
      <div class="crumbs"><a href="#/stops">Stops</a>${s.parent ? ` / <a href="#/stop/${enc(s.parent.id)}">${esc(s.parent.name)}</a>` : ''}</div>
      <div class="page-head"><div><h1>${esc(s.name)}</h1><div class="sub">${esc(GT.LOCATION_TYPES[s.type] || 'Location')} · <code>${esc(s.id)}</code>${s.platform ? ' · platform ' + esc(s.platform) : ''}</div></div></div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card"><dl class="kv">
            ${s.code ? `<dt>Code</dt><dd class="mono">${esc(s.code)}</dd>` : ''}
            ${s.desc ? `<dt>Description</dt><dd>${esc(s.desc)}</dd>` : ''}
            ${s.parentId ? `<dt>Part of</dt><dd>${s.parent ? `<a href="#/stop/${enc(s.parent.id)}">${esc(s.parent.name)}</a>` : `<span class="tag error">missing</span> ${esc(s.parentId)}`}</dd>` : ''}
            <dt>Position</dt><dd>${s.lat !== null ? s.lat.toFixed(6) + ', ' + s.lon.toFixed(6) : '<span class="tag warn">none</span>'}</dd>
            ${s.zone ? `<dt>Zone</dt><dd>${esc(s.zone)}</dd>` : ''}
            <dt>Wheelchair</dt><dd>${GT.YESNO[s.wheelchair] || 'unknown'}${!s.wheelchair && s.parent && s.parent.wheelchair ? ' (station: ' + GT.YESNO[s.parent.wheelchair] + ')' : ''}</dd>
            ${s.tz ? `<dt>Time zone</dt><dd>${esc(s.tz)}</dd>` : ''}
            ${s.url ? `<dt>Website</dt><dd>${extLink(s.url)}</dd>` : ''}
            <dt>Routes</dt><dd><div class="badges">${badges(routesAt(ids), 100) || '<span class="muted">none</span>'}</div></dd>
            ${kids.map(([t, l]) => `<dt>${esc({ 0: 'Stops', 1: 'Stations', 2: 'Entrances', 3: 'Nodes', 4: 'Boarding areas' }[t])}</dt><dd>${l.slice(0, 80).map(chip).join(' ')}${l.length > 80 ? ' …' : ''}</dd>`).join('')}
            ${siblings.length ? `<dt>Same station</dt><dd>${siblings.slice(0, 80).map(chip).join(' ')}</dd>` : ''}
            <dt>Raw records</dt><dd>${[rowsLink('stops.txt', 'stop_id', s.id), s.type === 0 ? rowsLink('stop_times.txt', 'stop_id', s.id) : '', s.children.length ? rowsLink('stops.txt', 'parent_station', s.id, 'children') : ''].filter(Boolean).join(' · ')}</dd>
          </dl></div>
          <div class="card"><div class="map" id="s-map" style="height:340px"></div></div>
          ${tf.length || tripTf ? `<div class="card"><div class="card-head"><h2>Transfers</h2>${tripTf ? `<span class="muted small">${fmtN(tripTf)} between specific trips, shown on the trip</span>` : ''}</div>
            ${tf.length ? `<div class="table-wrap mid"><table class="data"><thead><tr><th>From</th><th>To</th><th>Type</th></tr></thead><tbody>${tf.slice(0, 200).map((i) => {
              const x = m.transfers;
              const side = (st, r) => (st >= 0 ? stopLink(st) : '') + (r >= 0 ? ' ' + badge(m.routes[r]) : '');
              return `<tr><td>${side(x.from[i], x.fromRoute[i])}</td><td>${side(x.to[i], x.toRoute[i])}</td><td>${transferLabel(i)}</td></tr>`;
            }).join('')}</tbody></table></div>` : ''}</div>` : ''}
        </div>
        <div class="card">
          <div class="card-head"><h2>Departures on ${esc(fmtDate(state.date))}</h2><span class="muted">${fmtN(deps.length)}</span></div>
          <div class="table-wrap tall"><table class="data">
            <thead><tr><th class="num">Arr</th><th class="num">Dep</th><th>Route</th><th>Headsign</th>${many ? '<th>Stop</th>' : ''}<th>Trip</th></tr></thead>
            <tbody>${deps.slice(0, limit).map((x) => {
              const p = m.patterns[m.tripPattern[x.t]];
              const head = m.text.str(x.pass.headsign || m.trips.headsign[x.t]) || stopName(p.stops[p.stops.length - 1]);
              const at = m.stops[x.pass.stop];
              const cls = x.pass.est || x.pass.approx ? 'est' : '';
              return `<tr class="clickable" data-href="${esc(tripHref(x.t))}"><td class="num mono muted ${cls}">${T(x.arr)}</td><td class="num mono ${cls}">${x.last ? '' : T(x.dep)}</td>
                <td>${badge(m.routes[p.route])}</td><td class="wrap">${esc(head)}${x.last ? ' <span class="tag">ends</span>' : x.k === 0 ? ' <span class="tag">starts</span>' : ''}${!x.last && x.pass.pickup === 1 ? ' <span class="tag">no boarding</span>' : ''}</td>${many ? `<td class="mono">${esc(at.platform || at.code || at.id)}</td>` : ''}
                <td class="mono muted">${esc(shorten(m.text.str(m.trips.name[x.t]) || m.tripIds.str(x.t)))}</td></tr>`;
            }).join('') || `<tr><td colspan="6" class="muted">No trips call here on this date.</td></tr>`}</tbody>
          </table></div>
          ${pager(deps.length, limit)}
        </div>
      </div>`;
    bindRowLinks(el);
    bindPager(el, limit);

    const map = makeMap($('#s-map', el));
    const b = new Bounds();
    for (const x of [...siblings, ...fam.slice(1), s]) {
      if (x.lat === null) {
        continue;
      }
      L.circleMarker([x.lat, x.lon], { radius: x === s ? 8 : 5, color: x === s ? '#080808' : '#555', weight: x === s ? 3 : 2, fillColor: x === s ? '#ffff00' : '#fff', fillOpacity: 1 })
        .bindPopup(() => stopPopup(x)).bindTooltip(esc((x.platform ? x.platform + ' · ' : '') + x.name)).addTo(map);
      b.add([[x.lat, x.lon]]);
    }
    b.fit(map);
  }

  const shorten = (v) => (v.length > 18 ? '…' + v.slice(-17) : v);

  // ---------- network map ----------

  function viewMap(el, _, q) {
    const m = state.m;
    const lines = q.get('lines') !== '0';
    const filtered = !!(q.get('mode') || q.get('agency'));
    const routes = filterRoutes(q);
    el.innerHTML = `
      <div class="controls">
        <label><input type="checkbox" id="show-lines" ${lines ? 'checked' : ''}> draw routes</label>
        ${agencySelect(q)}
        ${chips('mode', [...byMode(m.routes).keys()].map((k) => [k, GT.MODES[k].label]), q.get('mode') || '')}
        <span class="muted small">The busiest pattern of each route per direction.</span>
      </div>
      <div class="map tall" id="net-map"></div>`;
    $('#show-lines', el).addEventListener('change', (e) => setQuery({ lines: e.target.checked ? null : '0' }));
    bindRouteFilters(el);

    const map = makeMap($('#net-map', el));
    const b = new Bounds();
    const renderer = L.canvas({ padding: 0.3 });
    if (lines) {
      const drawn = new Set();
      for (const r of routes) {
        const dirs = new Set();
        for (const p of r.patterns) {
          if (dirs.has(p.dir)) {
            continue;
          }
          dirs.add(p.dir);
          const shape = m.trips.shape[p.trips[0]];
          const key = shape + ':' + r.lineColor;
          if (shape >= 0 && drawn.has(key)) {
            continue;
          }
          drawn.add(key);
          const path = simplify(GT.tripPath(m, p.trips[0]).coords);
          if (path.length > 1) {
            L.polyline(path, { renderer, color: r.lineColor, weight: 2.5, opacity: 0.6 })
              .bindTooltip(esc((r.short + ' ' + r.long).trim()), { sticky: true })
              .on('click', () => (location.hash = '#/route/' + enc(r.id) + '?p=' + p.no))
              .addTo(map);
          }
        }
      }
    }
    const pts = [];
    let show = null;
    if (filtered) {
      show = new Set();
      routes.forEach((r) => r.patterns.forEach((p) => p.stops.forEach((s) => show.add(s))));
    }
    for (const s of m.stops) {
      if (s.lat === null || s.type !== 0 || (show && !show.has(s.i))) {
        continue;
      }
      L.circleMarker([s.lat, s.lon], { renderer, radius: 2.5, color: '#444', weight: 1, fillColor: '#fff', fillOpacity: 1 }).bindPopup(() => stopPopup(s)).addTo(map);
      pts.push([s.lat, s.lon]);
    }
    // Leave the few stops far away (international trains) out of the first view.
    const mid = (k) => {
      const v = pts.map((x) => x[k]).sort((x, y) => x - y);
      const lo = v[Math.floor(v.length * 0.01)];
      const hi = v[Math.ceil(v.length * 0.99) - 1];
      const pad = (hi - lo) * 0.1;
      return (x) => x[k] >= lo - pad && x[k] <= hi + pad;
    };
    if (pts.length > 500) {
      const [inLat, inLon] = [mid(0), mid(1)];
      b.add(pts.filter((x) => inLat(x) && inLon(x)));
    } else {
      b.add(pts);
    }
    b.fit(map);
  }

  // Drop points that lie within about 10 m of the line.
  function simplify(coords) {
    if (coords.length < 50) {
      return coords;
    }
    const k = Math.cos((coords[0][0] * Math.PI) / 180);
    return L.LineUtil.simplify(coords.map(([la, lo]) => L.point(lo * k, la)), 0.0001).map((p) => [p.y, p.x / k]);
  }

  // ---------- raw files ----------

  // Columns whose values link to a page.
  const LINKS = {
    route_id: 'route', from_route_id: 'route', to_route_id: 'route',
    trip_id: 'trip', from_trip_id: 'trip', to_trip_id: 'trip',
    stop_id: 'stop', parent_station: 'stop', from_stop_id: 'stop', to_stop_id: 'stop',
    service_id: 'service',
  };

  function viewFiles(el, args, q) {
    const m = state.m;
    const name = args[0] || (m.files.find((f) => f.name === 'routes.txt') || m.files[0]).name;
    const f = m.files.find((x) => x.name === name);
    const side = `<div class="card"><div class="table-list">${m.files.map((x) => `<a href="#/files/${enc(x.name)}" class="${x === f ? 'active' : ''}"><span>${esc(x.name)}</span><span class="n">${x.header.length ? fmtN(x.rows) : ''}</span></a>`).join('')}</div></div>`;
    if (!f) {
      el.innerHTML = `<div class="tables-layout">${side}<div class="empty-note">${esc(name)} is not in this feed.</div></div>`;
      return;
    }
    const spec = GT.SCHEMA[name];
    const text = q.get('q') || '';
    const col = q.get('c') || '';
    const value = q.get('v') || '';
    const limit = +(q.get('n') || 200);
    el.innerHTML = `
      <div class="tables-layout">${side}
        <div style="min-width:0">
          <div class="page-head"><h1>${esc(name)}</h1><span class="sub">${esc(spec ? spec.title : 'not in the GTFS reference')} · ${f.header.length ? fmtN(f.rows) + ' records · ' : ''}${esc(fmtBytes(f.rawSize))}${f.bom ? ' · BOM' : ''}</span></div>
          ${name.endsWith('.txt') ? `<div class="controls">
            <input class="search" id="q" placeholder="Search in the records" value="${esc(text)}">
            ${col ? `<button class="chip on" id="clear" title="Remove this filter">${esc(col)} = ${esc(value)} ✕</button>` : ''}
            <span class="muted small" id="found">Reading…</span>
          </div>` : ''}
          <div id="rows"></div>
        </div>
      </div>`;

    const ctl = (state.abort = new AbortController());
    const box = $('#rows', el);
    const fail = (e) => {
      if (!ctl.signal.aborted) {
        console.error(e);
        box.innerHTML = `<div class="error">${esc('Could not read ' + name + ': ' + e.message)}</div>`;
      }
    };
    if (!name.endsWith('.txt')) {
      f.open(() => {}).then((s) => new Response(s).text()).then((t) => {
        if (!ctl.signal.aborted) {
          box.innerHTML = `<div class="table-wrap tall"><pre class="mono" style="margin:0;padding:12px">${esc(t.slice(0, 200000))}${t.length > 200000 ? '\n…' : ''}</pre></div>`;
        }
      }).catch(fail);
      return;
    }

    bindSearch($('#q', el), (v) => setQuery({ q: v, n: null }));
    if (col) {
      $('#clear', el).addEventListener('click', () => setQuery({ c: null, v: null, n: null }));
    }
    const together = !text && ((name === 'stop_times.txt' && col === 'trip_id' && !m.st.perm) || (name === 'shapes.txt' && col === 'shape_id' && !m.sh.perm));
    GT.findRows(f, {
      text, col, value, limit, together, signal: ctl.signal,
      onProgress: (read) => {
        if (!ctl.signal.aborted && (text || col)) {
          $('#found', el).textContent = 'Searching… ' + Math.round((read / Math.max(1, f.size)) * 100) + '%';
        }
      },
    }).then((r) => {
      if (ctl.signal.aborted) {
        return;
      }
      $('#found', el).textContent = r.more ? `First ${fmtN(r.rows.length)}${text || col ? ' matches' : ' of ' + fmtN(f.rows)}` : `${fmtN(r.rows.length)} ${text || col ? 'matching' : 'records'}`;
      const cell = (h, v) => {
        const page = LINKS[h];
        if (page && v) {
          return `<a href="#/${page}/${enc(v)}">${esc(v)}</a>`;
        }
        return /^https?:\/\//.test(v || '') ? extLink(v) : esc(v);
      };
      box.innerHTML = `<div class="table-wrap tall"><table class="data">
        <thead><tr><th class="num">#</th>${r.header.map((h) => {
          const d = GT.fieldDesc(name, h);
          return `<th>${esc(h)}${d ? `<span class="desc-dot" data-tip="${esc(d)}">ⓘ</span>` : ''}</th>`;
        }).join('')}</tr></thead>
        <tbody>${r.rows.map((x) => `<tr><td class="num muted">${fmtN(x.n)}</td>${r.header.map((h, i) => `<td class="mono">${cell(h, x.values[i])}</td>`).join('')}${x.values.length > r.header.length ? `<td class="mono"><span class="tag error">+${x.values.length - r.header.length}</span> ${esc(x.values.slice(r.header.length).join(','))}</td>` : ''}</tr>`).join('') || `<tr><td class="muted" colspan="${r.header.length + 1}">No records${text || col ? ' match' : ''}.</td></tr>`}</tbody>
      </table></div>${r.more ? '<div class="pager"><button class="btn" id="more">Show more</button></div>' : ''}`;
      bindPager(box, limit);
    }).catch(fail);
  }

  initLanding();
})();
