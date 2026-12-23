// Reads the files of a feed into compact tables and builds the indexes the views need.
// trips, stop_times and shapes go into typed arrays; the small files become plain objects.
(function (root) {
  const GT = root.GT || (root.GT = {});
  const DAY = 86400000;

  // ---------- dates and times ----------

  GT.dayIso = (d) => new Date(d * DAY).toISOString().slice(0, 10);
  GT.isoDay = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY);
  // 0 = Monday
  GT.weekday = (d) => (((d + 3) % 7) + 7) % 7;

  // "20261224" -> day number, NaN when it is not a date.
  function parseDate(v) {
    const m = /^(\d{4})(\d\d)(\d\d)$/.exec(v);
    if (!m) {
      return NaN;
    }
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const d = new Date(t);
    if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
      return NaN;
    }
    return t / DAY;
  }

  GT.fmtTime = function (sec, withSeconds) {
    if (sec < 0) {
      return '';
    }
    const p = (n) => String(n).padStart(2, '0');
    return p(Math.floor(sec / 3600)) + ':' + p(Math.floor((sec % 3600) / 60)) + (withSeconds ? ':' + p(Math.floor(sec % 60)) : '');
  };

  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  // Seven booleans, Monday first -> "Mon–Fri", "Sat, Sun", "Daily"
  GT.daysLabel = function (on) {
    const out = [];
    for (let i = 0; i < 7; i++) {
      if (!on[i]) {
        continue;
      }
      let k = i;
      while (k < 6 && on[k + 1]) {
        k++;
      }
      if (k - i === 6) {
        return 'Daily';
      }
      if (k - i >= 2) {
        out.push(DOW[i] + '–' + DOW[k]);
        i = k;
      } else {
        out.push(DOW[i]);
      }
    }
    return out.join(', ');
  };

  // ---------- big tables ----------

  const SHIFT = 20;
  const SIZE = 1 << SHIFT;
  const MASK = SIZE - 1;

  // A column of a table with tens of millions of rows, in blocks of about a million. A sparse column
  // only gets a block once a value other than `empty` is written to it.
  class Col {
    constructor(Type, empty, sparse) {
      this.Type = Type;
      this.empty = empty;
      this.sparse = !!sparse;
      this.blocks = [];
    }
    set(i, v) {
      const b = i >> SHIFT;
      let a = this.blocks[b];
      if (!a) {
        if (this.sparse && (v === this.empty || (v !== v && this.empty !== this.empty))) {
          return;
        }
        a = this.blocks[b] = new this.Type(SIZE);
        if (this.empty !== 0) {
          a.fill(this.empty);
        }
      }
      a[i & MASK] = v;
    }
    get(i) {
      const a = this.blocks[i >> SHIFT];
      return a ? a[i & MASK] : this.empty;
    }
    // Cut the last block to size.
    trim(n) {
      const last = this.blocks.length - 1;
      if (last >= 0 && this.blocks[last] && n > last * SIZE) {
        this.blocks[last] = this.blocks[last].slice(0, n - last * SIZE);
      }
    }
  }

  // Typed array that grows on push.
  class Vec {
    constructor(Type) {
      this.a = new Type(1024);
      this.n = 0;
    }
    push(v) {
      if (this.n === this.a.length) {
        this.a = GT.grow(this.a, this.n * 2);
      }
      this.a[this.n++] = v;
    }
    done() {
      return this.a.slice(0, this.n);
    }
  }

  // Rows that belong to a group (stop times of a trip, points of a shape) and have an order in it.
  // Most feeds list groups together and in order; then row k of group g is simply start[g] + k.
  // Otherwise finish() builds a permutation.
  class Grouped {
    constructor() {
      this.n = 0;
      this.seq = new Col(Int32Array, 0);
      this.runG = new Vec(Int32Array);
      this.runAt = new Vec(Int32Array);
      this.last = -1;
      this.lastSeq = 0;
      this.sorted = true;
      this.perm = null;
    }
    // Returns the row number to write the other columns at.
    add(g, seq) {
      const i = this.n++;
      if (g !== this.last) {
        this.runG.push(g);
        this.runAt.push(i);
        this.last = g;
      } else if (seq <= this.lastSeq) {
        this.sorted = false;
      }
      this.lastSeq = seq;
      this.seq.set(i, seq);
      return i;
    }
    finish(groups) {
      const start = new Int32Array(groups);
      const count = new Int32Array(groups);
      const G = this.runG.done();
      const A = this.runAt.done();
      let single = true;
      for (let r = 0; r < G.length; r++) {
        const len = (r + 1 < A.length ? A[r + 1] : this.n) - A[r];
        if (count[G[r]]) {
          single = false;
        } else {
          start[G[r]] = A[r];
        }
        count[G[r]] += len;
      }
      this.dups = []; // [group, seq] with the same sequence number twice
      if (!single || !this.sorted) {
        const perm = new Int32Array(this.n);
        let o = 0;
        for (let g = 0; g < groups; g++) {
          start[g] = o;
          o += count[g];
        }
        const at = start.slice();
        for (let r = 0; r < G.length; r++) {
          const end = r + 1 < A.length ? A[r + 1] : this.n;
          for (let i = A[r]; i < end; i++) {
            perm[at[G[r]]++] = i;
          }
        }
        for (let g = 0; g < groups; g++) {
          const s = start[g];
          const e = s + count[g];
          let ok = true;
          for (let k = s + 1; k < e; k++) {
            if (this.seq.get(perm[k]) <= this.seq.get(perm[k - 1])) {
              ok = false;
              break;
            }
          }
          if (ok) {
            continue;
          }
          const rows = Array.from(perm.subarray(s, e)).sort((a, b) => this.seq.get(a) - this.seq.get(b) || a - b);
          perm.set(rows, s);
          for (let k = 1; k < rows.length; k++) {
            if (this.seq.get(rows[k]) === this.seq.get(rows[k - 1])) {
              this.dups.push([g, this.seq.get(rows[k])]);
            }
          }
        }
        this.perm = perm;
      }
      this.start = start;
      this.count = count;
      this.seq.trim(this.n);
      this.runG = this.runAt = null;
    }
    row(g, k) {
      const i = this.start[g] + k;
      return this.perm ? this.perm[i] : i;
    }
  }

  // ---------- reading ----------

  // Collects problems by kind, with a few examples each.
  class Issues {
    constructor() {
      this.map = new Map();
    }
    // example: text, or {text, href}
    add(severity, title, example, n) {
      let i = this.map.get(title);
      if (!i) {
        this.map.set(title, (i = { severity, title, count: 0, examples: [] }));
      }
      i.count += n === undefined ? 1 : n;
      if (example !== undefined && i.examples.length < 20) {
        i.examples.push(typeof example === 'string' ? { text: example } : example);
      }
    }
    list() {
      const rank = { error: 0, warn: 1, info: 2 };
      return [...this.map.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || b.count - a.count);
    }
  }

  const enc = encodeURIComponent;
  const exRoute = (id, text) => ({ text: text || id, href: '#/route/' + enc(id) });
  const exTrip = (id, text) => ({ text: text || id, href: '#/trip/' + enc(id) });
  const exStop = (id, text) => ({ text: text || id, href: '#/stop/' + enc(id) });

  // Order matters: ids are looked up in files read earlier.
  const ORDER = ['agency.txt', 'feed_info.txt', 'stops.txt', 'routes.txt', 'calendar.txt', 'calendar_dates.txt', 'trips.txt', 'stop_times.txt', 'shapes.txt', 'frequencies.txt', 'transfers.txt'];
  GT.orderFiles = function (files) {
    const rank = (f) => {
      const i = ORDER.indexOf(f.name);
      return i < 0 ? ORDER.length : i;
    };
    return files.slice().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  };

  // Files read into plain objects, one per row.
  const SMALL = new Set(['agency.txt', 'feed_info.txt', 'stops.txt', 'routes.txt', 'calendar.txt', 'frequencies.txt']);

  class Loader {
    constructor() {
      this.issues = new Issues();
      this.files = [];
      this.rows = {};
      this.stopIds = new GT.ByteIndex();
      this.routeIds = new GT.ByteIndex();
      this.serviceIds = new GT.ByteIndex();
      this.tripIds = new GT.ByteIndex();
      this.shapeIds = new GT.ByteIndex();
      this.text = new GT.ByteIndex(); // headsigns, short names, blocks
      this.text.add(new Uint8Array(0), 0, 0); // 0 = empty
      this.trips = {
        route: new Vec(Int32Array), service: new Vec(Int32Array), shape: new Vec(Int32Array), headsign: new Vec(Int32Array),
        name: new Vec(Int32Array), block: new Vec(Int32Array), dir: new Vec(Int8Array), wheelchair: new Vec(Uint8Array), bikes: new Vec(Uint8Array),
      };
      this.st = new Grouped();
      Object.assign(this.st, {
        stop: new Col(Int32Array, -1), arr: new Col(Int32Array, -1), dep: new Col(Int32Array, -1),
        flags: new Col(Uint8Array, 0, true), headsign: new Col(Int32Array, 0, true), dist: new Col(Float32Array, NaN, true),
      });
      this.sh = new Grouped();
      // Positions in millionths of a degree (about 0.1 m).
      Object.assign(this.sh, { lat: new Col(Int32Array, 0), lon: new Col(Int32Array, 0) });
      this.dates = { service: new Vec(Int32Array), day: new Vec(Int32Array), type: new Vec(Uint8Array) };
      this.transfers = {
        from: new Vec(Int32Array), to: new Vec(Int32Array), fromTrip: new Vec(Int32Array), toTrip: new Vec(Int32Array),
        fromRoute: new Vec(Int32Array), toRoute: new Vec(Int32Array), type: new Vec(Uint8Array), min: new Vec(Int32Array),
      };
      this.flex = 0;
    }

    async read(file, opts) {
      const name = file.name;
      const info = { name, size: file.size, rawSize: file.rawSize, header: [], rows: 0, open: file.open };
      this.files.push(info);
      if (name.endsWith('.geojson')) {
        return info;
      }
      let onRow = null;
      let bad = 0;
      let badAt = 0;
      const record = (buf, n, S, E, Q) => {
        if (!onRow) {
          for (let i = 0; i < n; i++) {
            info.header.push(GT.str(buf, S[i], E[i], Q[i]));
          }
          onRow = this.reader(name, info.header);
          return;
        }
        info.rows++;
        if (n !== info.header.length) {
          bad++;
          badAt = badAt || info.rows + 1;
          // Fields missing at the end read as empty, not as those of the previous record.
          for (let i = n; i < info.header.length; i++) {
            S[i] = E[i] = Q[i] = 0;
          }
        }
        onRow(buf, S, E, Q, info.rows);
      };
      const r = await GT.scanFile(file, record, { onProgress: opts && opts.onProgress && ((read, raw) => opts.onProgress(read, raw, info.rows)) });
      info.rawSize = r.raw;
      info.bom = r.bom;
      if (bad) {
        this.issues.add('error', name + ': records with another number of fields than the header', 'first at record ' + badAt, bad);
      }
      const spec = GT.SCHEMA[name];
      if (spec) {
        const missing = info.header.length ? spec.required.filter((c) => !info.header.includes(c)) : [];
        if (missing.length) {
          this.issues.add('error', name + ': required columns missing', missing.join(', '), missing.length);
        }
      }
      const seen = new Set();
      for (const h of info.header) {
        if (seen.has(h)) {
          this.issues.add('error', name + ': column listed twice', h);
        }
        seen.add(h);
      }
      return info;
    }

    // Returns the function that handles one record of a file.
    reader(name, header) {
      const col = (c) => header.indexOf(c);
      const issues = this.issues;
      const id = (index, buf, S, E, Q, c, add) => {
        if (c < 0) {
          return -1;
        }
        const p = GT.span(buf, S[c], E[c], Q[c]);
        if (p.s >= p.e) {
          return -1;
        }
        return add ? index.add(p.buf, p.s, p.e) : index.find(p.buf, p.s, p.e);
      };
      const val = (buf, S, E, Q, c) => (c < 0 ? '' : GT.str(buf, S[c], E[c], Q[c]));
      const small = (buf, S, E, c) => {
        const v = c < 0 ? 0 : GT.parseNum(buf, S[c], E[c]);
        return v >= 0 && v < 256 ? v : 0;
      };

      if (SMALL.has(name)) {
        const rows = (this.rows[name] = []);
        const index = { 'stops.txt': [this.stopIds, 'stop_id'], 'routes.txt': [this.routeIds, 'route_id'] }[name];
        return (buf, S, E, Q, rec) => {
          if (index) {
            const c = col(index[1]);
            const i = id(index[0], buf, S, E, Q, c, true);
            if (i < 0) {
              issues.add('error', name + ': ' + index[1] + ' is empty', 'record ' + (rec + 1));
              return;
            }
            if (!index[0].added) {
              issues.add('error', name + ': ' + index[1] + ' used more than once', index[0].str(i));
              return;
            }
          }
          const o = {};
          for (let i = 0; i < header.length; i++) {
            const v = GT.str(buf, S[i], E[i], Q[i]);
            if (v) {
              o[header[i]] = v;
            }
          }
          rows.push(o);
        };
      }

      if (name === 'calendar_dates.txt') {
        const [cs, cd, ct] = ['service_id', 'date', 'exception_type'].map(col);
        const d = this.dates;
        let lastText = '';
        let lastDay = NaN;
        return (buf, S, E, Q) => {
          const s = id(this.serviceIds, buf, S, E, Q, cs, true);
          const text = val(buf, S, E, Q, cd);
          if (text !== lastText) {
            lastText = text;
            lastDay = parseDate(text);
          }
          const type = small(buf, S, E, ct);
          if (lastDay !== lastDay || s < 0 || (type !== 1 && type !== 2)) {
            issues.add('error', 'calendar_dates.txt: records without a valid service, date or exception_type', this.serviceIds.str(s) + ' ' + text);
            return;
          }
          d.service.push(s);
          d.day.push(lastDay);
          d.type.push(type);
        };
      }

      if (name === 'trips.txt') {
        const c = {};
        for (const h of ['trip_id', 'route_id', 'service_id', 'shape_id', 'trip_headsign', 'trip_short_name', 'block_id', 'direction_id', 'wheelchair_accessible', 'bikes_allowed']) {
          c[h] = col(h);
        }
        const t = this.trips;
        return (buf, S, E, Q, rec) => {
          const i = id(this.tripIds, buf, S, E, Q, c.trip_id, true);
          if (i < 0) {
            issues.add('error', 'trips.txt: trip_id is empty', 'record ' + (rec + 1));
            return;
          }
          if (!this.tripIds.added) {
            issues.add('error', 'trips.txt: trip_id used more than once', exTrip(this.tripIds.str(i)));
            return;
          }
          const route = id(this.routeIds, buf, S, E, Q, c.route_id);
          if (route < 0) {
            issues.add('error', 'Trips with a route that is not in routes.txt', this.tripIds.str(i) + ' → ' + (val(buf, S, E, Q, c.route_id) || 'empty'));
          }
          t.route.push(route);
          t.service.push(id(this.serviceIds, buf, S, E, Q, c.service_id, true));
          t.shape.push(id(this.shapeIds, buf, S, E, Q, c.shape_id, true));
          t.headsign.push(Math.max(0, id(this.text, buf, S, E, Q, c.trip_headsign, true)));
          t.name.push(Math.max(0, id(this.text, buf, S, E, Q, c.trip_short_name, true)));
          t.block.push(Math.max(0, id(this.text, buf, S, E, Q, c.block_id, true)));
          const dir = c.direction_id < 0 ? NaN : GT.parseNum(buf, S[c.direction_id], E[c.direction_id]);
          t.dir.push(dir === 0 || dir === 1 ? dir : -1);
          t.wheelchair.push(small(buf, S, E, c.wheelchair_accessible));
          t.bikes.push(small(buf, S, E, c.bikes_allowed));
        };
      }

      if (name === 'stop_times.txt') {
        const [cTrip, cStop, cArr, cDep, cSeq, cPick, cDrop, cHead, cTp, cDist, cWin] =
          ['trip_id', 'stop_id', 'arrival_time', 'departure_time', 'stop_sequence', 'pickup_type', 'drop_off_type', 'stop_headsign', 'timepoint', 'shape_dist_traveled', 'start_pickup_drop_off_window'].map(col);
        const st = this.st;
        const trips = this.tripIds;
        let trip = -1;
        return (buf, S, E, Q) => {
          // Consecutive records nearly always belong to the same trip.
          if (trip < 0 || cTrip < 0 || !trips.is(trip, buf, S[cTrip], E[cTrip])) {
            trip = id(trips, buf, S, E, Q, cTrip);
            if (trip < 0) {
              issues.add('error', 'Stop times with a trip that is not in trips.txt', val(buf, S, E, Q, cTrip) || 'empty');
              return;
            }
          }
          const seq = cSeq < 0 ? st.n : GT.parseNum(buf, S[cSeq], E[cSeq]);
          if (!(seq >= 0)) {
            issues.add('error', 'Stop times without a valid stop_sequence', exTrip(trips.str(trip)));
            return;
          }
          const i = st.add(trip, seq);
          const stop = id(this.stopIds, buf, S, E, Q, cStop);
          if (stop < 0) {
            const text = val(buf, S, E, Q, cStop);
            if (text) {
              issues.add('error', 'Stop times with a stop that is not in stops.txt', exTrip(trips.str(trip), 'trip ' + trips.str(trip) + ' → stop ' + text));
            } else {
              this.flex++;
            }
          }
          st.stop.set(i, stop);
          let arr = cArr < 0 ? -1 : GT.parseTime(buf, S[cArr], E[cArr]);
          let dep = cDep < 0 ? -1 : GT.parseTime(buf, S[cDep], E[cDep]);
          if (arr === -2 || dep === -2) {
            issues.add('error', 'Stop times with an invalid time', exTrip(trips.str(trip), 'trip ' + trips.str(trip) + ': ' + val(buf, S, E, Q, arr === -2 ? cArr : cDep)));
            arr = Math.max(-1, arr);
            dep = Math.max(-1, dep);
          }
          st.arr.set(i, arr);
          st.dep.set(i, dep);
          // Bits: 0-1 pickup, 2-3 drop off, 4 approximate time, 5 on-demand window.
          let flags = (small(buf, S, E, cPick) & 3) | ((small(buf, S, E, cDrop) & 3) << 2);
          if (cTp >= 0 && GT.parseNum(buf, S[cTp], E[cTp]) === 0) {
            flags |= 16;
          }
          if (cWin >= 0 && E[cWin] > S[cWin]) {
            flags |= 32;
          }
          st.flags.set(i, flags);
          if (cHead >= 0 && E[cHead] > S[cHead]) {
            st.headsign.set(i, Math.max(0, id(this.text, buf, S, E, Q, cHead, true)));
          }
          if (cDist >= 0) {
            st.dist.set(i, GT.parseNum(buf, S[cDist], E[cDist]));
          }
        };
      }

      if (name === 'shapes.txt') {
        const [cId, cLat, cLon, cSeq] = ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'].map(col);
        const sh = this.sh;
        const ids = this.shapeIds;
        let shape = -1;
        return (buf, S, E, Q) => {
          if (shape < 0 || cId < 0 || !ids.is(shape, buf, S[cId], E[cId])) {
            shape = id(ids, buf, S, E, Q, cId, true);
          }
          const lat = cLat < 0 ? NaN : GT.parseNum(buf, S[cLat], E[cLat]);
          const lon = cLon < 0 ? NaN : GT.parseNum(buf, S[cLon], E[cLon]);
          if (shape < 0 || !validPos(lat, lon)) {
            issues.add('error', 'shapes.txt: points without a valid shape_id or position', ids.str(shape));
            return;
          }
          const i = sh.add(shape, cSeq < 0 ? sh.n : GT.parseNum(buf, S[cSeq], E[cSeq]) || 0);
          sh.lat.set(i, Math.round(lat * 1e6));
          sh.lon.set(i, Math.round(lon * 1e6));
        };
      }

      if (name === 'transfers.txt') {
        const c = ['from_stop_id', 'to_stop_id', 'from_trip_id', 'to_trip_id', 'from_route_id', 'to_route_id', 'transfer_type', 'min_transfer_time'].map(col);
        const x = this.transfers;
        const targets = [[x.from, this.stopIds], [x.to, this.stopIds], [x.fromTrip, this.tripIds], [x.toTrip, this.tripIds], [x.fromRoute, this.routeIds], [x.toRoute, this.routeIds]];
        return (buf, S, E, Q) => {
          for (let k = 0; k < 6; k++) {
            const i = id(targets[k][1], buf, S, E, Q, c[k]);
            if (i < 0 && c[k] >= 0 && E[c[k]] > S[c[k]]) {
              issues.add('error', 'Transfers with a stop, trip or route that is not in the feed', header[c[k]] + ' ' + val(buf, S, E, Q, c[k]));
            }
            targets[k][0].push(i);
          }
          x.type.push(small(buf, S, E, c[6]));
          const min = c[7] < 0 ? NaN : GT.parseNum(buf, S[c[7]], E[c[7]]);
          x.min.push(min >= 0 ? min : -1);
        };
      }

      // Other files are only counted; the Files page reads them from the source.
      return () => {};
    }
  }
  GT.Loader = Loader;

  function validPos(lat, lon) {
    return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  // ---------- model ----------

  const HEX = /^[0-9a-f]{6}$/i;

  function luminance(hex) {
    const c = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    const x = luminance(a);
    const y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  GT.build = function (ld, source) {
    const issues = ld.issues;
    const m = {
      source, files: ld.files, stopIds: ld.stopIds, routeIds: ld.routeIds, serviceIds: ld.serviceIds, tripIds: ld.tripIds,
      shapeIds: ld.shapeIds, text: ld.text, st: ld.st, sh: ld.sh, nT: ld.tripIds.n, feedInfo: ld.rows['feed_info.txt'] || [],
    };
    const has = (n) => ld.files.some((f) => f.name === n);
    for (const n of ['agency.txt', 'routes.txt', 'trips.txt', 'stop_times.txt']) {
      if (!has(n)) {
        issues.add('error', 'Required file missing: ' + n);
      }
    }
    if (!has('stops.txt') && !has('locations.geojson')) {
      issues.add('error', 'Required file missing: stops.txt');
    }
    if (!has('calendar.txt') && !has('calendar_dates.txt')) {
      issues.add('error', 'Neither calendar.txt nor calendar_dates.txt is present');
    }

    // Agencies. Without an agency_id there can be only one; it is stored under ''.
    m.agencies = new Map();
    for (const a of ld.rows['agency.txt'] || []) {
      const id = a.agency_id || '';
      if (m.agencies.has(id)) {
        issues.add('error', 'agency.txt: agency_id used more than once', id || 'empty');
        continue;
      }
      m.agencies.set(id, { id, name: a.agency_name || id, url: a.agency_url || '', tz: a.agency_timezone || '', lang: a.agency_lang || '', phone: a.agency_phone || '', routes: 0, trips: 0 });
    }
    if (new Set([...m.agencies.values()].map((a) => a.tz)).size > 1) {
      issues.add('error', 'Agencies with different time zones', [...m.agencies.values()].slice(0, 20).map((a) => a.name + ' ' + a.tz).join(', '));
    }
    const only = m.agencies.size === 1 ? [...m.agencies.values()][0] : null;

    // Stops
    m.stops = (ld.rows['stops.txt'] || []).map((s, i) => {
      const type = parseInt(s.location_type, 10) || 0;
      const lat = parseFloat(s.stop_lat);
      const lon = parseFloat(s.stop_lon);
      const ok = validPos(lat, lon) && !(lat === 0 && lon === 0);
      return {
        i, id: s.stop_id, code: s.stop_code || '', name: s.stop_name || '', desc: s.stop_desc || '', type, lat: ok ? lat : null, lon: ok ? lon : null,
        zone: s.zone_id || '', url: s.stop_url || '', tz: s.stop_timezone || '', wheelchair: parseInt(s.wheelchair_boarding, 10) || 0,
        platform: s.platform_code || '', parentId: s.parent_station || '', parent: null, children: [],
      };
    });
    const stopOf = (id) => {
      const i = m.stopIds.get(id);
      return i < 0 ? null : m.stops[i];
    };
    for (const s of m.stops) {
      if (s.parentId) {
        s.parent = stopOf(s.parentId);
        if (!s.parent) {
          issues.add('error', 'Stops with a parent_station that is not in stops.txt', exStop(s.id, s.id + ' → ' + s.parentId));
        } else if (s.parent === s) {
          issues.add('error', 'Stops that are their own parent_station', exStop(s.id));
          s.parent = null;
        } else {
          s.parent.children.push(s);
          if (s.parent.type !== (s.type === 4 ? 0 : 1)) {
            issues.add('error', 'Stops with a parent_station of the wrong location_type', exStop(s.id, s.id + ' → ' + s.parentId));
          }
        }
      } else if (s.type >= 2) {
        issues.add('error', 'Entrances, nodes and boarding areas without a parent_station', exStop(s.id));
      }
      if (!s.name && s.type < 3) {
        issues.add('warn', 'Stops without a name', exStop(s.id));
        s.name = s.parent && s.parent.name ? s.parent.name : s.id;
      }
      if (s.lat === null && s.type < 3) {
        issues.add('warn', 'Stops without a valid position', exStop(s.id, s.id + ' ' + s.name));
      }
    }

    // Routes
    m.routes = (ld.rows['routes.txt'] || []).map((r, i) => {
      const t = GT.routeType(r.route_type || '');
      if (!t.known) {
        issues.add('warn', 'Routes with an unknown route_type', exRoute(r.route_id, r.route_id + ': ' + (r.route_type || 'empty')));
      }
      const given = HEX.test(r.route_color || '');
      if (r.route_color && !given) {
        issues.add('error', 'Routes with an invalid route_color', exRoute(r.route_id, r.route_id + ': ' + r.route_color));
      }
      // Routes without a colour get that of their mode.
      const color = given ? '#' + r.route_color : GT.MODES[t.mode].color;
      let textColor;
      if (given && HEX.test(r.route_text_color || '')) {
        textColor = '#' + r.route_text_color;
        if (contrast(color, textColor) < 2) {
          issues.add('info', 'Routes with text that is hard to read on their colour', exRoute(r.route_id, r.route_id + ' ' + (r.route_short_name || '') + ': #' + r.route_text_color + ' on ' + color));
        }
      } else {
        textColor = contrast(color, '#ffffff') >= 3 ? '#ffffff' : '#1c1c1a';
      }
      const short = r.route_short_name || '';
      const long = r.route_long_name || r.route_desc || '';
      if (!short && !r.route_long_name) {
        issues.add('error', 'Routes without a short or long name', exRoute(r.route_id));
      }
      const agency = m.agencies.get(r.agency_id || '') || (r.agency_id ? null : only);
      if (!agency && m.agencies.size) {
        issues.add('error', 'Routes with an agency that is not in agency.txt', exRoute(r.route_id, r.route_id + ' → ' + (r.agency_id || 'empty')));
      }
      if (agency) {
        agency.routes++;
      }
      return {
        i, id: r.route_id, short, long, label: short || (long.length > 22 ? long.slice(0, 21) + '…' : long) || r.route_id, desc: r.route_desc || '', mode: t.mode,
        typeCode: r.route_type || '', typeLabel: t.label, agency, url: r.route_url || '', color, textColor,
        // White and very light colours disappear on the map.
        lineColor: luminance(color) > 0.8 ? '#555555' : color,
        order: r.route_sort_order ? +r.route_sort_order : Infinity, patterns: [], trips: 0,
      };
    });

    // Trips
    m.trips = {};
    for (const k of Object.keys(ld.trips)) {
      m.trips[k] = ld.trips[k].done();
    }
    ld.trips = null;

    buildCalendar(m, ld);
    ld.st.finish(m.nT);
    ld.sh.finish(m.shapeIds.n);
    ld.sh.seq = null; // only needed for sorting
    buildPatterns(m);
    buildFrequencies(m, ld);
    m.transfers = { n: ld.transfers.type.n };
    for (const k of Object.keys(ld.transfers)) {
      m.transfers[k] = ld.transfers[k].done();
    }
    countDays(m);
    check(m, ld);
    m.issues = issues.list();
    return m;
  };

  // One bit per service and day, from calendar.txt and calendar_dates.txt.
  function buildCalendar(m, ld) {
    const issues = ld.issues;
    const names = GT.SCHEMA['calendar.txt'].required.slice(1, 8);
    const cal = [];
    let d0 = Infinity;
    let d1 = -Infinity;
    const enc8 = new TextEncoder();
    const seen = new Set();
    for (const r of ld.rows['calendar.txt'] || []) {
      const from = parseDate(r.start_date || '');
      const to = parseDate(r.end_date || '');
      if (!r.service_id || isNaN(from) || isNaN(to) || to < from) {
        issues.add('error', 'calendar.txt: records without a valid service or period', (r.service_id || 'empty') + ' ' + (r.start_date || '') + '–' + (r.end_date || ''));
        continue;
      }
      if (seen.has(r.service_id)) {
        issues.add('error', 'calendar.txt: service_id used more than once', r.service_id);
        continue;
      }
      seen.add(r.service_id);
      const b = enc8.encode(r.service_id);
      cal.push({ s: m.serviceIds.add(b, 0, b.length), on: names.map((n) => r[n] === '1'), from, to });
      d0 = Math.min(d0, from);
      d1 = Math.max(d1, to);
    }
    const D = { service: ld.dates.service.done(), day: ld.dates.day.done(), type: ld.dates.type.done() };
    for (let i = 0; i < D.day.length; i++) {
      if (D.type[i] === 1) {
        d0 = Math.min(d0, D.day[i]);
        d1 = Math.max(d1, D.day[i]);
      }
    }
    if (d0 > d1) {
      d0 = d1 = 0;
      m.noDates = true;
    }
    const nS = m.serviceIds.n;
    const words = Math.ceil((d1 - d0 + 1) / 32);
    const bits = new Uint32Array(nS * words);
    m.weekly = new Array(nS); // the calendar.txt record of a service
    for (const c of cal) {
      m.weekly[c.s] = c;
      for (let d = c.from; d <= c.to; d++) {
        if (c.on[GT.weekday(d)]) {
          bits[c.s * words + ((d - d0) >> 5)] |= 1 << ((d - d0) & 31);
        }
      }
    }
    m.exceptions = new Int32Array(nS);
    for (let i = 0; i < D.day.length; i++) {
      const d = D.day[i] - d0;
      m.exceptions[D.service[i]]++;
      if (d < 0 || d > d1 - d0) {
        continue;
      }
      const w = D.service[i] * words + (d >> 5);
      if (D.type[i] === 1) {
        bits[w] |= 1 << (d & 31);
      } else {
        bits[w] &= ~(1 << (d & 31));
      }
    }
    Object.assign(m, { d0, d1, words, bits });
    m.serviceDefined = new Uint8Array(nS);
    for (let s = 0; s < nS; s++) {
      m.serviceDefined[s] = m.weekly[s] || m.exceptions[s] ? 1 : 0;
    }
  }

  GT.runsOn = function (m, service, day) {
    const d = day - m.d0;
    if (service < 0 || d < 0 || day > m.d1) {
      return false;
    }
    return (m.bits[service * m.words + (d >> 5)] & (1 << (d & 31))) !== 0;
  };

  // Day numbers on which a service runs.
  GT.serviceDays = function (m, service) {
    const out = [];
    if (service < 0) {
      return out;
    }
    for (let w = 0; w < m.words; w++) {
      const v = m.bits[service * m.words + w];
      for (let b = 0; v && b < 32; b++) {
        if (v & (1 << b)) {
          out.push(m.d0 + w * 32 + b);
        }
      }
    }
    return out;
  };

  // Trips of a route in the same direction with the same stops form a pattern.
  function buildPatterns(m) {
    const { st, trips } = m;
    const byHash = new Map();
    const patterns = [];
    const tripPattern = new Int32Array(m.nT).fill(-1);
    for (let t = 0; t < m.nT; t++) {
      const n = st.count[t];
      if (!n || trips.route[t] < 0) {
        continue;
      }
      let h1 = (trips.route[t] * 4 + trips.dir[t] + 1) | 0;
      let h2 = n;
      for (let k = 0; k < n; k++) {
        const s = st.stop.get(st.row(t, k));
        h1 = Math.imul(h1 ^ s, 0x01000193) ^ (h1 >>> 13);
        h2 = Math.imul(h2 + s, 0x5bd1e995) ^ (h2 >>> 15);
      }
      const key = (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 2097151);
      let p = byHash.get(key);
      // Different stop lists with the same hash are chained.
      while (p) {
        if (p.route === trips.route[t] && p.dir === trips.dir[t] && p.stops.length === n) {
          let same = true;
          for (let k = 0; k < n; k++) {
            if (p.stops[k] !== st.stop.get(st.row(t, k))) {
              same = false;
              break;
            }
          }
          if (same) {
            break;
          }
        }
        p = p.next;
      }
      if (!p) {
        const stops = new Int32Array(n);
        for (let k = 0; k < n; k++) {
          stops[k] = st.stop.get(st.row(t, k));
        }
        p = { i: patterns.length, route: trips.route[t], dir: trips.dir[t], stops, n: 0, next: byHash.get(key) || null, no: 0 };
        byHash.set(key, p);
        patterns.push(p);
      }
      p.n++;
      tripPattern[t] = p.i;
    }
    // Trips per pattern.
    const start = new Int32Array(patterns.length + 1);
    for (const p of patterns) {
      start[p.i + 1] = start[p.i] + p.n;
      p.next = undefined;
    }
    const list = new Int32Array(start[patterns.length]);
    const at = start.slice();
    for (let t = 0; t < m.nT; t++) {
      if (tripPattern[t] >= 0) {
        list[at[tripPattern[t]]++] = t;
      }
    }
    for (const p of patterns) {
      p.trips = list.subarray(start[p.i], start[p.i + 1]);
      const r = m.routes[p.route];
      r.patterns.push(p);
      r.trips += p.n;
      if (r.agency) {
        r.agency.trips += p.n;
      }
    }
    // Number the patterns of a route, busiest first.
    for (const r of m.routes) {
      r.patterns.sort((a, b) => b.n - a.n || a.i - b.i);
      r.patterns.forEach((p, k) => (p.no = k + 1));
    }
    // Patterns per stop, each pattern once.
    const cnt = new Int32Array(m.stops.length + 1);
    const lastP = new Int32Array(m.stops.length).fill(-1);
    for (const p of patterns) {
      for (const s of p.stops) {
        if (s >= 0 && lastP[s] !== p.i) {
          lastP[s] = p.i;
          cnt[s + 1]++;
        }
      }
    }
    for (let s = 0; s < m.stops.length; s++) {
      cnt[s + 1] += cnt[s];
    }
    const sp = new Int32Array(cnt[m.stops.length]);
    const put = cnt.slice();
    lastP.fill(-1);
    for (const p of patterns) {
      for (const s of p.stops) {
        if (s >= 0 && lastP[s] !== p.i) {
          lastP[s] = p.i;
          sp[put[s]++] = p.i;
        }
      }
    }
    Object.assign(m, { patterns, tripPattern });
    m.patternsAt = (s) => sp.subarray(cnt[s], cnt[s + 1]);
  }

  function buildFrequencies(m, ld) {
    m.freq = new Map();
    for (const r of ld.rows['frequencies.txt'] || []) {
      const t = m.tripIds.get(r.trip_id || '');
      const time = (v) => {
        const b = new TextEncoder().encode(v || '');
        return GT.parseTime(b, 0, b.length);
      };
      const f = { start: time(r.start_time), end: time(r.end_time), headway: parseInt(r.headway_secs, 10), exact: r.exact_times === '1' };
      if (t < 0) {
        ld.issues.add('error', 'Frequencies with a trip that is not in trips.txt', r.trip_id || 'empty');
        continue;
      }
      if (f.start < 0 || f.end < f.start || !(f.headway > 0)) {
        ld.issues.add('error', 'Frequencies without a valid period or headway', exTrip(r.trip_id));
        continue;
      }
      if (!m.freq.has(t)) {
        m.freq.set(t, []);
      }
      m.freq.get(t).push(f);
    }
    for (const list of m.freq.values()) {
      list.sort((a, b) => a.start - b.start);
    }
  }

  // First known time of a trip; -1 without times.
  GT.tripStart = function (m, t) {
    for (let k = 0; k < m.st.count[t]; k++) {
      const i = m.st.row(t, k);
      const v = m.st.dep.get(i) >= 0 ? m.st.dep.get(i) : m.st.arr.get(i);
      if (v >= 0) {
        return v;
      }
    }
    return -1;
  };

  // Seconds to add to the times of a trip for each of its departures: [0], or one entry per departure
  // of a trip in frequencies.txt.
  const ONCE = [0];
  GT.shifts = function (m, t) {
    const fr = m.freq.size ? m.freq.get(t) : null;
    if (!fr) {
      return ONCE;
    }
    const first = Math.max(0, GT.tripStart(m, t));
    const out = [];
    for (const f of fr) {
      for (let s = f.start; s < f.end; s += f.headway) {
        out.push(s - first);
      }
    }
    return out;
  };

  // The stop times of a trip. Times left empty are interpolated and marked est.
  GT.passes = function (m, t) {
    const { st } = m;
    const out = [];
    for (let k = 0; k < st.count[t]; k++) {
      const i = st.row(t, k);
      const fl = st.flags.get(i);
      let arr = st.arr.get(i);
      let dep = st.dep.get(i);
      if (arr < 0) {
        arr = dep;
      }
      if (dep < 0) {
        dep = arr;
      }
      out.push({
        seq: st.seq.get(i), stop: st.stop.get(i), arr, dep, est: false, pickup: fl & 3, dropoff: (fl >> 2) & 3,
        approx: (fl & 16) !== 0, window: (fl & 32) !== 0, headsign: st.headsign.get(i), dist: st.dist.get(i),
      });
    }
    let prev = -1;
    for (let k = 0; k < out.length; k++) {
      if (out[k].arr < 0) {
        continue;
      }
      if (prev >= 0 && k - prev > 1) {
        const a = out[prev];
        const b = out[k];
        // By distance when the feed has it for all of these stops, else evenly per stop.
        let byDist = b.dist > a.dist;
        for (let x = prev + 1; x < k; x++) {
          byDist = byDist && out[x].dist >= a.dist && out[x].dist <= b.dist;
        }
        for (let x = prev + 1; x < k; x++) {
          const f = byDist ? (out[x].dist - a.dist) / (b.dist - a.dist) : (x - prev) / (k - prev);
          out[x].arr = out[x].dep = Math.round(a.dep + f * (b.arr - a.dep));
          out[x].est = true;
        }
      }
      prev = k;
    }
    return out;
  };

  // Trips on each day (a trip with frequencies counts once per departure).
  function countDays(m) {
    const n = m.d1 - m.d0 + 1;
    const perService = new Float64Array(m.serviceIds.n);
    for (let t = 0; t < m.nT; t++) {
      const s = m.trips.service[t];
      if (s >= 0 && m.tripPattern[t] >= 0) {
        perService[s] += m.freq.size ? GT.shifts(m, t).length : 1;
      }
    }
    m.serviceTrips = perService;
    m.dayCounts = new Float64Array(n);
    for (let s = 0; s < perService.length; s++) {
      if (!perService[s]) {
        continue;
      }
      for (let w = 0; w < m.words; w++) {
        const v = m.bits[s * m.words + w];
        for (let b = 0; v && b < 32; b++) {
          if (v & (1 << b)) {
            m.dayCounts[w * 32 + b] += perService[s];
          }
        }
      }
    }
    // The period in which trips run; services without trips do not count.
    let a = 0;
    let z = n - 1;
    while (a < n && !m.dayCounts[a]) {
      a++;
    }
    while (z > a && !m.dayCounts[z]) {
      z--;
    }
    m.first = a < n ? m.d0 + a : m.d0;
    m.last = a < n ? m.d0 + z : m.d1;
    m.serviceDayCount = 0;
    for (const c of m.dayCounts) {
      if (c) {
        m.serviceDayCount++;
      }
    }
  }

  // Departures at a set of stops on a day: [{t, k, shift, arr, dep, pass, last}], in order of time.
  GT.departures = function (m, stops, day) {
    const want = new Set(stops);
    const seen = new Set();
    for (const s of stops) {
      for (const p of m.patternsAt(s)) {
        seen.add(p);
      }
    }
    const out = [];
    for (const pi of seen) {
      const p = m.patterns[pi];
      const at = [];
      p.stops.forEach((s, k) => {
        if (want.has(s)) {
          at.push(k);
        }
      });
      for (const t of p.trips) {
        if (!GT.runsOn(m, m.trips.service[t], day)) {
          continue;
        }
        const passes = GT.passes(m, t);
        for (const shift of GT.shifts(m, t)) {
          for (const k of at) {
            const x = passes[k];
            out.push({ t, k, shift, arr: x.arr < 0 ? -1 : x.arr + shift, dep: x.dep < 0 ? -1 : x.dep + shift, pass: x, last: k === passes.length - 1 });
          }
        }
      }
    }
    return out.sort((a, b) => a.dep - b.dep || a.arr - b.arr);
  };

  // Points of a shape as [[lat, lon], …]
  GT.shape = function (m, i) {
    const out = [];
    if (i >= 0) {
      for (let k = 0; k < m.sh.count[i]; k++) {
        const r = m.sh.row(i, k);
        out.push([m.sh.lat.get(r) / 1e6, m.sh.lon.get(r) / 1e6]);
      }
    }
    return out;
  };

  // The path of a trip: its shape, or straight lines between its stops.
  GT.tripPath = function (m, t) {
    const sh = GT.shape(m, m.trips.shape[t]);
    if (sh.length > 1) {
      return { coords: sh, shape: true };
    }
    const p = m.patterns[m.tripPattern[t]];
    const coords = [];
    for (const s of p ? p.stops : []) {
      if (s >= 0 && m.stops[s].lat !== null) {
        coords.push([m.stops[s].lat, m.stops[s].lon]);
      }
    }
    return { coords, shape: false };
  };

  // ---------- checks over the whole feed ----------

  function check(m, ld) {
    const issues = ld.issues;
    const { st, trips } = m;
    const tid = (t) => m.tripIds.str(t);

    let usedStops = new Uint8Array(m.stops.length);
    const usedShapes = new Uint8Array(m.shapeIds.n);
    for (let t = 0; t < m.nT; t++) {
      const s = trips.service[t];
      if (s < 0 || !m.serviceDefined[s]) {
        issues.add('error', 'Trips with a service that is not in the calendar', exTrip(tid(t), tid(t) + ' → ' + (m.serviceIds.str(s) || 'empty')));
      }
      if (trips.shape[t] >= 0) {
        usedShapes[trips.shape[t]] = 1;
      }
      const n = st.count[t];
      if (n < 2) {
        issues.add(n ? 'warn' : 'error', n ? 'Trips with only one stop time' : 'Trips without stop times', exTrip(tid(t)));
        if (!n) {
          continue;
        }
      }
      let prev = -1;
      let known = 0;
      let flexible = false;
      for (let k = 0; k < n; k++) {
        const i = st.row(t, k);
        const a = st.arr.get(i);
        const d = st.dep.get(i);
        flexible = flexible || (st.flags.get(i) & 32) !== 0;
        if (a >= 0 && d >= 0 && d < a) {
          issues.add('error', 'Stop times that depart before they arrive', exTrip(tid(t), 'trip ' + tid(t) + ', stop_sequence ' + st.seq.get(i)));
        }
        const first = a >= 0 ? a : d;
        if (first >= 0) {
          if (prev > first) {
            issues.add('error', 'Stop times that go back in time', exTrip(tid(t), 'trip ' + tid(t) + ', stop_sequence ' + st.seq.get(i) + ': ' + GT.fmtTime(prev, true) + ' → ' + GT.fmtTime(first, true)));
          }
          prev = Math.max(a, d);
          known++;
        }
      }
      if (known < n && !flexible) {
        const f = st.row(t, 0);
        const l = st.row(t, n - 1);
        if (Math.max(st.arr.get(f), st.dep.get(f)) < 0 || Math.max(st.arr.get(l), st.dep.get(l)) < 0) {
          issues.add('error', 'Trips without a time at the first or last stop', exTrip(tid(t)));
        } else {
          issues.add('info', 'Trips with empty times, interpolated by the viewer', exTrip(tid(t)));
        }
      }
    }
    for (const [t, seq] of st.dups) {
      issues.add('error', 'Trips with the same stop_sequence twice', exTrip(tid(t), 'trip ' + tid(t) + ', stop_sequence ' + seq));
    }
    if (ld.flex) {
      issues.add('info', 'Stop times without a stop_id (GTFS-Flex zones, or an empty field)', undefined, ld.flex);
    }

    for (const p of m.patterns) {
      for (const s of p.stops) {
        if (s >= 0) {
          usedStops[s] = 1;
          if (m.stops[s].type !== 0) {
            issues.add('error', 'Trips that call at a station, entrance or node instead of a stop', exStop(m.stops[s].id, m.stops[s].id + ' ' + m.stops[s].name));
            usedStops[s] = 2;
          }
        }
      }
    }
    for (const s of m.stops) {
      if (s.type === 0 && !usedStops[s.i]) {
        issues.add('info', 'Stops where no trip calls', exStop(s.id, s.id + ' ' + s.name));
      }
      if (s.type === 1 && !s.children.length) {
        issues.add('info', 'Stations without stops', exStop(s.id, s.id + ' ' + s.name));
      }
    }
    usedStops = null;
    for (const r of m.routes) {
      if (!r.trips) {
        issues.add('warn', 'Routes without trips', exRoute(r.id, r.id + ' ' + (r.short || r.long)));
      }
    }
    for (let i = 0; i < m.shapeIds.n; i++) {
      if (!m.sh.count[i]) {
        issues.add('error', 'Shapes used by trips but not in shapes.txt', m.shapeIds.str(i));
      } else if (!usedShapes[i]) {
        issues.add('info', 'Shapes that no trip uses', m.shapeIds.str(i));
      }
    }
    for (const [g, seq] of m.sh.dups) {
      issues.add('warn', 'Shapes with the same shape_pt_sequence twice', m.shapeIds.str(g) + ', ' + seq);
    }
    for (let s = 0; s < m.serviceIds.n; s++) {
      if (!m.serviceDefined[s]) {
        continue;
      }
      let any = false;
      for (let w = 0; w < m.words && !any; w++) {
        any = m.bits[s * m.words + w] !== 0;
      }
      if (!any && m.serviceTrips[s]) {
        issues.add('warn', 'Services with trips that never run', m.serviceIds.str(s));
      } else if (!m.serviceTrips[s]) {
        issues.add('info', 'Services without trips', m.serviceIds.str(s));
      }
    }
    if (m.serviceDayCount) {
      const now = new Date();
      const today = Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY);
      if (m.last < today) {
        issues.add('warn', 'The feed has expired', 'last day with trips is ' + GT.dayIso(m.last));
      } else if (m.first > today) {
        issues.add('info', 'The feed has not started yet', 'first day with trips is ' + GT.dayIso(m.first));
      }
    } else if (m.nT) {
      issues.add('error', 'No trip runs on any day');
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
