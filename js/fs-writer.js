/* Accesso alle cartelle con la File System Access API (Chrome/Edge).
 * Solo creazione di cartelle/file nuovi e copia: nessuna cancellazione, nessuno spostamento, nessuna sovrascrittura. */
(function (root) {
  'use strict';

  function isSupported() {
    return typeof root.showDirectoryPicker === 'function' && root.isSecureContext !== false;
  }

  function pickFolder() {
    return root.showDirectoryPicker({ mode: 'read', id: 'catphan-dicom' });
  }

  function pickOutputFolder() {
    return root.showDirectoryPicker({ mode: 'readwrite', id: 'catphan-output' });
  }

  async function ensurePermission(dirHandle) {
    var opts = { mode: 'readwrite' };
    if (dirHandle.queryPermission && (await dirHandle.queryPermission(opts)) === 'granted') return true;
    if (dirHandle.requestPermission) return (await dirHandle.requestPermission(opts)) === 'granted';
    return true;
  }

  async function looksLikeDicom(fileHandle) {
    var f = await fileHandle.getFile();
    if (f.size < 132) return false;
    var b = new Uint8Array(await f.slice(128, 132).arrayBuffer());
    return b[0] === 0x44 && b[1] === 0x49 && b[2] === 0x43 && b[3] === 0x4D;
  }

  /** Generatore asincrono ricorsivo: {name, relPath, handle} per file .dcm o senza estensione con 'DICM'. */
  async function* scanFolder(dirHandle, opts, prefix) {
    var skip = new Set(((opts && opts.skipNames) || []).filter(Boolean).map(function (s) { return s.toLowerCase(); }));
    var base = prefix || '';
    for await (var entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        if (!base && skip.has(entry.name.toLowerCase())) continue;
        if (entry.name.charAt(0) === '.') continue;
        yield* scanFolder(entry, { skipNames: [], deferSignature: opts && opts.deferSignature }, base + entry.name + '/');
      } else {
        var lower = entry.name.toLowerCase(), hasExt = /\.[^./]{1,5}$/.test(entry.name);
        if (lower.endsWith('.dcm') || (!hasExt && ((opts && opts.deferSignature) || await looksLikeDicom(entry)))) {
          yield { checkSignature: !hasExt, name: entry.name, relPath: base + entry.name, handle: entry };
        }
      }
    }
  }

  /** Nomi (originali) delle voci presenti in una cartella. */
  async function listNames(dirHandle) {
    var out = [];
    for await (var k of dirHandle.keys()) out.push(k);
    return out;
  }

  async function exists(dirHandle, name) {
    try { await dirHandle.getDirectoryHandle(name); return true; } catch (e) { if (e.name === 'TypeMismatchError') return true; }
    try { await dirHandle.getFileHandle(name); return true; } catch (e2) { if (e2.name === 'TypeMismatchError') return true; }
    return false;
  }

  function suffixed(base, n, isFile) {
    var sfx = '_' + (n < 10 ? '0' : '') + n;
    if (!isFile) return base + sfx;
    var dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) + sfx + base.slice(dot) : base + sfx;
  }

  /** Crea una cartella NUOVA; se il nome esiste gia' usa _02, _03, ... Ritorna {handle, name}. */
  async function createUniqueDir(parent, name) {
    var n = 1, candidate = name;
    while (await exists(parent, candidate)) { n++; candidate = suffixed(name, n, false); }
    return { handle: await parent.getDirectoryHandle(candidate, { create: true }), name: candidate };
  }

  /** Cartella contenitore: riusa quella esistente (vi si creano solo sottocartelle nuove) o la crea. */
  async function getContainer(root, name) {
    if (!name) return root;
    return root.getDirectoryHandle(name, { create: true });
  }

  async function newFileHandle(dir, name) {
    var n = 1, candidate = name;
    while (await exists(dir, candidate)) { n++; candidate = suffixed(name, n, true); }
    return { handle: await dir.getFileHandle(candidate, { create: true }), name: candidate };
  }

  /** Copia un file (lettura dall'originale, scrittura di un file nuovo). Ritorna {name, size}. */
  async function copyFile(srcHandle, destDir, destName) {
    var file = await srcHandle.getFile();
    var target = await newFileHandle(destDir, destName);
    var ws = await target.handle.createWritable();
    try {
      await ws.write(file);
      await ws.close();
    } catch (e) {
      try { await ws.abort(); } catch (ignore) { /* niente */ }
      throw e;
    }
    var written = await target.handle.getFile();
    if (written.size !== file.size) throw new Error('Dimensione copia diversa (' + written.size + ' vs ' + file.size + ')');
    return { name: target.name, size: written.size };
  }

  async function writeText(destDir, name, text) {
    var target = await newFileHandle(destDir, name);
    var ws = await target.handle.createWritable();
    await ws.write(new Blob([text], { type: 'application/json' }));
    await ws.close();
    return target.name;
  }

  root.FsWriter = {
    isSupported: isSupported, pickFolder: pickFolder, pickOutputFolder: pickOutputFolder, ensurePermission: ensurePermission, scanFolder: scanFolder,
    listNames: listNames, exists: exists, createUniqueDir: createUniqueDir, getContainer: getContainer,
    copyFile: copyFile, writeText: writeText
  };
})(typeof self !== 'undefined' ? self : this);
