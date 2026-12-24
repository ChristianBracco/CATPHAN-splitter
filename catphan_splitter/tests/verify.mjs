// Verifica con bun sui DICOM reali. Uso: bun run catphan_splitter/tests/verify.mjs [parser|core|all] [cartella_dicom]
// Scrive SOLO in %TEMP%\catphan_verify. Sola lettura sulla cartella dei dati.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const P = require('../js/dicom-parser.js');
const C = require('../js/catphan-core.js');

const mode = process.argv[2] || 'all';
const srcDir = path.resolve(process.argv[3] || path.join(here, '..', '..'));
const tmp = path.join(os.tmpdir(), 'catphan_verify');
const outRoot = path.join(tmp, 'out');
fs.mkdirSync(tmp, { recursive: true });

let failures = 0, checks = 0;
const planLines = [];
function check(cond, msg) { checks++; if (!cond) { failures++; console.log('FAIL: ' + msg); } else console.log('ok:   ' + msg); }
function eq(a, b, msg) { check(JSON.stringify(a) === JSON.stringify(b), msg + ' (' + JSON.stringify(a) + (JSON.stringify(a) === JSON.stringify(b) ? '' : ' != ' + JSON.stringify(b)) + ')'); }

function snapshot(dir) {
  const m = {};
  for (const n of fs.readdirSync(dir)) { const s = fs.statSync(path.join(dir, n)); m[n] = s.isDirectory() ? 'dir' : s.size + ':' + s.mtimeMs; }
  return m;
}
const before = snapshot(srcDir);
const dcmFiles = fs.readdirSync(srcDir).filter(n => n.toLowerCase().endsWith('.dcm')).sort();

// ---- parsing (come fa l'app: prima 256 KB, poi file intero se troncato) ----
const records = [], bufs = new Map(), parsedMap = new Map();
let retried = 0;
for (const n of dcmFiles) {
  const full = fs.readFileSync(path.join(srcDir, n));
  let parsed;
  const head = full.subarray(0, 256 * 1024);
  try { parsed = P.parseDicom(head, { partial: head.length < full.length }); }
  catch (e) { if (e instanceof RangeError) { retried++; parsed = P.parseDicom(full); } else throw e; }
  const rec = P.toRecord(parsed, n, full.length);
  records.push(rec); bufs.set(n, full); parsedMap.set(n, parsed);
}
console.log('file .dcm: ' + dcmFiles.length + ', riletti interi: ' + retried);

// ---- passo parser ----
function stepParser() {
  console.log('\n== PARSER ==');
  check(dcmFiles.length === 328, '328 file .dcm');
  const bySeries = {};
  records.forEach(r => { const k = r.modality + ':' + r.seriesNumber; bySeries[k] = (bySeries[k] || 0) + 1; });
  eq(bySeries, { 'CT:100': 1, 'CT:201': 59, 'CT:301': 51, 'CT:401': 85, 'CT:501': 127, 'CT:601': 4, 'SR:5000': 1 }, 'conteggi per serie');
  check(records.every(r => r.transferSyntax === '1.2.840.10008.1.2'), 'tutti Implicit VR LE');
  const refPath = path.join(tmp, 'ref.json');
  if (fs.existsSync(refPath)) {
    const ref = JSON.parse(fs.readFileSync(refPath, 'utf8')), byName = new Map(records.map(r => [r.name, r]));
    let bad = 0;
    for (const x of ref) {
      const r = byName.get(x.name);
      if (!r || r.seriesNumber !== x.series || r.instanceNumber !== x.instance || r.modality !== x.modality ||
        r.acqNumber !== x.acq || r.seriesUid !== x.seriesUid ||
        (x.z !== null && (!r.ipp || Math.abs(r.ipp[2] - x.z) > 1e-9))) bad++;
    }
    check(ref.length === records.length && bad === 0, 'confronto con pydicom (serie, istanza, IPP z, acq, UID): ' + ref.length + ' file, differenze ' + bad);
    const axial = records.filter(r => [201, 301, 401, 501].includes(r.seriesNumber));
    check(axial.every(r => r.z === r.ipp[2] && Math.abs(r.z - r.sliceLocation) < 1e-6), 'serie assiali: z = IPP[2] = SliceLocation');
  } else console.log('NOTA: ref.json assente, confronto pydicom saltato (eseguire ref_dump.py)');
  // parser: robustezza su Explicit VR LE e buffer troncato
  const ex = makeExplicitLE();
  const pe = P.parseDicom(ex);
  eq([pe.tags.Modality, pe.tags.InstanceNumber, pe.tags.ImagePositionPatient], ['CT', 7, [1, 2, 3.5]], 'parser Explicit VR LE sintetico (con SQ a lunghezza indefinita)');
  let thrown = false; try { P.parseDicom(full0().subarray(0, 300), { partial: true }); } catch (e) { thrown = e instanceof RangeError; }
  check(thrown, 'buffer troncato -> RangeError');
}
function full0() { return bufs.get(dcmFiles[0]); }

