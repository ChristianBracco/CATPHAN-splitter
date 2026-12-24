/* Interfaccia: scansione, anteprima, copia. Usa DicomParser, CatphanCore, FsWriter. */
(function () {
  'use strict';
  var P = window.DicomParser, C = window.CatphanCore, F = window.FsWriter;
  var HEAD_BYTES = 16 * 1024, CONCURRENCY = 4;
  var MOD_DESC = {
    CTP682: 'Geometria, sensitometria, spessore di strato, MTF (bead)',
    CTP714: 'Alta risoluzione 1-30 lp/cm',
    CTP515: 'Basso contrasto',
    CTP721: 'Wave + bead puntiformi',
    CTP712: 'Uniformita\' e rumore'
  };
  var SAMPLE_ACQ = { acqIndex: 2, seriesNumber: 301, kv: 120, mA: 254, mAs: 200, thickness: 5, date: '20261210',
    time: '161844', studyDate: '20261210', kernel: 'UB' };

  var S = {
    root: null, output: null, records: [], handles: new Map(), acqs: [], excluded: [], nonDicom: 0,
    z0Auto: {}, acqSel: {}, modSel: {}, existing: [], busy: false, cancel: false,
    fullPlan: null, writePlan: null, thumbCache: new Map(), thumbQueue: Promise.resolve()
  };
  var $ = function (id) { return document.getElementById(id); };

  // ---------- utilita' ----------
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] === true) e.setAttribute(k, '');
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function f2(x) { return x == null ? 'n/d' : x.toFixed(2); }
  function ts() { var d = new Date(); return d.toTimeString().slice(0, 8); }
  function log(msg, cls) {
    var line = el('span', { class: cls || '', text: '[' + ts() + '] ' + msg + '\n' });
    $('log').appendChild(line);
    $('log').scrollTop = $('log').scrollHeight;
  }
  async function pool(items, n, fn) {
    var i = 0;
    var workers = [];
    for (var w = 0; w < Math.min(n, items.length); w++) workers.push((async function () {
      while (i < items.length) { var k = i++; await fn(items[k], k); }
    })());
    await Promise.all(workers);
  }
  function setBusy(b) {
    S.busy = b;
    $('calibrations').inert = b;
    $('btnOutput').disabled = b || !F.isSupported();
    $('btnPick').disabled = b || !F.isSupported();
    $('btnCancel').disabled = !b;
    updateCreateButton();
  }
  function updateCreateButton() {
    var p = S.writePlan;
    $('btnCreate').disabled = S.busy || !S.root || !S.output || !p || p.errors.length > 0 || p.totalFiles === 0 || !F.isSupported();
  }

  // ---------- opzioni ----------
  function templates() {
    return { acq: $('tplAcq').value.trim() };
  }
  function neighbors() {
    var v = Number($('neighbors').value);
    var ok = Number.isInteger(v) && v >= 0 && v <= 10;
    $('neighbors').classList.toggle('invalid', !ok);
    return ok ? v : null;
  }
  function z0Mode() { return document.querySelector('input[name=z0mode]:checked').value; }
  function z0Options() {
    if (z0Mode() === 'manual') {
      var v = Number($('z0').value);
      var ok = $('z0').value.trim() !== '' && isFinite(v);
      $('z0').classList.toggle('invalid', !ok);
      return { z0: ok ? v : 0, z0Method: 'manual', valid: ok };
    }
    var byAcq = {}, meth = {};
    Object.keys(S.z0Auto).forEach(function (k) { byAcq[k] = S.z0Auto[k].z0; meth[k] = S.z0Auto[k].method; });
    return { z0: 0, z0ByAcq: byAcq, z0MethodByAcq: meth, z0Method: 'default', valid: true };
  }
  function containerName() { return $('tplContainer').value.trim(); }

  // ---------- anteprima nomi ----------
  function renderTemplatePreview() {
    var t = templates(), out = $('tplPreview'), bad = false;
    out.textContent = '';
    var badAcq = C.unknownTokens(t.acq);
    $('tplAcq').classList.toggle('invalid', badAcq.length > 0 || !t.acq);
    if (badAcq.length || !t.acq) {
      bad = true;
      var msgs = [];
      if (!t.acq) msgs.push('Il modello della cartella serie e\' vuoto');
      if (badAcq.length) msgs.push('Token non valido nel modello: {' + badAcq.join('}, {') + '}');
      out.appendChild(el('span', { class: 'err', text: msgs.join('\n') }));
      return false;
    }
    var acq = S.acqs[1] || S.acqs[0] || SAMPLE_ACQ;
    var c = containerName() ? C.sanitizeSegment(containerName()) + '/' : '';
    var a = C.sanitizeSegment(C.expandTemplate(t.acq, C.tokenValues(acq)));
    out.textContent = 'Esempio: ' + c + a + '/<fette centrali dei moduli, nomi originali> + manifest.json';
    return !bad;
  }

  // ---------- piano + tabella ----------
  function selectedModulesByAcq() {
    var out = {};
    S.acqs.forEach(function (a) {
      out[a.key] = C.MODULES.filter(function (m) { return S.modSel[a.key + '|' + m.code] !== false; }).map(function (m) { return m.code; });
    });
    return out;
  }

  function rebuild() {
    var tplOk = renderTemplatePreview();
    var nb = neighbors(), z = z0Options();
    var errs = [];
    if (nb === null) errs.push('N vicini deve essere un intero tra 0 e 10');
    if (!z.valid) errs.push('Valore z0 non valido');
    picks.forEach(function(idx,key){
      var a=S.acqs.find(a=>a.key===key);
      if(!a)return;
      if(!z.z0ByAcq)z.z0ByAcq={};
      if(!z.z0MethodByAcq)z.z0MethodByAcq={};
      z.z0ByAcq[key]=a.slices[idx].z;
      z.z0MethodByAcq[key]='visual';
    });
    if (!S.acqs.length) {
      S.fullPlan = S.writePlan = null;
      renderErrors(errs);
      updateCreateButton();
      return;
    }
    var base = {
      neighbors: nb === null ? 0 : nb, z0: z.z0, visualIndices: picks, z0ByAcq: z.z0ByAcq, z0MethodByAcq: z.z0MethodByAcq, z0Method: z.z0Method,
      templates: templates(), container: containerName(), existingNames: S.existing
    };
    S.fullPlan = C.buildPlan(S.acqs, base);
    S.writePlan = C.buildPlan(S.acqs, Object.assign({}, base, {
      selectedAcqs: S.acqs.filter(function (a) { return S.acqSel[a.key] !== false; }).map(function (a) { return a.key; }),
      selectedModulesByAcq: selectedModulesByAcq()
    }));
    errs = errs.concat(S.writePlan.errors);
    if (!tplOk && !errs.length) errs.push('Correggi i modelli dei nomi');
    if (errs.length) S.writePlan.errors = errs;
    renderErrors(errs);
    renderStrips();
    renderTable();
    var n = S.writePlan.items.length;
    $('planTotals').textContent = errs.length ? '' : (S.writePlan.totalFiles + ' file da copiare in ' + n + ' cartell' + (n === 1 ? 'a' : 'e') + ' acquisizione');
    updateCreateButton();
  }

  function renderErrors(errs) {
    var b = $('planErrors');
    b.hidden = !errs.length;
    b.textContent = errs.join(' \u2022 ');
  }

  // Una correzione locale ha precedenza sullo zero globale.
  var picks = new Map(), strips = new Map(), frames = new Map();
  function makeStrip(a) {
    var box = el('div',{class:'calibration'});
    var heading = el('strong',{text:'Acq ' + a.acqIndex + ' · Serie ' + (a.seriesNumber ?? '—') + ' · CTP682'});
    var status = el('span',{class:'reading'});
    var reset = el('button',{class:'small',text:'Ripristina serie',onclick:function(){
      picks.delete(a.key); rebuild();
    }});
    var cards = C.MODULES.map(function(m){
      var canvas=el('canvas',{width:224,height:224});
      var info=el('div'), label=el('div',{class:'frameMsg'});
      var card=el('div',{class:'slice'},[
        el('strong',{text:m.code+' · '+(m.offset?'+'+m.offset+' mm':'zero')}),
        el('div',{class:'film'},[canvas,label]),info]);
      return {card,canvas,info,label};
    });
    function choose(i) {
      if(S.busy) return;
      picks.set(a.key,Math.max(0,Math.min(a.n-1,i)));
      rebuild();
    }
    var slider=el('input',{type:'range',min:0,max:a.n-1,step:1,
      'aria-label':'Fetta zero CTP682 acquisizione '+a.acqIndex,
      oninput:function(){choose(Number(slider.value));}});
    var prev=el('button',{text:'−1',title:'Fetta precedente',onclick:function(){choose(+slider.value-1);}});
    var next=el('button',{text:'+1',title:'Fetta successiva',onclick:function(){choose(+slider.value+1);}});
    var use=el('button',{text:'Usa questa fetta',class:'small',onclick:function(){choose(+slider.value);}});
    var line=el('div',{class:'ruler'},[prev,slider,next,use,reset]);
    box.append(el('div',{class:'readout'},[heading,status]),el('div',{class:'films'},cards.map(c=>c.card)),line);
    $('calibrations').appendChild(box);
    return {box,cards,status,slider,prev,next,reset,use};
  }

  function displayFrame(c,rec,delay){
    var id=rec && rec.id;
    if(c.id===id && c.started) return;
    c.started=true; c.id=id;
    clearTimeout(c.timer);
    var ctx=c.canvas.getContext('2d');
    ctx.clearRect(0,0,224,224);
    c.label.textContent=!rec?'Fuori volume':!rec.uncompressed?'Pixel compressi':'Caricamento…';
    if(!rec || !rec.uncompressed) return;
    function paint(img){
      if(!c.canvas.isConnected || c.id!==id)return;
      c.label.textContent=img?'':'Immagine non disponibile';
      if(img)ctx.putImageData(img,0,0);
    }
    if(frames.has(id)){paint(frames.get(id));return;}
    c.timer=setTimeout(function(){
      var cache=frames;
      S.thumbQueue=S.thumbQueue.then(async function(){
        if(!c.canvas.isConnected || c.id!==id || cache!==frames)return;
        try{
          if(cache.has(id))return paint(cache.get(id));
          var d=await loadFull(rec);
          var rgba=P.thumbnailRGBA(d.buf,d.parsed,224,40,400);
          var img=rgba?new ImageData(rgba,224,224):null;
          if(cache.size>=80)cache.delete(cache.keys().next().value);
          cache.set(id,img);paint(img);
        }catch(e){paint(null);}
      });
    },delay);
  }

  function renderStrips(){
    $('calibrations').hidden=!S.fullPlan || !S.fullPlan.items.length;
    if(!S.fullPlan)return;
    S.fullPlan.items.forEach(function(it){
      var a=it.acq, key=a.key, local=picks.has(key);
      if(!strips.has(key))strips.set(key,makeStrip(a));
      var u=strips.get(key), ref=it.modules[0].center;
      var idx=local?picks.get(key):ref?a.slices.indexOf(ref):it.z0<a.zmin?0:a.n-1;
      var r=a.slices[idx];
      u.slider.value=idx;
      u.prev.disabled=idx===0;u.next.disabled=idx===a.n-1;
      u.reset.disabled=!local;u.use.disabled=local;
      u.status.textContent=(local?'Zero corretto':'Zero impostato')+' '+f2(it.z0)+' mm · Fetta '+(idx+1)+'/'+a.n+
        ' · Istanza '+(r.instanceNumber ?? '—')+' · z '+f2(r.z)+' mm'+(!ref?' · Zero fuori volume, scegli una fetta':'');
      u.slider.setAttribute('aria-valuetext',u.status.textContent);
      u.box.classList.toggle('adjusted',local);
      it.modules.forEach(function(m,j){
        var c=u.cards[j], rec=j===0?r:m.center;
        c.info.textContent=rec?'N. '+(rec.instanceNumber ?? '—')+' · '+f2(rec.z)+' mm':'Fuori volume';
        c.card.classList.toggle('excluded',S.modSel[key+'|'+m.module.code]===false || S.acqSel[key]===false);
        var show=!j || local || $('thumbs').checked;
        c.canvas.parentElement.hidden=!show;
        if(show)displayFrame(c,rec,j?240:45);
      });
    });
  }

  function renderTable() {
    var body = $('previewBody');
    body.textContent = '';
    var plan = S.fullPlan;
    if (!plan || !plan.items.length) {
      body.appendChild(el('tr', null, [el('td', { colspan: 13, class: 'empty', text: plan && plan.errors.length ? 'Correggi le impostazioni.' : 'Nessuna acquisizione CT assiale trovata.' })]));
      return;
    }
    var wmap = {};
    S.writePlan.items.forEach(function (it) { wmap[it.acq.key] = it; });
    var prefix = plan.container ? plan.container + '/' : '';
    plan.items.forEach(function (it) {
      var a = it.acq, on = S.acqSel[a.key] !== false, w = wmap[a.key];
      var folder = (w || it).folder;
      var nFiles = w ? w.files.length : 0;
      var badges = [];
      if (a.techniqueDiffers) badges.push(el('span', { class: 'badge warn', title: 'mAs o pitch diversi dalla maggioranza delle serie', text: 'tecnica diversa' }));
      var z0txt = 'z0 = ' + f2(it.z0) + ' mm (' + ({ 'auto-edge': 'auto', manual: 'manuale', visual:'visivo', 'default': 'predefinito' }[it.z0Method] || it.z0Method) + ')';
      body.appendChild(el('tr', { class: 'acq-row' + (on ? '' : ' off') }, [
        el('td', null, [el('input', { type: 'checkbox', checked: on, title: 'Includi questa acquisizione', onchange: function (e) { S.acqSel[a.key] = e.target.checked; rebuild(); } })]),
        el('td', null, ['Acq' + String(a.acqIndex).padStart(2, '0')].concat(badges)),
        el('td', { text: String(a.seriesNumber) }),
        el('td', { text: a.thickness + ' mm' }),
        el('td', { text: String(a.kv) }),
        el('td', { text: a.mAs + ' / ' + (a.pitch == null ? 'n/d' : a.pitch.toFixed(3)) }),
        el('td', { text: String(a.n) }),
        el('td', { class: 'mono', text: f2(a.zmin) + ' .. ' + f2(a.zmax) }),
        el('td', { class: 'mono', text: z0txt }),
        el('td', { class: 'mono dest', text: prefix + folder + '/' }),
        el('td', { text: on ? nFiles + ' file' : '-' }),
        el('td'),
        el('td', { class: 'warnings', text: (!picks.has(a.key) && S.z0Auto[a.key] && z0Mode() === 'auto' ? S.z0Auto[a.key].warnings : []).join('; ') })
      ]));
      it.modules.forEach(function (m) {
        var mk = a.key + '|' + m.module.code, mOn = S.modSel[mk] !== false;
        var wm = w && w.modules.filter(function (x) { return x.module.code === m.module.code; })[0];
        var shown = wm || m;
        body.appendChild(el('tr', { class: 'mod-row' + (on && mOn ? '' : ' off') }, [
          el('td', null, [el('input', { type: 'checkbox', checked: mOn, disabled: !m.center, title: 'Includi questo modulo',
            onchange: function (e) { S.modSel[mk] = e.target.checked; rebuild(); } })]),
          el('td'), el('td'), el('td'), el('td'), el('td'), el('td'),
          el('td', { class: 'mono', text: 'nominale ' + f2(m.nominalZ) }),
          el('td', null, [el('div', { class: 'mod-cell' }, [el('div', null, [
            el('div', { class: 'mod-code', text: m.module.code }),
            el('div', { class: 'mod-desc', text: MOD_DESC[m.module.code] })
          ])])]),
          el('td', { class: 'mono dest', text: shown.dest && shown.dest.length ? shown.dest.map(function (d) { return d.destName; }).join('\n') : '-' }),
          el('td', { class: 'mono', text: m.files.length ? m.files.map(function (f) { return f.instanceNumber === m.center.instanceNumber ? '[' + f.instanceNumber + ']' : f.instanceNumber; }).join(' ') : '-' }),
          el('td', { class: 'mono', text: m.files.map(function (f) { return f.z.toFixed(2); }).join(' ') + (m.offsetMm == null ? '' : '  (centro ' + (m.offsetMm >= 0 ? '+' : '') + m.offsetMm.toFixed(2) + ')') }),
          el('td', { class: 'warnings', text: m.warnings.join('; ') })
        ]));
      });
    });
  }

  // ---------- miniature ----------
  async function loadFull(rec) {
    var f = await S.handles.get(rec.id).getFile();
    var buf = await f.arrayBuffer();
    return { buf: buf, parsed: P.parseDicom(buf) };
  }
  // ---------- scansione ----------
  async function refreshExisting() {
    S.existing = [];
    if (!S.output) return;
    var c = containerName() ? C.sanitizeSegment(containerName()) : '';
    try {
      if (!c) S.existing = await F.listNames(S.output);
      else if (await F.exists(S.output, c)) S.existing = await F.listNames(await S.output.getDirectoryHandle(c));
    } catch (e) {
      log('Impossibile leggere la cartella contenitore "' + c + '": ' + e.message, 'w');
    }
  }

  async function readRecord(entry) {
    var file = await entry.handle.getFile();
    var head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
    if (entry.checkSignature && (head.length < 132 || head[128] !== 68 ||
        head[129] !== 73 || head[130] !== 67 || head[131] !== 77)) return null;
    var parsed;
    for (;;) {
      try {
        parsed = P.parseDicom(head.buffer, { partial: file.size > head.length });
        break;
      } catch (e) {
        if (!(e instanceof RangeError) || head.length >= file.size || S.cancel) throw e;
        // Estendi il buffer senza rileggere i blocchi già ricevuti.
        var end = Math.min(file.size, head.length * 4);
        var tail = await file.slice(head.length, end).arrayBuffer();
        var next = new Uint8Array(end);
        next.set(head); next.set(new Uint8Array(tail), head.length);
        head = next;
      }
    }
    var rec = P.toRecord(parsed, entry.name, file.size);
    rec.id = entry.relPath;
    return rec;
  }

  async function scan() {
    setBusy(true);
    var started = performance.now();
    $('previewBody').textContent = '';
    $('planTotals').textContent = '';
    S.fullPlan = S.writePlan = null;
    $('folderInfo').textContent = 'Scansione in corso · ' + S.root.name;
    strips.clear(); picks.clear(); frames=new Map();
    $('calibrations').replaceChildren();
    S.records = []; S.handles = new Map(); S.acqs = []; S.z0Auto = {}; S.acqSel = {}; S.modSel = {};
    S.thumbCache = new Map(); S.nonDicom = 0; S.cancel = false;
    var prog = $('scanProgress');
    prog.hidden = false; prog.value = 0;
    $('scanSummary').hidden = true;
    try {
      log('Scansione di "' + S.root.name + '"...');
      var entries = [], skip = containerName() ? [C.sanitizeSegment(containerName())] : [];
      prog.removeAttribute('value');
      for await (var e of F.scanFolder(S.root, { skipNames: skip, deferSignature: true })) {
        if (S.cancel) break;
        entries.push(e);
        if (entries.length % 50 === 0) $('folderInfo').textContent = 'Ricerca · ' + entries.length + ' file';
      }
      // Mantieni vicine le immagini della stessa serie sul supporto ottico.
      var order = new Intl.Collator('it', { numeric: true });
      entries.sort(function (a,b) { return order.compare(a.relPath,b.relPath); });
      prog.value = 0;
      $('folderInfo').textContent = 'Lettura intestazioni · ' + entries.length + ' file';
      if (skip.length) log('Cartella "' + skip[0] + '" esclusa dalla scansione (output).');
      log(entries.length + ' file DICOM candidati.');
      prog.max = Math.max(1, entries.length);
      var done = 0;
      await pool(entries, CONCURRENCY, async function (en) {
        if (S.cancel) return;
        try {
          var r = await readRecord(en);
          if (!r) return;
          S.records.push(r); S.handles.set(r.id, en.handle);
          r.warnings.forEach(function (w) { log(en.relPath + ': ' + w, 'w'); });
        } catch (err) {
          S.nonDicom++;
          log('Ignorato (non leggibile come DICOM): ' + en.relPath + ' - ' + err.message, 'w');
        } finally {
          prog.value = ++done;
          if (done % 10 === 0 || done === entries.length)
            $('folderInfo').textContent = 'Intestazioni · ' + done + ' / ' + entries.length;
        }
      });
      if (S.cancel) { log('Scansione annullata.', 'w'); return; }
      var cl = C.classifyRecords(S.records);
      S.excluded = cl.excluded;
      S.acqs = C.groupAcquisitions(cl.kept);
      var reasons = {};
      cl.excluded.forEach(function (x) { reasons[x.reason] = (reasons[x.reason] || 0) + 1; });
      Object.keys(reasons).forEach(function (k) { log('Esclusi ' + reasons[k] + ' file: ' + k); });
      var pn = S.records.length ? S.records[0].patientName : '';
      if (pn) log('Paziente/fantoccio: ' + pn);
      S.acqs.forEach(function (a) {
        log('Acq' + String(a.acqIndex).padStart(2, '0') + ': serie ' + a.seriesNumber + ', ' + a.n + ' fette, ' + a.thickness + ' mm, ' +
          a.kv + ' kV, ' + a.mAs + ' mAs, z ' + f2(a.zmin) + '..' + f2(a.zmax) + (a.techniqueDiffers ? ' (tecnica diversa)' : ''));
        S.acqSel[a.key] = true;
        C.MODULES.forEach(function (m) { S.modSel[a.key + '|' + m.code] = $('mod_' + m.code).checked; });
      });
      await estimateAllZ0();
      if (S.cancel) return;
      renderSummary(entries.length, cl);
      $('folderInfo').textContent += ' · ' + ((performance.now()-started)/1000).toFixed(1) + ' s';
      await refreshExisting();
      rebuild();
    } catch (err) {
      $('folderInfo').textContent = 'Scansione non riuscita. ' + err.message;
      log('Errore durante la scansione: ' + err.message, 'e');
    } finally {
      if (S.cancel) {
        S.acqs = []; S.fullPlan = S.writePlan = null;
        $('folderInfo').textContent = 'Scansione annullata';
      }
      prog.hidden = true;
      setBusy(false);
    }
  }

  async function estimateAllZ0() {
    for (var i = 0; i < S.acqs.length; i++) {
      var a = S.acqs[i];
      if (S.cancel) return;
      $('folderInfo').textContent = 'Stima z0 · serie ' + (i+1) + ' / ' + S.acqs.length;
      var r = await C.estimateZ0(a, async function (s) {
        if (S.cancel || !s.uncompressed) return null;
        var d = await loadFull(s);
        return P.centralRoiMean(d.buf, d.parsed, 40);
      });
      S.z0Auto[a.key] = r;
      log('z0 serie ' + a.seriesNumber + ': ' + f2(r.z0) + ' mm (' + (r.method === 'auto-edge' ? 'stima dal bordo del fantoccio' : 'predefinito') + ')' +
        (r.warnings.length ? ' - ' + r.warnings.join('; ') : ''), r.warnings.length ? 'w' : '');
    }
  }

  function renderSummary(nCand, cl) {
    var s = $('scanSummary');
    s.textContent = '';
    function chip(label, v) { s.appendChild(el('span', { class: 'chip' }, [label + ': ', el('b', { text: String(v) })])); }
    chip('File DICOM', S.records.length);
    chip('CT assiali utili', cl.kept.length);
    chip('Esclusi (scout, secondarie, SR, ...)', cl.excluded.length);
    if (S.nonDicom) chip('Non leggibili', S.nonDicom);
    chip('Acquisizioni', S.acqs.length);
    s.hidden = false;
    var dv = $('divergence'), diff = S.acqs.filter(function (a) { return a.techniqueDiffers; });
    var msgs = [];
    if (S.acqs.length !== 3) msgs.push('Trovate ' + S.acqs.length + ' serie CT assiali (attese 3 acquisizioni).');
    if (diff.length) msgs.push('Tecnica diversa dalle altre (mAs/pitch): serie ' + diff.map(function (a) { return a.seriesNumber + ' (' + a.mAs + ' mAs, pitch ' + (a.pitch == null ? 'n/d' : a.pitch.toFixed(3)) + ')'; }).join(', ') +
      '. Togli la spunta se non deve essere analizzata.');
    dv.hidden = !msgs.length;
    dv.textContent = msgs.join(' ');
    $('folderInfo').textContent = S.root.name + '  \u2014  ' + nCand + ' file candidati';
  }

  // ---------- scrittura ----------
  async function createFolders() {
    if (S.busy || !S.root || !S.output) return;
    var dest = S.output;
    setBusy(true);
    S.cancel = false;
    try {
      await refreshExisting();
      rebuild();
      var plan = S.writePlan;
      if (!plan || plan.errors.length || !plan.totalFiles) return;
      var where = plan.container ? '"' + dest.name + '/' + plan.container + '"' : '"' + dest.name + '"';
      var ok = window.confirm(plan.totalFiles + ' file verranno COPIATI in ' + plan.items.length + ' cartelle acquisizione dentro ' + where +
        '.\nNessun file originale verra\' modificato, spostato o cancellato.\n\nProcedere?');
      if (!ok) return;
      if (!(await F.ensurePermission(dest))) { log('Permesso di scrittura negato.', 'e'); return; }
      var prog = $('writeProgress'), done = 0, nErr = 0;
      prog.max = plan.totalFiles; prog.value = 0;
      var tpl = templates(), nb = neighbors();
      if (S.cancel) return;
      var container = await F.getContainer(dest, plan.container);
      for (var i = 0; i < plan.items.length && !S.cancel; i++) {
        var it = plan.items[i], errors = [];
        var ad = await F.createUniqueDir(container, it.folder);
        if (ad.name !== it.folder) { log('La cartella ' + it.folder + ' esiste gia\': uso ' + ad.name, 'w'); it.folder = ad.name; }
        log('Cartella ' + (plan.container ? plan.container + '/' : '') + it.folder);
        for (var k = 0; k < it.files.length; k++) {
          if (S.cancel) break;
          var d = it.files[k];
          try {
            var res = await F.copyFile(S.handles.get(d.record.id), ad.handle, d.destName);
            if (res.name !== d.destName) { log('File gia\' presente, copiato come ' + res.name, 'w'); d.destName = res.name; }
            log('  ' + d.modules.join('+') + ': istanza ' + d.record.instanceNumber + ' (z ' + f2(d.record.z) + ') -> ' + d.destName);
          } catch (err) {
            nErr++;
            errors.push({ file: d.record.name, modules: d.modules, error: String(err.message || err) });
            log('Errore copia ' + d.record.name + ': ' + err.message, 'e');
          }
          prog.value = ++done;
        }
        if (S.cancel) errors.push({ error: 'Operazione annullata dall\'utente: cartella incompleta' });
        var manifest = C.buildManifest(it, { sourceFolderName: S.root.name, templates: tpl, container: plan.container, neighbors: nb, errors: errors });
        var mname = await F.writeText(ad.handle, 'manifest.json', C.toAsciiJson(manifest));
        log('  ' + mname + ' scritto', 's');
      }
      if (S.cancel) log('Operazione annullata: ' + done + ' file copiati.', 'w');
      else log('Completato: ' + (done - nErr) + ' file copiati, ' + nErr + ' errori.', nErr ? 'w' : 's');
    } catch (err) {
      log('Errore: ' + err.message + (err.name === 'TypeMismatchError' ? ' (esiste un file con il nome del contenitore)' : ''), 'e');
    } finally {
      setBusy(false);
      await refreshExisting();
      rebuild();
    }
  }

  // ---------- avvio ----------
  function init() {
    $('version').textContent = 'v' + C.VERSION;
    $('tplAcq').value = C.DEFAULT_TEMPLATES.acq;
    $('tplContainer').value = C.DEFAULT_TEMPLATES.container;
    var mt = $('moduleToggles');
    C.MODULES.forEach(function (m) {
      mt.appendChild(el('label', { class: 'inline' }, [
        el('input', { type: 'checkbox', id: 'mod_' + m.code, checked: true, onchange: function (e) {
          S.acqs.forEach(function (a) { S.modSel[a.key + '|' + m.code] = e.target.checked; });
          rebuild();
        } }),
        m.code + ' \u2014 ' + MOD_DESC[m.code]
      ]));
    });
    if (!F.isSupported()) {
      $('unsupported').hidden = false;
      $('btnOutput').disabled = true;
      $('btnPick').disabled = true;
      $('btnCreate').disabled = true;
    }
    $('btnPick').addEventListener('click', async function () {
      try { S.root = await F.pickFolder(); }
      catch (e) { if (e.name !== 'AbortError') { $('folderInfo').textContent = 'Selezione non riuscita. ' + e.message; log('Errore selezione cartella: ' + e.message, 'e'); } return; }
      $('folderInfo').textContent = S.root.name;
      await scan();
    });
    $('btnOutput').addEventListener('click', async function () {
      try {
        S.output = await F.pickOutputFolder();
      } catch (e) {
        if (e.name !== 'AbortError') { $('outputInfo').textContent = 'Selezione non riuscita. ' + e.message; log('Errore selezione destinazione: ' + e.message, 'e'); }
        return;
      }
      $('outputInfo').textContent = S.output.name;
      await refreshExisting();
      rebuild();
    });
    $('btnCreate').addEventListener('click', createFolders);
    $('btnCancel').addEventListener('click', function () { S.cancel = true; log('Annullamento richiesto...', 'w'); });
    $('btnCopyLog').addEventListener('click', function () {
      var t = $('log').textContent;
      if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { log('Registro copiato negli appunti.', 's'); });
    });
    $('btnResetTpl').addEventListener('click', function () {
      $('tplAcq').value = C.DEFAULT_TEMPLATES.acq;
      $('tplContainer').value = C.DEFAULT_TEMPLATES.container;
      refreshExisting().then(rebuild);
    });
    ['neighbors', 'z0', 'tplAcq'].forEach(function (id) { $(id).addEventListener('input', rebuild); });
    $('thumbs').addEventListener('change', rebuild);
    var t = null;
    $('tplContainer').addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () { refreshExisting().then(rebuild); }, 250);
    });
    document.querySelectorAll('input[name=z0mode]').forEach(function (r) {
      r.addEventListener('change', function () { $('z0').disabled = z0Mode() !== 'manual'; rebuild(); });
    });
    rebuild();
  }

  if (!C || !P || !F) {
    $('startup').textContent = 'File mancanti in js/ — ' + [!C && 'catphan-core.js', !P && 'dicom-parser.js', !F && 'fs-writer.js'].filter(Boolean).join(', ');
    return;
  }
  init();
  $('startup').hidden = true;

})();
