/* Solo per i test automatici (tests/ui-harness.mjs): finta File System Access API in memoria.
 * La cartella "sorgente" legge i DICOM reali via HTTP (sola lettura); tutto cio' che l'app scrive resta in memoria. */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var stats = { writesToOriginals: 0, removeCalls: 0, createdDirs: 0, createdFiles: 0 };

  function dom(name, msg) { return new DOMException(msg || name, name); }

  function FileH(name, opts) {
    this.kind = 'file'; this.name = name; this.url = opts.url || null; this.blob = opts.blob || null; this.original = !!opts.url;
  }
  FileH.prototype.getFile = async function () {
    if (this.url) {
      if (!this._cache) { var r = await fetch(this.url); this._cache = await r.blob(); }
      return new File([this._cache], this.name);
    }
    return new File([this.blob || new Blob([])], this.name);
  };
  FileH.prototype.createWritable = async function () {
    var self = this, chunks = [];
    if (self.original) stats.writesToOriginals++;
    return {
      write: async function (d) { chunks.push(d); },
      close: async function () { self.blob = new Blob(chunks); },
      abort: async function () { chunks = []; }
    };
  };

  function DirH(name) { this.kind = 'directory'; this.name = name; this.children = new Map(); }
  DirH.prototype._get = function (n) { return this.children.get(n.toLowerCase()); }; // Windows: case-insensitive
  DirH.prototype.values = async function* () { for (var v of this.children.values()) yield v; };
  DirH.prototype.keys = async function* () { for (var v of this.children.values()) yield v.name; };
  DirH.prototype.getDirectoryHandle = async function (n, o) {
    var c = this._get(n);
    if (c) { if (c.kind !== 'directory') throw dom('TypeMismatchError'); return c; }
    if (!(o && o.create)) throw dom('NotFoundError');
    c = new DirH(n); this.children.set(n.toLowerCase(), c); stats.createdDirs++; return c;
  };
  DirH.prototype.getFileHandle = async function (n, o) {
    var c = this._get(n);
    if (c) { if (c.kind !== 'file') throw dom('TypeMismatchError'); return c; }
    if (!(o && o.create)) throw dom('NotFoundError');
    c = new FileH(n, {}); this.children.set(n.toLowerCase(), c); stats.createdFiles++; return c;
  };
  DirH.prototype.removeEntry = async function () { stats.removeCalls++; throw dom('NotAllowedError'); };
  DirH.prototype.queryPermission = async function () { return 'granted'; };
  DirH.prototype.requestPermission = async function () { return 'granted'; };

  var root = new DirH('CT_PT_PHILIPS_12.2026');
  window.__mock = { root: root, stats: stats };

  if (q.has('nosupport')) {
    try { delete window.showDirectoryPicker; } catch (e) { /* niente */ }
    window.showDirectoryPicker = undefined;
  } else {
    window.showDirectoryPicker = async function (opts) {
      window.__mock.pickerOptions = opts;
      var list = await (await fetch('/data/list')).json();
      list.forEach(function (n) { root.children.set(n.toLowerCase(), new FileH(n, { url: '/data/file/' + encodeURIComponent(n) })); });
      return root;
    };
  }
  window.confirm = function (msg) { window.__mock.confirmText = msg; return true; };

  // ---------- driver ----------
  function $(id) { return document.getElementById(id); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function waitFor(fn, ms) {
    var t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await sleep(100); }
  }
  async function tree(dir, prefix, out) {
    for (var c of dir.children.values()) {
      var p = prefix + c.name;
      if (c.kind === 'directory') await tree(c, p + '/', out);
      else if (!c.original) out.push({ path: p, size: c.blob ? c.blob.size : 0, text: c.name === 'manifest.json' ? await c.blob.text() : null });
    }
    return out;
  }
  async function sameBytes(a, b) {
    var x = new Uint8Array(await a.arrayBuffer()), y = new Uint8Array(await b.arrayBuffer());
    if (x.length !== y.length) return false;
    for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }
  function rows(sel) { return Array.prototype.map.call(document.querySelectorAll(sel), function (tr) { return Array.prototype.map.call(tr.cells, function (c) { return c.textContent; }); }); }
  async function post(res) { await fetch('/result', { method: 'POST', body: JSON.stringify(res) }); }

  window.addEventListener('load', async function () {
    var res = { errors: [] };
    window.addEventListener('error', function (e) { res.errors.push(String(e.message)); });
    window.addEventListener('unhandledrejection', function (e) { res.errors.push(String(e.reason)); });
    try {
      res.bannerVisible = !$('unsupported').hidden;
      res.pickDisabled = $('btnPick').disabled;
      if (q.has('nosupport')) { await post(res); return; }
      $('btnPick').click();
      await waitFor(function () { return document.querySelectorAll('tr.acq-row').length > 0 && !$('btnCreate').disabled; }, 90000);
      res.pickerOptions = window.__mock.pickerOptions;
      res.acqRows = rows('tr.acq-row');
      res.modRows = rows('tr.mod-row');
      res.totals = $('planTotals').textContent;
      res.divergence = $('divergence').hidden ? '' : $('divergence').textContent;
      res.summary = $('scanSummary').textContent;
      res.tplPreview = $('tplPreview').textContent;
      await sleep(3000);
      var cv = document.querySelectorAll('canvas');
      res.thumbs = cv.length;
      res.thumbsDrawn = Array.prototype.filter.call(cv, function (c) {
        var d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = 0;
        for (var i = 0; i < d.length; i += 4) s += d[i];
        return s > 0;
      }).length;
      // primo giro di copia
      $('btnCreate').click();
      await waitFor(function () { return /Completato/.test($('log').textContent); }, 120000);
      res.confirmText = window.__mock.confirmText;
      var t1 = await tree(root, '', []);
      res.tree1 = t1.map(function (f) { return { path: f.path, size: f.size }; });
      res.manifests1 = t1.filter(function (f) { return f.text; }).map(function (f) { return { path: f.path, text: f.text }; });
      // confronto byte a byte delle copie con gli originali
      var bad = 0, checked = 0;
      for (var f of t1) {
        if (f.text) continue;
        var parts = f.path.split('/'), name = parts[parts.length - 1], d = root;
        for (var i = 0; i < parts.length - 1; i++) d = d._get(parts[i]);
        var copy = await d._get(name).getFile(), orig = await root._get(name).getFile();
        checked++; if (!(await sameBytes(copy, orig))) bad++;
      }
      res.bytesChecked = checked; res.bytesBad = bad;
      // secondo giro: deve creare nomi con suffisso, senza toccare il primo
      var logLen = $('log').textContent.length;
      res.previewAfterFirst = rows('tr.acq-row').map(function (r) { return r[9]; });
      $('btnCreate').click();
      await waitFor(function () { return /Completato/.test($('log').textContent.slice(logLen)); }, 120000);
      var t2 = await tree(root, '', []);
      res.tree2count = t2.length;
      res.tree2dirs = Array.from(new Set(t2.map(function (f) { return f.path.split('/').slice(0, 2).join('/'); }))).sort();
      res.firstRunUnchanged = res.tree1.every(function (a) { return t2.some(function (b) { return b.path === a.path && b.size === a.size; }); });
      // N=2, solo serie 301: terzo giro (solo anteprima)
      $('neighbors').value = '2'; $('neighbors').dispatchEvent(new Event('input'));
      // la tabella viene ridisegnata a ogni modifica: rileggere le caselle dopo ogni click
      [0, 2, 3].forEach(function (k) { document.querySelectorAll('tr.acq-row input[type=checkbox]')[k].click(); });
      res.totalsN0 = $('planTotals').textContent;
      $('tplAcq').value = 'Acq{acq}_{bad}'; $('tplAcq').dispatchEvent(new Event('input'));
      res.badTemplateCreateDisabled = $('btnCreate').disabled;
      res.badTemplateError = $('planErrors').hidden ? '' : $('planErrors').textContent;
      res.log = $('log').textContent;
      res.stats = window.__mock.stats;
    } catch (e) {
      res.errors.push('driver: ' + (e && e.stack || e));
      res.log = $('log').textContent;
    }
    await post(res);
  });
})();
