// Input handling (zip, folders, loose files) and streaming CSV parsing for GTFS.
// Works on byte chunks (Uint8Array): stop_times.txt of a national feed is larger than the longest
// string a JavaScript engine allows, so a file is never held as text.
(function (root) {
  const GT = root.GT || (root.GT = {});

  const COMMA = 44;
  const LF = 10;
  const CR = 13;
  const QUOTE = 34;
  const SPACE = 32;

  const utf8 = new TextDecoder('utf-8');
  const encoder = new TextEncoder();

  // ---------- CSV scanner ----------

  // Feed chunks with push() and finish with end(). For every record it calls
  // onRecord(buf, n, starts, ends, quoted): n fields, field i is buf[starts[i]..ends[i]).
  // quoted[i] is 0 (plain), 1 (quoted) or 2 (quoted and holding "" escapes).
  class CsvScanner {
    constructor(onRecord) {
      this.onRecord = onRecord;
      this.carry = null;
      this.first = true;
      this.bom = false;
      this.stopped = false;
      this.starts = [];
      this.ends = [];
      this.quoted = [];
    }

    push(chunk) {
      let buf = chunk;
      if (this.carry) {
        buf = new Uint8Array(this.carry.length + chunk.length);
        buf.set(this.carry);
        buf.set(chunk, this.carry.length);
        this.carry = null;
      }
      if (this.first) {
        if (buf.length < 3) {
          this.carry = buf;
          return;
        }
        this.first = false;
        if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
          this.bom = true;
          buf = buf.subarray(3);
        }
      }
      const used = this.scan(buf, false);
      if (used < buf.length && !this.stopped) {
        this.carry = buf.slice(used);
      }
    }

    end() {
      const rest = this.carry;
      this.carry = null;
      if (rest && rest.length && !this.stopped) {
        this.scan(rest, true);
      }
    }

    // Returns the number of bytes used: up to the start of the first incomplete record.
    scan(buf, final) {
      const n = buf.length;
      const { starts, ends, quoted, onRecord } = this;
      let i = 0;
      while (i < n && !this.stopped) {
        const recStart = i;
        let f = 0;
        for (;;) {
          let s = i;
          let e;
          let q = 0;
          if (i < n && buf[i] === QUOTE) {
            q = 1;
            i++;
            s = i;
            for (;;) {
              while (i < n && buf[i] !== QUOTE) {
                i++;
              }
              if (i + 1 >= n && !final) {
                return recStart;
              }
              if (i + 1 < n && buf[i + 1] === QUOTE) {
                q = 2;
                i += 2;
                continue;
              }
              break;
            }
            e = i;
            // Skip the closing quote and anything stray before the next delimiter.
            while (i < n && buf[i] !== COMMA && buf[i] !== LF && buf[i] !== CR) {
              i++;
            }
          } else {
            while (i < n) {
              const c = buf[i];
              if (c === COMMA || c === LF || c === CR) {
                break;
              }
              i++;
            }
            e = i;
          }
          starts[f] = s;
          ends[f] = e;
          quoted[f] = q;
          f++;
          if (i >= n) {
            if (!final) {
              return recStart;
            }
            break;
          }
          if (buf[i] === COMMA) {
            i++;
            continue;
          }
          if (buf[i] === CR) {
            if (i + 1 >= n && !final) {
              return recStart;
            }
            if (buf[i + 1] === LF) {
              i++;
            }
          }
          i++;
          break;
        }
        // Skip blank lines.
        if (f === 1 && starts[0] === ends[0] && !quoted[0]) {
          continue;
        }
        onRecord(buf, f, starts, ends, quoted);
      }
      return i;
    }
  }
  GT.CsvScanner = CsvScanner;

  // ---------- field decoding ----------

  function bytesToStr(buf, s, e) {
    // Short ASCII values are much faster to build by hand than through TextDecoder.
    if (e - s <= 24) {
      let out = '';
      for (let i = s; i < e; i++) {
        const b = buf[i];
        if (b > 127) {
          return utf8.decode(buf.subarray(s, e));
        }
        out += String.fromCharCode(b);
      }
      return out;
    }
    return utf8.decode(buf.subarray(s, e));
  }

  GT.str = function (buf, s, e, q) {
    if (s >= e) {
      return '';
    }
    const v = bytesToStr(buf, s, e);
    return (q === 2 ? v.replace(/""/g, '"') : v).trim();
  };

  // "8:05:00" -> seconds. -1 when empty, -2 when it is not a time.
  GT.parseTime = function (buf, s, e) {
    while (s < e && buf[s] === SPACE) {
      s++;
    }
    while (e > s && buf[e - 1] === SPACE) {
      e--;
    }
    if (s >= e) {
      return -1;
    }
    let part = 0;
    let cur = 0;
    let digits = 0;
    let total = 0;
    for (let i = s; i < e; i++) {
      const d = buf[i] - 48;
      if (d >= 0 && d <= 9) {
        cur = cur * 10 + d;
        digits++;
      } else if (buf[i] === 58 && digits && part < 2) {
        total = total * 60 + cur;
        part++;
        cur = 0;
        digits = 0;
      } else {
        return -2;
      }
      if (part && cur > 59) {
        return -2;
      }
    }
    return part === 2 && digits ? total * 60 + cur : -2;
  };

  // Number from bytes; NaN when empty or not a number.
  GT.parseNum = function (buf, s, e) {
    while (s < e && buf[s] === SPACE) {
      s++;
    }
    while (e > s && buf[e - 1] === SPACE) {
      e--;
    }
    if (s >= e) {
      return NaN;
    }
    let i = s;
    const neg = buf[i] === 45;
    if (neg) {
      i++;
    }
    let v = 0;
    let digits = 0;
    let frac = 0;
    let dot = false;
    for (; i < e; i++) {
      const d = buf[i] - 48;
      if (d >= 0 && d <= 9) {
        if (digits < 15) {
          v = v * 10 + d;
          if (dot) {
            frac++;
          }
        } else if (!dot) {
          return Number(bytesToStr(buf, s, e));
        }
        digits++;
      } else if (buf[i] === 46 && !dot) {
        dot = true;
      } else {
        // Exponents and the like: leave it to the engine.
        return Number(bytesToStr(buf, s, e));
      }
    }
    if (!digits) {
      return NaN;
    }
    if (frac) {
      v /= Math.pow(10, frac);
    }
    return neg ? -v : v;
  };

  // ---------- ids ----------

  // Maps byte strings to consecutive numbers. The bytes are kept in one buffer and only decoded when
  // asked for: a feed can have a million trip ids of 130 characters each.
  class ByteIndex {
    constructor() {
      this.n = 0;
      this.mask = 1023;
      this.table = new Int32Array(1024); // index + 1, 0 = free
      this.hash = new Int32Array(512);
      this.off = new Int32Array(513);
      this.bytes = new Uint8Array(8192);
      this.added = false; // whether the last add() made a new entry
    }

    static hashOf(buf, s, e) {
      let h = 0x811c9dc5 | 0;
      for (let i = s; i < e; i++) {
        h = Math.imul(h ^ buf[i], 0x01000193);
      }
      return h ^ (h >>> 15);
    }

    is(idx, buf, s, e) {
      const o = this.off[idx];
      const len = e - s;
      if (this.off[idx + 1] - o !== len) {
        return false;
      }
      const b = this.bytes;
      // Ids often share a prefix, so compare from the end.
      for (let k = len - 1; k >= 0; k--) {
        if (b[o + k] !== buf[s + k]) {
          return false;
        }
      }
      return true;
    }

    find(buf, s, e) {
      const h = ByteIndex.hashOf(buf, s, e);
      let p = h & this.mask;
      for (;;) {
        const v = this.table[p];
        if (v === 0) {
          return -1;
        }
        if (this.hash[v - 1] === h && this.is(v - 1, buf, s, e)) {
          return v - 1;
        }
        p = (p + 1) & this.mask;
      }
    }

    add(buf, s, e) {
      const h = ByteIndex.hashOf(buf, s, e);
      let p = h & this.mask;
      for (;;) {
        const v = this.table[p];
        if (v === 0) {
          break;
        }
        if (this.hash[v - 1] === h && this.is(v - 1, buf, s, e)) {
          this.added = false;
          return v - 1;
        }
        p = (p + 1) & this.mask;
      }
      const idx = this.n++;
      if (this.n >= this.hash.length) {
        this.hash = grow(this.hash, this.hash.length * 2);
        this.off = grow(this.off, this.hash.length + 1);
      }
      const o = this.off[idx];
      const len = e - s;
      if (o + len > this.bytes.length) {
        this.bytes = grow(this.bytes, Math.max(this.bytes.length * 2, o + len));
      }
      for (let k = 0; k < len; k++) {
        this.bytes[o + k] = buf[s + k];
      }
      this.off[idx + 1] = o + len;
      this.hash[idx] = h;
      this.table[p] = idx + 1;
      this.added = true;
      if (this.n * 2 > this.mask) {
        this.rehash();
      }
      return idx;
    }

    rehash() {
      const size = (this.mask + 1) * 4;
      this.mask = size - 1;
      this.table = new Int32Array(size);
      for (let i = 0; i < this.n; i++) {
        let p = this.hash[i] & this.mask;
        while (this.table[p] !== 0) {
          p = (p + 1) & this.mask;
        }
        this.table[p] = i + 1;
      }
    }

    str(idx) {
      if (idx < 0 || idx >= this.n) {
        return '';
      }
      return utf8.decode(this.bytes.subarray(this.off[idx], this.off[idx + 1]));
    }

    get(str) {
      const b = encoder.encode(str);
      return this.find(b, 0, b.length);
    }
  }
  GT.ByteIndex = ByteIndex;

  function grow(arr, len) {
    const out = new arr.constructor(len);
    out.set(arr);
    return out;
  }
  GT.grow = grow;

  // Trimmed field position: ids and names may carry stray spaces. Values with "" escapes are rewritten.
  const span = { buf: null, s: 0, e: 0 };
  GT.span = function (buf, s, e, q) {
    if (q === 2) {
      span.buf = encoder.encode(GT.str(buf, s, e, q));
      span.s = 0;
      span.e = span.buf.length;
      return span;
    }
    while (s < e && buf[s] === SPACE) {
      s++;
    }
    while (e > s && buf[e - 1] === SPACE) {
      e--;
    }
    span.buf = buf;
    span.s = s;
    span.e = e;
    return span;
  };

  // ---------- inputs ----------

  async function readBlob(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }

  // Count bytes flowing through (the compressed side, for progress).
  function counter(onBytes) {
    return new TransformStream({
      transform(chunk, ctl) {
        onBytes(chunk.length);
        ctl.enqueue(chunk);
      },
    });
  }

  // Read a zip's central directory with Blob.slice (random access), no full read.
  async function zipEntries(blob) {
    const size = blob.size;
    const tailLen = Math.min(size, 65557);
    const tail = await readBlob(blob, size - tailLen, size);
    const dv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      throw new Error('Not a zip file, or an incomplete one (no end of central directory).');
    }
    let count = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
      // Zip64: the locator sits just before the end of central directory.
      const loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
        const z64off = Number(dv.getBigUint64(loc + 8, true));
        const z = await readBlob(blob, z64off, z64off + 56);
        const zv = new DataView(z.buffer);
        count = Number(zv.getBigUint64(32, true));
        cdSize = Number(zv.getBigUint64(40, true));
        cdOff = Number(zv.getBigUint64(48, true));
      }
    }
    const cd = await readBlob(blob, cdOff, cdOff + cdSize);
    const cv = new DataView(cd.buffer);
    const out = [];
    let p = 0;
    for (let k = 0; k < count && p + 46 <= cd.length; k++) {
      if (cv.getUint32(p, true) !== 0x02014b50) {
        break;
      }
      const flags = cv.getUint16(p + 8, true);
      const method = cv.getUint16(p + 10, true);
      let comp = cv.getUint32(p + 20, true);
      let uncomp = cv.getUint32(p + 24, true);
      const nl = cv.getUint16(p + 28, true);
      const xl = cv.getUint16(p + 30, true);
      const cl = cv.getUint16(p + 32, true);
      let local = cv.getUint32(p + 42, true);
      const name = utf8.decode(cd.subarray(p + 46, p + 46 + nl));
      let x = p + 46 + nl;
      const xe = x + xl;
      while (x + 4 <= xe) {
        const id = cv.getUint16(x, true);
        const len = cv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (uncomp === 0xffffffff) {
            uncomp = Number(cv.getBigUint64(q, true));
            q += 8;
          }
          if (comp === 0xffffffff) {
            comp = Number(cv.getBigUint64(q, true));
            q += 8;
          }
          if (local === 0xffffffff) {
            local = Number(cv.getBigUint64(q, true));
          }
        }
        x += 4 + len;
      }
      out.push({ name, method, comp, uncomp, local, encrypted: (flags & 1) === 1 });
      p += 46 + nl + xl + cl;
    }
    return out;
  }

  async function zipEntryStream(blob, e, onBytes) {
    if (e.encrypted) {
      throw new Error(e.name + ' is encrypted.');
    }
    const h = await readBlob(blob, e.local, e.local + 30);
    const hv = new DataView(h.buffer);
    const start = e.local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    let raw = blob.slice(start, start + e.comp).stream();
    if (onBytes) {
      raw = raw.pipeThrough(counter(onBytes));
    }
    if (e.method === 0) {
      return raw;
    }
    if (e.method === 8) {
      return raw.pipeThrough(new DecompressionStream('deflate-raw'));
    }
    throw new Error('Unsupported zip compression method ' + e.method + ' for ' + e.name);
  }

  // Download a URL into a Blob. onProgress(received, total) is called per chunk; total is 0 when unknown.
  GT.fetchBlob = async function (url, onProgress) {
    let res;
    try {
      res = await fetch(url);
    } catch (e) {
      // A network error and a missing CORS header look the same from here.
      throw new Error('Could not download ' + url + '. The server may not allow loading from this page (no CORS header), or it is unreachable.');
    }
    if (!res.ok) {
      throw new Error('Could not download ' + url + ' (HTTP ' + res.status + ')');
    }
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const parts = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      parts.push(value);
      received += value.length;
      if (onProgress) {
        onProgress(received, total);
      }
    }
    return new Blob(parts);
  };

  const base = (n) => n.split('/').pop();

  // Expand sources ([{name, blob}]) into the files of one feed.
  // Returns {files: [{name, size, rawSize, open(onBytes)}], source, names (everything seen), notes}
  GT.expand = async function (sources) {
    const feeds = []; // one per zip, plus one for all loose files
    const loose = { source: '', files: [] };
    const names = [];
    const addZip = async (name, blob) => {
      const byDir = new Map();
      for (const e of await zipEntries(blob)) {
        if (e.name.endsWith('/') || /(^|\/)(__MACOSX|\._)/.test(e.name)) {
          continue;
        }
        names.push(e.name);
        if (/\.zip$/i.test(e.name)) {
          const inner = await new Response(await zipEntryStream(blob, e)).blob();
          await addZip(name + ' › ' + e.name, inner);
          continue;
        }
        if (!/\.(txt|geojson)$/i.test(e.name)) {
          continue;
        }
        const dir = e.name.slice(0, e.name.length - base(e.name).length);
        if (!byDir.has(dir)) {
          byDir.set(dir, { source: name + (dir ? ' › ' + dir.replace(/\/$/, '') : ''), files: [] });
        }
        byDir.get(dir).files.push({
          name: base(e.name).toLowerCase(),
          size: e.comp,
          rawSize: e.uncomp,
          open: (onBytes) => zipEntryStream(blob, e, onBytes),
        });
      }
      feeds.push(...byDir.values());
    };
    for (const src of sources) {
      const blob = src.blob;
      const head = await readBlob(blob, 0, 4);
      if (head[0] === 0x50 && head[1] === 0x4b) {
        await addZip(src.name, blob);
        continue;
      }
      names.push(src.name);
      if (/\.(txt|geojson)$/i.test(src.name)) {
        loose.source = loose.source || (src.path && src.path.includes('/') ? src.path.split('/').slice(0, -1).join('/') : 'loose files');
        loose.files.push({
          name: base(src.name).toLowerCase(),
          size: blob.size,
          rawSize: blob.size,
          open: async (onBytes) => blob.stream().pipeThrough(counter(onBytes || (() => {}))),
        });
      }
    }
    if (loose.files.length) {
      feeds.push(loose);
    }
    const isFeed = (f) => f.files.some((x) => /^(stops|routes|trips|stop_times|agency)\.txt$/.test(x.name));
    const good = feeds.filter(isFeed);
    const notes = [];
    if (good.length > 1) {
      notes.push('More than one feed found; showing ' + good[0].source + '. Not loaded: ' + good.slice(1).map((f) => f.source).join(', ') + '.');
    }
    return { files: good.length ? good[0].files : [], source: good.length ? good[0].source : '', names, notes };
  };

  // Let the page repaint between chunks. setTimeout is throttled to ~1 s in background tabs, so use a
  // MessageChannel task instead, and do not yield at all while the page is hidden.
  const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
  const waiting = [];
  if (channel) {
    channel.port1.onmessage = () => {
      const r = waiting.shift();
      if (r) {
        r();
      }
    };
    // In Node an open port keeps the process alive.
    if (channel.port1.unref) {
      channel.port1.unref();
    }
  }
  const yieldUI = () => {
    if (typeof document === 'undefined' || document.hidden || !channel) {
      return Promise.resolve();
    }
    return new Promise((r) => {
      waiting.push(r);
      channel.port2.postMessage(0);
    });
  };
  GT.yieldUI = yieldUI;

  // Stream one file through a CsvScanner. onProgress(compressedBytesRead, rawBytes) is called periodically.
  GT.scanFile = async function (file, onRecord, opts) {
    opts = opts || {};
    let read = 0;
    let raw = 0;
    const sc = new CsvScanner(onRecord);
    if (opts.scanner) {
      opts.scanner(sc);
    }
    const reader = (await file.open((b) => (read += b))).getReader();
    let last = performance.now();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      raw += value.length;
      sc.push(value);
      if (sc.stopped || (opts.signal && opts.signal.aborted)) {
        sc.stopped = true;
        await reader.cancel().catch(() => {});
        break;
      }
      const now = performance.now();
      if (now - last > 80) {
        last = now;
        if (opts.onProgress) {
          opts.onProgress(read, raw);
        }
        await yieldUI();
      }
    }
    sc.end();
    if (opts.onProgress) {
      opts.onProgress(read, raw);
    }
    return { raw, bom: sc.bom, stopped: sc.stopped };
  };

  // Stream a file and return the records that match: opts.col/opts.value for an exact value in one column,
  // opts.text for a case-insensitive search in the whole record. Stops after opts.limit matches.
  // With opts.together the matches are known to be consecutive, so reading stops after the last one.
  GT.findRows = async function (file, opts) {
    const limit = opts.limit || 200;
    const text = (opts.text || '').toLowerCase();
    const value = opts.col ? encoder.encode(opts.value) : null;
    const rows = [];
    let header = null;
    let col = -1;
    let n = 0;
    let more = false;
    let sc = null;
    const record = (buf, cnt, S, E, Q) => {
      if (!header) {
        header = [];
        for (let i = 0; i < cnt; i++) {
          header.push(GT.str(buf, S[i], E[i], Q[i]));
        }
        col = opts.col ? header.indexOf(opts.col) : -1;
        return;
      }
      n++;
      if (value) {
        let hit = false;
        if (col >= 0 && col < cnt) {
          const p = GT.span(buf, S[col], E[col], Q[col]);
          hit = p.e - p.s === value.length;
          for (let k = value.length - 1; hit && k >= 0; k--) {
            hit = p.buf[p.s + k] === value[k];
          }
        }
        if (!hit) {
          if (opts.together && rows.length) {
            sc.stopped = true;
          }
          return;
        }
      }
      if (text && !utf8.decode(buf.subarray(S[0], E[cnt - 1])).toLowerCase().includes(text)) {
        return;
      }
      if (rows.length >= limit) {
        more = true;
        sc.stopped = true;
        return;
      }
      const values = [];
      for (let i = 0; i < cnt; i++) {
        values.push(GT.str(buf, S[i], E[i], Q[i]));
      }
      rows.push({ n, values });
    };
    await GT.scanFile(file, record, { signal: opts.signal, onProgress: opts.onProgress, scanner: (s) => (sc = s) });
    return { header: header || [], rows, more, scanned: n };
  };
})(typeof window !== 'undefined' ? window : globalThis);
