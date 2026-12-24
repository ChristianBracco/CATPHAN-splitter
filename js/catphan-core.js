/* Logica pura (nessun DOM): raggruppamento acquisizioni, mappa moduli Catphan 700, nomi cartelle, piano, manifest.
 * UMD: window.CatphanCore nel browser, module.exports in bun/node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CatphanCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '1.2.0';

  // Distanze dal centro di CTP682 (manuale Catphan 700, pag. 9); ogni modulo e' spesso 40 mm.
  var MODULES = [
    { code: 'CTP682', name: 'Geometry', offset: 0, half: 20 },
    { code: 'CTP714', name: 'HighRes', offset: 40, half: 20 },
    { code: 'CTP515', name: 'LowContrast', offset: 80, half: 20 },
    { code: 'CTP721', name: 'Wave', offset: 120, half: 20 },
    { code: 'CTP712', name: 'Uniformity', offset: 160, half: 20 }
  ];

  var DEFAULT_TEMPLATES = {
    acq: 'Acq{acq}_{kv}kV_{thk}mm_{date}_{time}',
    container: 'AutoQA_Input'
  };

  var TOKENS_ACQ = ['acq', 'series', 'kv', 'ma', 'mas', 'thk', 'date', 'time', 'studydate', 'kernel'];

  // ---------- classificazione e raggruppamento ----------

  /** Separa i record utili (CT assiale primario) da quelli da ignorare, con motivo. */
  function classifyRecords(records) {
    var kept = [], excluded = [], seen = new Set();
    records.forEach(function (r) {
      var types = (r.imageType || []).map(function (s) { return String(s).toUpperCase(); });
      var reason = null;
      if (r.sopUid && seen.has(r.sopUid)) reason = 'SOPInstanceUID duplicato (copia gia\' presente)';
      else if (r.modality !== 'CT') reason = 'Modality ' + (r.modality || '?') + ' (non CT)';
      else if (types.indexOf('LOCALIZER') >= 0) reason = 'localizer/scout';
      else if (types.indexOf('DERIVED') >= 0 || types.indexOf('SECONDARY') >= 0) reason = 'immagine secondaria/derivata';
      else if (r.z == null) reason = 'posizione z assente';
      else if (!r.hasPixel) reason = 'pixel data assente';
      if (r.sopUid) seen.add(r.sopUid);
      if (reason) excluded.push({ record: r, reason: reason }); else kept.push(r);
    });
    return { kept: kept, excluded: excluded };
  }

  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function cmpNum(a, b) {
    var an = a == null, bn = b == null;
    if (an && bn) return 0; if (an) return 1; if (bn) return -1;
    return a - b;
  }

  /** Raggruppa per SeriesInstanceUID (una serie assiale = una acquisizione). Ritorna acquisizioni ordinate. */
  function groupAcquisitions(records) {
    var map = {}, order = [];
    records.forEach(function (r) {
      var key = r.seriesUid || ('series-' + r.seriesNumber);
      if (!map[key]) { map[key] = []; order.push(key); }
      map[key].push(r);
    });
    var acqs = order.map(function (key) {
      var sl = map[key].slice().sort(function (a, b) { return (a.z - b.z) || cmpNum(a.instanceNumber, b.instanceNumber); });
      var f = sl[0];
      var steps = [];
      for (var i = 1; i < sl.length; i++) { var d = sl[i].z - sl[i - 1].z; if (d > 1e-6) steps.push(d); }
      var thk = f.thickness != null ? f.thickness : median(steps);
      return {
        key: key, seriesUid: f.seriesUid, seriesNumber: f.seriesNumber, acqNumber: f.acqNumber,
        date: f.acqDate || f.seriesDate || f.studyDate || '', studyDate: f.studyDate || '',
        time: f.acqTime || f.seriesTime || f.contentTime || '',
        kv: f.kvp, mA: f.mA, mAs: f.mAs, pitch: f.pitch, thickness: thk, kernel: f.kernel,
        protocol: f.protocol, modality: f.modality, patientName: f.patientName,
        step: median(steps), n: sl.length, zmin: sl[0].z, zmax: sl[sl.length - 1].z,
        slices: sl, techniqueDiffers: false
      };
    });
    acqs.sort(function (a, b) {
      return cmpNum(a.acqNumber, b.acqNumber) ||
        (String(a.date) + timeDigits(a.time)).localeCompare(String(b.date) + timeDigits(b.time)) ||
        cmpNum(a.seriesNumber, b.seriesNumber);
    });
    // Numero acquisizione per i nomi: AcquisitionNumber se presente e univoco, altrimenti ordinale 1..NN
    var nums = acqs.map(function (a) { return a.acqNumber; });
    var useAcqNo = nums.every(function (n) { return n != null && n > 0; }) &&
      new Set(nums).size === nums.length;
    acqs.forEach(function (a, i) { a.acqIndex = useAcqNo ? a.acqNumber : i + 1; });
    // Tecnica diversa dalla maggioranza (mAs + pitch); nessun flag se non c'e' una moda con >1 serie
    var cnt = {};
    function tk(a) { return [a.mAs, a.pitch == null ? '' : Math.round(a.pitch * 1000)].join('|'); }
    acqs.forEach(function (a) { cnt[tk(a)] = (cnt[tk(a)] || 0) + 1; });
    var best = null;
    Object.keys(cnt).forEach(function (k) { if (best === null || cnt[k] > cnt[best]) best = k; });
    if (best !== null && cnt[best] > 1) acqs.forEach(function (a) { a.techniqueDiffers = tk(a) !== best; });
    return acqs;
  }

  // ---------- mappa moduli ----------

  /** Trova le fette di ogni modulo. opts: {z0, neighbors, selectedModules (array di codici, default tutti)} */
  function locateModules(acq, opts) {
    var z0 = opts.z0 || 0, nb = Math.max(0, Math.floor(opts.neighbors == null ? 0 : opts.neighbors));
    var sel = opts.selectedModules;
    var sl = acq.slices, thk = acq.thickness || acq.step || 0, out = [];
    MODULES.forEach(function (m, mi) {
      if (sel && sel.indexOf(m.code) < 0) return;
      var nominal = z0 + m.offset, warnings = [];
      if (nominal < acq.zmin - 1e-6 || nominal > acq.zmax + 1e-6) {
        out.push({ module: m, order: mi + 1, nominalZ: nominal, center: null, files: [], offsetMm: null,
          warnings: ['Modulo fuori dal volume acquisito (z nominale ' + nominal.toFixed(1) + ' mm)'] });
        return;
      }
      var ci = 0, best = Infinity;
      for (var i = 0; i < sl.length; i++) {
        var d = Math.abs(sl[i].z - nominal);
        if (d < best - 1e-9) { best = d; ci = i; }
      }
      // A parità di z conserva l'istanza scelta con il cursore.
      if(m.code==='CTP682' && sl[opts.visualIndex] && sl[opts.visualIndex].z===z0) ci=opts.visualIndex;
      var limit = m.half - thk / 2 + 1e-6, picked = [], clipped = false;
      for (var j = ci - nb; j <= ci + nb; j++) {
        if (j < 0 || j >= sl.length) { clipped = true; continue; }
        if (j !== ci && Math.abs(sl[j].z - nominal) > limit) { clipped = true; continue; }
        picked.push(sl[j]);
      }
      if (best > Math.max(thk / 2 + 0.5, 1.5)) warnings.push('Fetta centrale a ' + best.toFixed(2) + ' mm dalla posizione nominale');
      if (clipped) warnings.push('Meno di ' + (2 * nb + 1) + ' fette disponibili (bordo del volume o del modulo)');
      out.push({ module: m, order: mi + 1, nominalZ: nominal, center: sl[ci], files: picked,
        offsetMm: sl[ci].z - nominal, warnings: warnings });
    });
    return out;
  }

  /** Stima z0 (centro CTP682) dal bordo anteriore del fantoccio (interfaccia aria -> resina).
   *  Si parte dalla fetta con z < -10 piu' vicina al fantoccio e si scende in z: la prima fetta con media < 0 HU
   *  e' quella di bordo (si evita cosi' il supporto testa/tavolo che puo' trovarsi piu' in basso).
   *  getMean(slice) -> media HU ROI centrale (anche Promise) o null. Ritorna {z0, method, warnings}. */
  async function estimateZ0(acq, getMean) {
    var T = acq.thickness || acq.step;
    if (T) {
      for (var i = acq.slices.length - 1; i >= 0; i--) {
        var s = acq.slices[i];
        if (s.z >= -10) continue;
        var mean = await getMean(s);
        if (mean == null) return { z0: 0, method: 'default', warnings: ['Pixel non leggibili: z0 = 0'] };
        if (mean < 0) {
          var frac = Math.min(1, Math.max(0, (mean + 1000) / 1060));
          var z0 = s.z + T / 2 - frac * T + 20;
          if (Math.abs(z0) > 10) return { z0: 0, method: 'default', warnings: ['Stima z0 ' + z0.toFixed(2) + ' mm fuori tolleranza: z0 = 0'] };
          return { z0: Math.round(z0 * 100) / 100, method: 'auto-edge', warnings: [] };
        }
      }
    }
    return { z0: 0, method: 'default', warnings: ['Bordo del fantoccio non trovato: z0 = 0'] };
  }

  // ---------- naming ----------

  var RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

  function sanitizeSegment(s, maxLen) {
    var t = String(s == null ? '' : s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    t = t.replace(/[^A-Za-z0-9_-]/g, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '');
    if (t.length > (maxLen || 64)) t = t.slice(0, maxLen || 64).replace(/_+$/, '');
    if (!t) t = 'unnamed';
    if (RESERVED.test(t)) t = 'X_' + t;
    return t;
  }

  /** Nome unico rispetto a existing (Set di nomi in minuscolo; Windows e' case-insensitive). Registra il nome scelto. */
  function uniqueName(existing, base) {
    var name = base, n = 1;
    while (existing.has(name.toLowerCase())) {
      n++;
      name = base + '_' + (n < 10 ? '0' : '') + n;
    }
    existing.add(name.toLowerCase());
    return name;
  }

  /** Come uniqueName ma per file: il suffisso va prima dell'estensione. */
  function uniqueFileName(existing, fileName) {
    var dot = fileName.lastIndexOf('.');
    var stem = dot > 0 ? fileName.slice(0, dot) : fileName, ext = dot > 0 ? fileName.slice(dot) : '';
    var name = fileName, n = 1;
    while (existing.has(name.toLowerCase())) { n++; name = stem + '_' + (n < 10 ? '0' : '') + n + ext; }
    existing.add(name.toLowerCase());
    return name;
  }

  function pad(n, w) { var s = String(Math.round(n)); while (s.length < w) s = '0' + s; return s; }
  function timeDigits(t) {
    var d = String(t || '').split('.')[0].replace(/[^0-9]/g, '');
    return d ? (d + '000000').slice(0, 6) : '';
  }
  function fmtThk(t) {
    if (t == null || isNaN(t)) return 'NA';
    var s = String(Math.round(t * 1000) / 1000);
    if (s.indexOf('.') < 0) s += '.0';
    return s.replace('.', 'p');
  }
  function numOrNA(v, w) { return v == null || isNaN(v) ? 'NA' : pad(v, w || 1); }

  function tokenValues(acq) {
    return {
      acq: pad(acq.acqIndex, 2), series: acq.seriesNumber == null ? 'NA' : pad(acq.seriesNumber, 3),
      kv: numOrNA(acq.kv), ma: numOrNA(acq.mA), mas: numOrNA(acq.mAs), thk: fmtThk(acq.thickness),
      date: String(acq.date || '').replace(/[^0-9]/g, '') || 'NA', time: timeDigits(acq.time) || 'NA',
      studydate: String(acq.studyDate || '').replace(/[^0-9]/g, '') || 'NA', kernel: acq.kernel || 'NA'
    };
  }

  /** Controlla i token del modello cartella. Ritorna array di token sconosciuti. */
  function unknownTokens(tpl) {
    var bad = [];
    String(tpl).replace(/\{([^{}]*)\}/g, function (_, t) { if (TOKENS_ACQ.indexOf(t) < 0) bad.push(t); return ''; });
    return bad;
  }

  /** Espande il modello (senza sanitizzare). ctx = tokenValues(). Token sconosciuto = errore. */
  function expandTemplate(tpl, ctx) {
    return String(tpl).replace(/\{([^{}]*)\}/g, function (_, t) {
      if (!Object.prototype.hasOwnProperty.call(ctx, t)) throw new Error('Token sconosciuto o non ammesso: {' + t + '}');
      return ctx[t];
    });
  }

  // ---------- piano ----------

  /**
   * options: {z0 (num), z0ByAcq {key:num}, z0MethodByAcq {key:str}, neighbors, selectedAcqs (array di key, default tutte),
   *   selectedModules (array codici), selectedModulesByAcq {key:[codici]} (prevale), templates {acq}, container, existingNames (array di nomi gia' presenti
   *   dove verranno create le cartelle: nella cartella scelta, o dentro il contenitore se esiste)}
   * Struttura piatta: UNA cartella per serie che contiene direttamente le fette dei moduli (nessuna sottocartella per modulo).
   * Ritorna {container, items:[{acq, folder, z0, z0Method, modules:[{...locate, dest:[{record,destName}]}],
   *   files:[{record, destName, modules:[codici]}], warnings}], errors, totalFiles}
   */
  function buildPlan(acquisitions, options) {
    var o = options || {}, errors = [];
    var tpl = { acq: (o.templates && o.templates.acq) || DEFAULT_TEMPLATES.acq };
    var bad = unknownTokens(tpl.acq); if (bad.length) errors.push('Modello cartella serie: token non valido {' + bad.join('}, {') + '}');
    var container = o.container == null ? DEFAULT_TEMPLATES.container : String(o.container).trim();
    container = container ? sanitizeSegment(container) : '';
    var items = [], total = 0;
    if (!errors.length) {
      var used = new Set((o.existingNames || []).map(function (n) { return String(n).toLowerCase(); }));
      var selected = o.selectedAcqs;
      acquisitions.forEach(function (acq) {
        if (selected && selected.indexOf(acq.key) < 0) return;
        var selMods = (o.selectedModulesByAcq && o.selectedModulesByAcq[acq.key]) || o.selectedModules;
        if (selMods && !selMods.length) return;
        var z0 = o.z0ByAcq && o.z0ByAcq[acq.key] != null ? o.z0ByAcq[acq.key] : (o.z0 || 0);
        var folder = uniqueName(used, sanitizeSegment(expandTemplate(tpl.acq, tokenValues(acq))));
        var mods = locateModules(acq, { z0: z0, neighbors: o.neighbors, visualIndex: o.visualIndices && o.visualIndices.get(acq.key), selectedModules: selMods });
        var names = new Set(), byRec = new Map(), files = [], acqWarn = [];
        mods.forEach(function (m) {
          m.dest = m.files.map(function (rec) {
            var f = byRec.get(rec);
            // stessa fetta in due moduli (possibile solo con N grande): un solo file copiato
            if (!f) { f = { record: rec, destName: uniqueFileName(names, rec.name), modules: [] }; byRec.set(rec, f); files.push(f); }
            f.modules.push(m.module.code);
            return f;
          });
          m.warnings.forEach(function (w) { acqWarn.push(m.module.code + ': ' + w); });
        });
        files.sort(function (x, y) { return x.record.z - y.record.z; });
        total += files.length;
        items.push({ acq: acq, folder: folder, z0: z0, z0Method: (o.z0MethodByAcq && o.z0MethodByAcq[acq.key]) || o.z0Method || 'manual',
          modules: mods, files: files, warnings: acqWarn });
      });
    }
    return { container: container, items: items, errors: errors, totalFiles: total };
  }

  function round(x, d) { return x == null ? null : Math.round(x * Math.pow(10, d)) / Math.pow(10, d); }

  /** Manifest di una acquisizione (JSON ASCII). */
  function buildManifest(item, options) {
    var o = options || {}, a = item.acq;
    return {
      generator: 'Catphan 700 Splitter', version: VERSION, created: o.created || new Date().toISOString(),
      source_folder_name: o.sourceFolderName || '',
      acquisition: {
        acq: a.acqIndex, series_number: a.seriesNumber, series_uid: a.seriesUid, date: a.date, time: a.time,
        kv: a.kv, mA: a.mA, mAs: a.mAs, pitch: a.pitch, thickness_mm: a.thickness, kernel: a.kernel,
        protocol: a.protocol, modality: a.modality, n_slices_series: a.n
      },
      naming: { templates: o.templates || { acq: DEFAULT_TEMPLATES.acq }, container: o.container == null ? '' : o.container },
      z0_mm: item.z0, z0_method: item.z0Method, neighbors: o.neighbors == null ? 0 : o.neighbors,
      modules: item.modules.map(function (m) {
        return {
          code: m.module.code, name: m.module.name, nominal_z_mm: round(m.nominalZ, 3),
          center_instance: m.center ? m.center.instanceNumber : null, center_z_mm: m.center ? round(m.center.z, 3) : null,
          offset_mm: round(m.offsetMm, 3), warnings: m.warnings,
          files: m.dest.map(function (d) { return d.destName; })
        };
      }),
      files: item.files.map(function (f) {
        return { dest_name: f.destName, source_name: f.record.name, instance: f.record.instanceNumber, z_mm: round(f.record.z, 3), modules: f.modules };
      }),
      errors: o.errors || []
    };
  }

  /** JSON indentato 2 con caratteri non ASCII come \\uXXXX (file manifest solo ASCII). */
  function toAsciiJson(obj) {
    return JSON.stringify(obj, null, 2).replace(/[\u007f-\uffff]/g, function (c) {
      return '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4);
    }) + '\n';
  }

  return {
    VERSION: VERSION, MODULES: MODULES, toAsciiJson: toAsciiJson, DEFAULT_TEMPLATES: DEFAULT_TEMPLATES, TOKENS_ACQ: TOKENS_ACQ,
    classifyRecords: classifyRecords, groupAcquisitions: groupAcquisitions, locateModules: locateModules, estimateZ0: estimateZ0,
    sanitizeSegment: sanitizeSegment, uniqueName: uniqueName, uniqueFileName: uniqueFileName,
    expandTemplate: expandTemplate, tokenValues: tokenValues, unknownTokens: unknownTokens,
    buildPlan: buildPlan, buildManifest: buildManifest
  };
});
