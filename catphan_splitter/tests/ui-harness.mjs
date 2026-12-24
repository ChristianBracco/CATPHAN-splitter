// Test dell'interfaccia in Chrome headless con una finta File System Access API (tests/ui-mock.js).
// Uso: bun run catphan_splitter/tests/ui-harness.mjs [cartella_dicom]
// Il server bun serve l'app e i DICOM in sola lettura; le scritture dell'app restano nella memoria del browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const srcDir = path.resolve(process.argv[2] || path.join(appDir, '..'));
const tmp = path.join(os.tmpdir(), 'catphan_verify');
fs.mkdirSync(tmp, { recursive: true });
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find(p => fs.existsSync(p));
const files = fs.readdirSync(srcDir).filter(n => fs.statSync(path.join(srcDir, n)).isFile());
const fileSet = new Set(files);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };

let resolveResult;
const results = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/result' && req.method === 'POST') { resolveResult(await req.json()); return new Response('ok'); }
    if (u.pathname === '/data/list') return Response.json(files);
    if (u.pathname.startsWith('/data/file/')) {
      const n = decodeURIComponent(u.pathname.slice(11));
      if (!fileSet.has(n)) return new Response('no', { status: 404 });
      return new Response(Bun.file(path.join(srcDir, n)));
    }
    if (u.pathname === '/mock.js') return new Response(Bun.file(path.join(here, 'ui-mock.js')), { headers: { 'content-type': TYPES['.js'] } });
    if (u.pathname.startsWith('/app/')) {
      const rel = u.pathname.slice(5) || 'index.html';
      const p = path.resolve(appDir, rel);
      if (!p.startsWith(appDir) || !fs.existsSync(p)) return new Response('no', { status: 404 });
      if (rel === 'index.html') {
        const html = fs.readFileSync(p, 'utf8').replace('<script src="js/dicom-parser.js">', '<script src="/mock.js"></script>\n  <script src="js/dicom-parser.js">');
        return new Response(html, { headers: { 'content-type': TYPES['.html'] } });
      }
      return new Response(Bun.file(p), { headers: { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' } });
    }
    return new Response('no', { status: 404 });
  }
});

async function runPage(query) {
  const done = new Promise(r => { resolveResult = r; });
  const prof = fs.mkdtempSync(path.join(tmp, 'chrome-'));
  const proc = Bun.spawn([chrome, '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + prof, `http://localhost:${server.port}/app/index.html${query}`], { stdout: 'ignore', stderr: 'ignore' });
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout pagina')), 240000));
  try { return await Promise.race([done, timeout]); }
  finally { proc.kill(); await proc.exited; try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* profilo bloccato */ } }
}

let failures = 0, checks = 0;
function check(c, m) { checks++; if (!c) failures++; console.log((c ? 'ok:   ' : 'FAIL: ') + m); }

const before = files.map(n => { const s = fs.statSync(path.join(srcDir, n)); return n + ':' + s.size + ':' + s.mtimeMs; }).join('|');
try {
  console.log('browser: ' + chrome);
  const ns = await runPage('?nosupport=1');
  check(ns.bannerVisible && ns.pickDisabled, 'browser senza showDirectoryPicker: banner visibile e pulsante disabilitato');
  const r = await runPage('');
  fs.writeFileSync(path.join(tmp, 'ui-result.json'), JSON.stringify(r, null, 2));
  check(r.errors.length === 0, 'nessun errore JavaScript (' + r.errors.join(' | ') + ')');
  check(!r.bannerVisible, 'banner compatibilita\' nascosto con API presente');
  check(r.pickerOptions && r.pickerOptions.mode === 'readwrite', 'showDirectoryPicker chiamato con mode readwrite');
  check(r.acqRows.length === 4 && r.modRows.length === 20, 'anteprima: 4 righe acquisizione, 20 righe modulo');
  console.log('      acquisizioni: ' + r.acqRows.map(x => x[1] + ' serie ' + x[2] + ' -> ' + x[9]).join(' | '));
  console.log('      ' + r.totals + ' | ' + r.divergence);
  check(r.totals.startsWith('20 file'), 'anteprima predefinita (N=0): 20 file da copiare (' + r.totals + ')');
  check(/serie 201/.test(r.divergence), 'avviso divergenza: serie 201 tecnica diversa');
  const inst = r.modRows.map(x => x[10]);
  check(inst[4] === '[45]' && inst[9] === '[41]' && inst[15] === '[22]', 'istanze in anteprima (201/CTP712, 301/CTP712, 501/CTP682): ' + [inst[4], inst[9], inst[15]].join(' '));
  check(r.thumbs === 20 && r.thumbsDrawn === 20, 'miniature disegnate: ' + r.thumbsDrawn + '/' + r.thumbs);
  check(/20 file verranno COPIATI/.test(r.confirmText), 'conferma con riepilogo prima della scrittura');
  const t1 = r.tree1;
  console.log('      ' + t1.map(f => f.path).filter(p => p.indexOf('Acq02') >= 0).join('\n      '));
  check(t1.length === 24, 'primo giro: 20 DICOM + 4 manifest = ' + t1.length);
  check(t1.every(f => /^AutoQA_Input\/Acq0[1-4]_120kV_[0-9]p0mm_20261210_\d{6}\/(manifest\.json|HS134771\.CT\.[^/]+\.dcm)$/.test(f.path)), 'struttura piatta: file direttamente nella cartella serie, nessuna sottocartella modulo');
  check(r.bytesChecked === 20 && r.bytesBad === 0, 'copie identiche byte a byte agli originali (' + r.bytesChecked + ')');
  const mfOk = r.manifests1.every(m => { const j = JSON.parse(m.text); return j.modules.length === 5 && j.modules.every(x => x.files.length === 1) && j.files.length === 5 && /^[\x00-\x7f]*$/.test(m.text); });
  check(r.manifests1.length === 4 && mfOk, 'manifest.json validi, ASCII, 5 moduli x 1 fetta');
  console.log('      cartelle dopo il secondo giro: ' + r.tree2dirs.join(', '));
  check(r.tree2count === 48 && r.firstRunUnchanged && r.tree2dirs.filter(d => /_02$/.test(d)).length === 4, 'secondo giro: nuove cartelle con suffisso _02, primo giro intatto');
  check(/^25 file da copiare in 1 cartella/.test(r.totalsN0), 'N=2 e solo serie 301: ' + r.totalsN0);
  check(r.badTemplateCreateDisabled && /bad/.test(r.badTemplateError), 'token sconosciuto: errore visibile e "Crea cartelle" disabilitato');
  check(r.stats.writesToOriginals === 0 && r.stats.removeCalls === 0, 'nessuna scrittura/cancellazione sugli originali (mock)');
} catch (e) { failures++; console.log('ERRORE: ' + (e && e.stack || e)); }
finally { server.stop(true); }
const after = fs.readdirSync(srcDir).filter(n => fs.statSync(path.join(srcDir, n)).isFile())
  .map(n => { const s = fs.statSync(path.join(srcDir, n)); return n + ':' + s.size + ':' + s.mtimeMs; }).join('|');
check(before === after, 'cartella dati invariata (stessi file, dimensioni, mtime)');
console.log('\n' + checks + ' controlli, ' + failures + ' falliti');
console.log(failures ? 'SOME CHECKS FAILED' : 'ALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