function makeExplicitLE() {
  const parts = [];
  const u16 = v => [v & 255, v >> 8], u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  const asc = s => [...s].map(c => c.charCodeAt(0));
  const el = (g, e, vr, val, long) => {
    let v = typeof val === 'string' ? asc(val.length % 2 ? val + ' ' : val) : val;
    return [...u16(g), ...u16(e), ...asc(vr), ...(long ? [0, 0, ...u32(v.length)] : u16(v.length)), ...v];
  };
  const pre = new Array(128).fill(0).concat(asc('DICM'));
  const meta = el(2, 0x10, 'UI', '1.2.840.10008.1.2.1');
  parts.push(...pre, ...el(2, 0, 'UL', u32(meta.length)), ...meta);
  parts.push(...el(8, 0x60, 'CS', 'CT'));
  // sequenza a lunghezza indefinita con un item contenente un elemento
  parts.push(0x08, 0x00, 0x15, 0x11, ...asc('SQ'), 0, 0, 255, 255, 255, 255,
    0xFE, 0xFF, 0x00, 0xE0, 255, 255, 255, 255, ...el(8, 0x1150, 'UI', '1.2'), 0xFE, 0xFF, 0x0D, 0xE0, 0, 0, 0, 0,
    0xFE, 0xFF, 0xDD, 0xE0, 0, 0, 0, 0);
  parts.push(...el(0x20, 0x13, 'IS', '7'));
  parts.push(...el(0x20, 0x32, 'DS', '1\\2\\3.5'));
  return new Uint8Array(parts);
}

// ---- passo core ----
const EXPECT = { // serie -> [centro CTP682, CTP714, CTP515, CTP721, CTP712] (istanze centrali, tabella piano sez. 4)
  201: [13, 21, 29, 37, 45], 301: [9, 17, 25, 33, 41], 401: [15, 28, 41, 55, 68], 501: [22, 42, 62, 82, 102]
};
const EXPECT_NAMES = {
  201: 'Acq01_120kV_5p0mm_20261210_161542', 301: 'Acq02_120kV_5p0mm_20261210_161844',
  401: 'Acq03_120kV_3p0mm_20261210_162056', 501: 'Acq04_120kV_2p0mm_20261210_162216'
};

async function stepCore() {
  console.log('\n== CORE ==');
  const { kept, excluded } = C.classifyRecords(records);
  check(kept.length === 322 && excluded.length === 6, 'classificazione: 322 CT assiali, 6 esclusi (1 localizer, 4 secondarie, 1 SR); esclusi=' + excluded.length);
  const reasons = {}; excluded.forEach(e => reasons[e.reason] = (reasons[e.reason] || 0) + 1);
  console.log('      motivi esclusione: ' + JSON.stringify(reasons));
  const acqs = C.groupAcquisitions(kept);
  eq(acqs.map(a => a.seriesNumber), [201, 301, 401, 501], 'quattro acquisizioni assiali, ordine per AcquisitionNumber');
  eq(acqs.map(a => a.acqIndex), [1, 2, 3, 4], 'indici Acq 1..4');
  eq(acqs.map(a => a.n), [59, 51, 85, 127], 'fette per acquisizione');
  eq(acqs.map(a => a.techniqueDiffers), [true, false, false, false], 'flag "tecnica diversa" solo sulla 201');
  eq(acqs.map(a => a.thickness), [5, 5, 3, 2], 'spessori');
  console.log('      mA/mAs/pitch: ' + acqs.map(a => a.seriesNumber + ':' + a.mA + '/' + a.mAs + '/' + (a.pitch == null ? 'n/d' : a.pitch.toFixed(3))).join('  '));

  // stima z0 reale
  const z0s = {};
  for (const a of acqs) {
    const r = await C.estimateZ0(a, s => P.centralRoiMean(bufs.get(s.name), parsedMap.get(s.name), 40));
    z0s[a.key] = r.z0;
    console.log('      z0 auto serie ' + a.seriesNumber + ': ' + r.z0 + ' (' + r.method + ')');
    check(r.method === 'auto-edge' && Math.abs(r.z0) < 0.15, 'stima z0 automatica serie ' + a.seriesNumber + ' ~ 0');
  }

  // centri con N=0, z0=0
  for (const a of acqs) {
    const loc = C.locateModules(a, { z0: 0, neighbors: 0 });
    eq(loc.map(m => m.center.instanceNumber), EXPECT[a.seriesNumber], 'istanze centrali serie ' + a.seriesNumber);
    eq(loc.map(m => m.files.length), [1, 1, 1, 1, 1], 'N=0: una fetta per modulo, serie ' + a.seriesNumber);
  }
  // esempi del piano con N=2
  const a301 = acqs[1], a501 = acqs[3];
  const l301 = C.locateModules(a301, { z0: 0, neighbors: 2 });
  eq(l301[4].files.map(f => f.instanceNumber), [39, 40, 41, 42, 43], 'serie 301 CTP712 N=2 = inst 39..43');
  const l501 = C.locateModules(a501, { z0: 0, neighbors: 2 });
  eq(l501[0].files.map(f => f.instanceNumber), [20, 21, 22, 23, 24], 'serie 501 CTP682 N=2 = inst 20..24');
  // z0 auto vs 0 danno gli stessi centri
  for (const a of acqs) {
    const l = C.locateModules(a, { z0: z0s[a.key], neighbors: 0 });
    eq(l.map(m => m.center.instanceNumber), EXPECT[a.seriesNumber], 'centri con z0 auto uguali alla tabella, serie ' + a.seriesNumber);
  }
  // avvisi: modulo fuori volume
  const far = C.locateModules(a301, { z0: 100, neighbors: 2 });
  check(far.some(m => m.center === null && m.warnings.length), 'avviso se il modulo cade fuori dal volume (z0=100)');

  // sanitizzazione, token, collisioni
  eq(C.sanitizeSegment('Acq 1: x*y.'), 'Acq_1_x_y', 'sanitizzazione "Acq 1: x*y."');
  eq(C.sanitizeSegment('CON'), 'X_CON', 'nome riservato CON');
  eq(C.sanitizeSegment('Caffè Ångström/Zoë'), 'Caffe_Angstrom_Zoe', 'rimozione diacritici');
  eq(C.sanitizeSegment('a'.repeat(100)).length, 64, 'lunghezza massima 64');
  eq(C.sanitizeSegment('...'), 'unnamed', 'segmento vuoto');
  let err = null; try { C.expandTemplate('{foo}', C.tokenValues(a301)); } catch (e) { err = e.message; }
  check(err && err.indexOf('{foo}') >= 0, 'token sconosciuto -> errore');
  const ex = new Set(); eq([C.uniqueName(ex, 'A'), C.uniqueName(ex, 'a'), C.uniqueName(ex, 'A')], ['A', 'a_02', 'A_03'], 'collisioni nome (case-insensitive) _02,_03');
  const exf = new Set(); eq([C.uniqueFileName(exf, 'x.dcm'), C.uniqueFileName(exf, 'x.dcm')], ['x.dcm', 'x_02.dcm'], 'collisioni file prima dell\'estensione');
  const pBad = C.buildPlan(acqs, { templates: { acq: 'A{zzz}' } });
  check(pBad.errors.length === 1 && pBad.items.length === 0, 'piano: token non valido segnalato');
  const pCol = C.buildPlan(acqs, { z0: 0, neighbors: 2, existingNames: ['acq02_120kv_5p0mm_20261210_161844'] });
  check(pCol.items[1].folder === EXPECT_NAMES[301] + '_02', 'cartella gia\' esistente (case-insensitive) -> suffisso _02: ' + pCol.items[1].folder);
  const pSame = C.buildPlan(acqs, { z0: 0, neighbors: 2, templates: { acq: 'Acq{acq}' } });
  check(pSame.items.length === 4, 'piano con modello semplice');
  const pDup = C.buildPlan(acqs, { z0: 0, neighbors: 2, templates: { acq: 'same' } });
  const pDef = C.buildPlan(acqs, { z0: 0 });
  eq(pDef.totalFiles, 20, 'default (neighbors non indicato) = solo fetta centrale: 5 moduli x 4 serie');
  const pBig = C.buildPlan([acqs[1]], { z0: 0, neighbors: 10 });
  check(new Set(pBig.items[0].files.map(f => f.destName)).size === pBig.items[0].files.length, 'N=10: nessun file duplicato nella cartella serie');
  eq(pDup.items.map(i => i.folder), ['same', 'same_02', 'same_03', 'same_04'], 'collisione tra acquisizioni con stesso nome calcolato');

  const dupCl = C.classifyRecords(records.concat([Object.assign({}, kept[0], { name: 'copia.dcm' })]));
  check(dupCl.kept.length === 322 && dupCl.excluded.some(x => x.record.name === 'copia.dcm'), 'SOPInstanceUID duplicato escluso');
  const byAcq = {}; acqs.forEach((a, i) => byAcq[a.key] = i === 0 ? [] : (i === 1 ? ['CTP712'] : undefined));
  const pBy = C.buildPlan(acqs, { neighbors: 2, selectedModulesByAcq: byAcq });
  eq(pBy.items.map(i => i.acq.seriesNumber + ':' + i.modules.map(m => m.module.code).join('+')),
    ['301:CTP712', '401:CTP682+CTP714+CTP515+CTP721+CTP712', '501:CTP682+CTP714+CTP515+CTP721+CTP712'], 'selezione moduli per acquisizione (201 nessuno -> esclusa)');
  check(/\\u00e8/.test(C.toAsciiJson({ x: 'è' })), 'manifest: non-ASCII escapato');

  // piano completo e copia simulata
  const scenarios = [
    { label: 'N=0 tutte', opt: { neighbors: 0 }, files: 20 },
    { label: 'N=2 tutte', opt: { neighbors: 2 }, files: 100 },
    { label: 'N=3 tutte', opt: { neighbors: 3 }, files: 140 },
    { label: 'N=2 solo 301/401/501', opt: { neighbors: 2, only: [301, 401, 501] }, files: 75 },
    { label: 'N=2 senza CTP721', opt: { neighbors: 2, mods: ['CTP682', 'CTP714', 'CTP515', 'CTP712'] }, files: 80 }
  ];
  fs.rmSync(outRoot, { recursive: true, force: true });
  for (const sc of scenarios) {
    const sel = sc.opt.only ? acqs.filter(a => sc.opt.only.indexOf(a.seriesNumber) >= 0).map(a => a.key) : undefined;
    const plan = C.buildPlan(acqs, { z0: 0, neighbors: sc.opt.neighbors, selectedAcqs: sel, selectedModules: sc.opt.mods, container: 'AutoQA_Input' });
    check(plan.errors.length === 0, sc.label + ': piano senza errori');
    eq(plan.totalFiles, sc.files, sc.label + ': file totali pianificati');
    const root = path.join(outRoot, sc.label.replace(/[^A-Za-z0-9]+/g, '_'));
    let copied = 0, allOk = true, nameOk = true;
    planLines.push('# ' + sc.label + '  (totale file ' + plan.totalFiles + ')');
    for (const it of plan.items) {
      const ad = path.join(root, plan.container, it.folder);
      if (!/^[A-Za-z0-9_-]+$/.test(it.folder)) nameOk = false;
      planLines.push(plan.container + '/' + it.folder + '   (serie ' + it.acq.seriesNumber + ', z0=' + it.z0 + ')');
      fs.mkdirSync(ad, { recursive: true });
      for (const m of it.modules) {
        planLines.push('    ' + m.module.code + '  centro inst ' + (m.center && m.center.instanceNumber) + ' (z ' + (m.center && m.center.z.toFixed(2)) + ', off ' + (m.offsetMm == null ? 'n/d' : m.offsetMm.toFixed(2)) + ')  istanze ' +
          m.dest.map(d => d.record.instanceNumber).join(',') + '  -> ' + m.dest.map(d => d.destName).join(', '));
      }
      for (const d of it.files) {
        const dst = path.join(ad, d.destName);
        if (fs.existsSync(dst)) { allOk = false; continue; }
        fs.copyFileSync(path.join(srcDir, d.record.name), dst, fs.constants.COPYFILE_EXCL);
        copied++;
        if (Buffer.compare(fs.readFileSync(dst), bufs.get(d.record.name)) !== 0) allOk = false;
      }
      // struttura piatta: solo file nella cartella serie, nessuna sottocartella
      const entries = fs.readdirSync(ad, { withFileTypes: true });
      if (entries.some(e => e.isDirectory())) { allOk = false; console.log('      sottocartelle inattese in ' + it.folder); }
      const mf = C.buildManifest(it, { sourceFolderName: path.basename(srcDir), neighbors: sc.opt.neighbors, container: plan.container, created: new Date().toISOString() });
      const mfPath = path.join(ad, 'manifest.json');
      fs.writeFileSync(mfPath, C.toAsciiJson(mf), { flag: 'wx' });
      const back = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
      if (back.files.length !== it.files.length) allOk = false;
      for (const f of back.files) {
        const rec = records.find(r => r.name === f.source_name);
        if (!rec || rec.instanceNumber !== f.instance || Math.abs(rec.z - f.z_mm) > 1e-3 || !f.modules.length ||
          !fs.existsSync(path.join(ad, f.dest_name))) allOk = false;
      }
      for (const m of back.modules) if (!m.files.every(n => back.files.some(f => f.dest_name === n))) allOk = false;
      if (!/^[\x20-\x7e\n]*$/.test(fs.readFileSync(mfPath, 'utf8'))) allOk = false;
    }
    eq(copied, sc.files, sc.label + ': file copiati');
    check(allOk, sc.label + ': copie identiche byte a byte, manifest valido e coerente (istanze, z, ASCII)');
    check(nameOk, sc.label + ': nomi cartelle ASCII ^[A-Za-z0-9_-]+$');
    if (sc.label === 'N=0 tutte') {
      eq(plan.items.map(i => i.folder), [201, 301, 401, 501].map(s => EXPECT_NAMES[s]), 'nomi cartelle serie');
      const names = plan.items.map(i => i.folder);
      check(new Set(names).size === 4 && names.join() === names.slice().sort().join(), 'nomi univoci e ordinati alfabeticamente = cronologico');
      for (const it of plan.items) {
        const onDisk = fs.readdirSync(path.join(root, plan.container, it.folder)).filter(n => n !== 'manifest.json');
        eq(onDisk.length, 5, 'serie ' + it.acq.seriesNumber + ': 5 fette su disco (una per modulo) + manifest');
        eq(it.files.map(f => f.record.instanceNumber), EXPECT[it.acq.seriesNumber], 'serie ' + it.acq.seriesNumber + ': istanze copiate = fette centrali');
      }
    }
    if (sc.label === 'N=2 tutte') {
      eq(plan.items[1].modules[4].dest.map(d => d.record.instanceNumber), [39, 40, 41, 42, 43], 'N=2: 301/CTP712 = inst 39..43');
    }
  }
  fs.writeFileSync(path.join(tmp, 'plan.txt'), planLines.join('\n') + '\n');
  console.log('      piano scritto in ' + path.join(tmp, 'plan.txt'));
}

function stepIntegrity() {
  console.log('\n== INTEGRITA\' ORIGINALI ==');
  const after = snapshot(srcDir);
  eq(after, before, 'cartella dati invariata (nomi, dimensioni, mtime, nessun nuovo file)');
  check(Object.keys(after).filter(n => !n.startsWith('.') && n !== 'catphan_splitter').length === 329, '329 file nella cartella dati (328 dcm + PDF)');
}

try {
  if (mode === 'parser' || mode === 'all') stepParser();
  if (mode === 'core' || mode === 'all') await stepCore();
  stepIntegrity();
} catch (e) { failures++; console.log('ERRORE: ' + (e && e.stack || e)); }
console.log('\n' + checks + ' controlli, ' + failures + ' falliti');
if (failures) { console.log('SOME CHECKS FAILED'); process.exit(1); }
console.log('ALL CHECKS PASSED');
