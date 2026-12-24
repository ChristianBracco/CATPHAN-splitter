/* Parser DICOM minimale (solo intestazioni + utilita' sui pixel non compressi).
 * UMD: window.DicomParser nel browser, module.exports in bun/node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DicomParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var UNDEF = 0xFFFFFFFF;
  var TS_IMPLICIT = '1.2.840.10008.1.2';
  var TS_EXPLICIT_LE = '1.2.840.10008.1.2.1';
  var TS_DEFLATE = '1.2.840.10008.1.2.1.99';
  var TS_EXPLICIT_BE = '1.2.840.10008.1.2.2';
  var LONG_VR = { OB: 1, OW: 1, OF: 1, SQ: 1, UT: 1, UN: 1, UC: 1, UR: 1, OD: 1, OL: 1, OV: 1, SV: 1, UV: 1 };

  // gruppo+elemento (hex) -> [nome, VR]
  var DICT = {
    '00020010': ['TransferSyntaxUID', 'UI'],
    '00080008': ['ImageType', 'CS'], '00080018': ['SOPInstanceUID', 'UI'],
    '00080020': ['StudyDate', 'DA'], '00080021': ['SeriesDate', 'DA'], '00080022': ['AcquisitionDate', 'DA'],
    '00080030': ['StudyTime', 'TM'], '00080031': ['SeriesTime', 'TM'], '00080032': ['AcquisitionTime', 'TM'],
    '00080033': ['ContentTime', 'TM'], '00080060': ['Modality', 'CS'], '0008103E': ['SeriesDescription', 'LO'],
    '00100010': ['PatientName', 'PN'],
    '00180050': ['SliceThickness', 'DS'], '00180060': ['KVP', 'DS'], '00181030': ['ProtocolName', 'LO'],
    '00181100': ['ReconstructionDiameter', 'DS'], '00181151': ['XRayTubeCurrent', 'IS'], '00181152': ['Exposure', 'IS'],
    '00181210': ['ConvolutionKernel', 'SH'], '00189310': ['TableFeedPerRotation', 'FD'], '00189311': ['SpiralPitchFactor', 'FD'],
    '0020000D': ['StudyInstanceUID', 'UI'], '0020000E': ['SeriesInstanceUID', 'UI'],
    '00200011': ['SeriesNumber', 'IS'], '00200012': ['AcquisitionNumber', 'IS'], '00200013': ['InstanceNumber', 'IS'],
    '00200032': ['ImagePositionPatient', 'DS'], '00200037': ['ImageOrientationPatient', 'DS'],
    '00200052': ['FrameOfReferenceUID', 'UI'], '00201041': ['SliceLocation', 'DS'],
    '00280010': ['Rows', 'US'], '00280011': ['Columns', 'US'], '00280030': ['PixelSpacing', 'DS'],
    '00280100': ['BitsAllocated', 'US'], '00280103': ['PixelRepresentation', 'US'],
    '00281050': ['WindowCenter', 'DS'], '00281051': ['WindowWidth', 'DS'],
    '00281052': ['RescaleIntercept', 'DS'], '00281053': ['RescaleSlope', 'DS']
  };

  function hex4(n) { return ('0000' + n.toString(16).toUpperCase()).slice(-4); }

  function asciiString(u8, pos, len) {
    var s = '';
    for (var i = 0; i < len; i++) s += String.fromCharCode(u8[pos + i]);
    return s.replace(/[\0 ]+$/, '').replace(/^ +/, '');
  }

  function toBytes(buf) {
    if (buf instanceof Uint8Array) return buf;
    return new Uint8Array(buf);
  }

  function decodeValue(dv, u8, pos, len, vr, le) {
    var i, out;
    switch (vr) {
      case 'US': if (len < 2) return null; if (len === 2) return dv.getUint16(pos, le);
        out = []; for (i = 0; i + 2 <= len; i += 2) out.push(dv.getUint16(pos + i, le)); return out;
      case 'SS': return len >= 2 ? dv.getInt16(pos, le) : null;
      case 'UL': return len >= 4 ? dv.getUint32(pos, le) : null;
      case 'SL': return len >= 4 ? dv.getInt32(pos, le) : null;
      case 'FL': return len >= 4 ? dv.getFloat32(pos, le) : null;
      case 'FD':
        if (len < 8) return null;
        if (len === 8) return dv.getFloat64(pos, le);
        out = []; for (i = 0; i + 8 <= len; i += 8) out.push(dv.getFloat64(pos + i, le)); return out;
      case 'DS': case 'IS': {
        var parts = asciiString(u8, pos, len).split('\\').map(function (p) { return parseFloat(p); })
          .filter(function (n) { return !isNaN(n); });
        if (!parts.length) return null;
        return parts.length === 1 ? parts[0] : parts;
      }
      case 'OB': case 'OW': case 'SQ': case 'UN': return null;
      default: {
        var s = asciiString(u8, pos, len);
        return s.indexOf('\\') >= 0 ? s.split('\\') : s;
      }
    }
  }

  function readHeader(dv, pos, explicit, le) {
    if (pos + 8 > dv.byteLength) throw new RangeError('TRUNCATED');
    var g = dv.getUint16(pos, le), e = dv.getUint16(pos + 2, le);
    if (g === 0xFFFE || !explicit) return { g: g, e: e, vr: null, len: dv.getUint32(pos + 4, le), hdr: 8 };
    var vr = String.fromCharCode(dv.getUint8(pos + 4), dv.getUint8(pos + 5));
    if (LONG_VR[vr]) {
      if (pos + 12 > dv.byteLength) throw new RangeError('TRUNCATED');
      return { g: g, e: e, vr: vr, len: dv.getUint32(pos + 8, le), hdr: 12 };
    }
    return { g: g, e: e, vr: vr, len: dv.getUint16(pos + 6, le), hdr: 8 };
  }

  // Salta item/sequenza a lunghezza indefinita; ritorna la posizione dopo il delimitatore.
  function skipItemsUndefined(dv, pos, explicit, le) {
    for (;;) {
      var h = readHeader(dv, pos, false, le);
      if (h.g === 0xFFFE && h.e === 0xE0DD) return pos + 8;
      if (h.g === 0xFFFE && h.e === 0xE000) {
        if (h.len === UNDEF) pos = skipDatasetUndefined(dv, pos + 8, explicit, le);
        else pos += 8 + h.len;
      } else throw new Error('Struttura sequenza non valida');
    }
  }
  function skipDatasetUndefined(dv, pos, explicit, le) {
    for (;;) {
      var h = readHeader(dv, pos, explicit, le);
      if (h.g === 0xFFFE && h.e === 0xE00D) return pos + 8;
      if (h.len === UNDEF) pos = skipItemsUndefined(dv, pos + h.hdr, explicit && h.vr !== 'UN', le);
      else pos += h.hdr + h.len;
      if (pos > dv.byteLength) throw new RangeError('TRUNCATED');
    }
  }

  /** Legge le intestazioni fino a PixelData. Lancia RangeError('TRUNCATED') se il buffer e' troppo corto.
   *  opts.partial = true: il buffer e' solo l'inizio del file; se PixelData non viene raggiunto -> RangeError. */
  function parseDicom(buffer, opts) {
    var partial = !!(opts && opts.partial);
    var u8 = toBytes(buffer);
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var tags = {}, warnings = [];
    var pos = 0, hasPreamble = false;
    if (u8.length >= 132 && u8[128] === 0x44 && u8[129] === 0x49 && u8[130] === 0x43 && u8[131] === 0x4D) {
      pos = 132; hasPreamble = true;
    }
    var syntax = TS_IMPLICIT;
    // File meta (gruppo 0002): sempre explicit VR little endian
    var hasMeta = false;
    if (hasPreamble || (u8.length > 8 && dv.getUint16(0, true) === 0x0002)) {
      while (pos + 8 <= u8.length && dv.getUint16(pos, true) === 0x0002) {
        var mh = readHeader(dv, pos, true, true);
        var key = hex4(mh.g) + hex4(mh.e);
        if (DICT[key] && mh.e === 0x0010) tags.TransferSyntaxUID = decodeValue(dv, u8, pos + mh.hdr, mh.len, 'UI', true);
        pos += mh.hdr + mh.len; hasMeta = true;
      }
      if (tags.TransferSyntaxUID) syntax = tags.TransferSyntaxUID;
    } else {
      var g0 = u8.length > 8 ? dv.getUint16(0, true) : 0;
      if (g0 !== 0x0008) throw new Error('Non e\' un file DICOM');
    }
    if (hasPreamble && !hasMeta) warnings.push('Meta-informazioni assenti: assunto Implicit VR Little Endian');
    var info = { syntax: syntax, uncompressed: false };
    if (syntax === TS_DEFLATE) {
      warnings.push('Transfer Syntax Deflate: dataset non decodificato');
      return { tags: tags, transferSyntax: syntax, pixel: null, warnings: warnings, meta: { hasPreamble: hasPreamble } };
    }
    var explicit = syntax !== TS_IMPLICIT;
    var le = syntax !== TS_EXPLICIT_BE;
    var pixel = null;
    var stdSyntax = (syntax === TS_IMPLICIT || syntax === TS_EXPLICIT_LE || syntax === TS_EXPLICIT_BE);

    while (pos + 8 <= u8.length) {
      var h = readHeader(dv, pos, explicit, le);
      if (h.g === 0xFFFE) throw new Error('Delimitatore inatteso');
      var k = hex4(h.g) + hex4(h.e);
      if (h.g === 0x7FE0 && h.e === 0x0010) {
        pixel = {
          offset: pos + h.hdr, length: h.len === UNDEF ? null : h.len,
          rows: tags.Rows, cols: tags.Columns, bitsAllocated: tags.BitsAllocated,
          pixelRepresentation: tags.PixelRepresentation || 0,
          slope: tags.RescaleSlope == null ? 1 : tags.RescaleSlope,
          intercept: tags.RescaleIntercept == null ? 0 : tags.RescaleIntercept,
          littleEndian: le,
          uncompressed: stdSyntax && h.len !== UNDEF
        };
        break;
      }
      if (h.len === UNDEF) {
        pos = skipItemsUndefined(dv, pos + h.hdr, explicit && h.vr !== 'UN', le);
        continue;
      }
      if (pos + h.hdr + h.len > u8.length) throw new RangeError('TRUNCATED');
      var ent = DICT[k];
      if (ent && (h.g !== 0x0002)) {
        var vr = (explicit && h.vr && h.vr !== 'UN') ? h.vr : ent[1];
        var v = decodeValue(dv, u8, pos + h.hdr, h.len, vr, le);
        if (v !== null) tags[ent[0]] = v;
      }
      pos += h.hdr + h.len;
    }
    if (!pixel && partial) throw new RangeError('TRUNCATED');
    return { tags: tags, transferSyntax: syntax, pixel: pixel, warnings: warnings, meta: { hasPreamble: hasPreamble } };
  }

  function arr(v) { return v == null ? [] : (Array.isArray(v) ? v : [v]); }
  function num(v) { return Array.isArray(v) ? v[0] : v; }
  function str(v) { return Array.isArray(v) ? v.join('\\') : (v == null ? '' : String(v)); }

  /** Converte l'output di parseDicom in un record piatto per il raggruppamento. */
  function toRecord(parsed, name, size) {
    var t = parsed.tags, w = (parsed.warnings || []).slice();
    var ipp = arr(t.ImagePositionPatient).map(Number);
    var iop = arr(t.ImageOrientationPatient).map(Number);
    var z = null;
    if (ipp.length === 3) {
      z = ipp[2];
      if (iop.length === 6) {
        var nx = iop[1] * iop[5] - iop[2] * iop[4];
        var ny = iop[2] * iop[3] - iop[0] * iop[5];
        var nz = iop[0] * iop[4] - iop[1] * iop[3];
        if (Math.abs(nz) < 0.9) {
          var n = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          z = (ipp[0] * nx + ipp[1] * ny + ipp[2] * nz) / n;
          w.push('Orientamento non assiale: z calcolata lungo la normale');
        }
      }
    } else if (t.SliceLocation != null) {
      z = num(t.SliceLocation);
    }
    var px = parsed.pixel;
    var pitch = t.SpiralPitchFactor != null ? num(t.SpiralPitchFactor) : null;
    return {
      name: name, size: size == null ? null : size,
      modality: str(t.Modality), imageType: arr(t.ImageType).map(String),
      sopUid: str(t.SOPInstanceUID), studyUid: str(t.StudyInstanceUID), seriesUid: str(t.SeriesInstanceUID),
      seriesNumber: t.SeriesNumber == null ? null : num(t.SeriesNumber),
      acqNumber: t.AcquisitionNumber == null ? null : num(t.AcquisitionNumber),
      instanceNumber: t.InstanceNumber == null ? null : num(t.InstanceNumber),
      studyDate: str(t.StudyDate), seriesDate: str(t.SeriesDate), acqDate: str(t.AcquisitionDate),
      acqTime: str(t.AcquisitionTime), seriesTime: str(t.SeriesTime), contentTime: str(t.ContentTime),
      seriesDescription: str(t.SeriesDescription), protocol: str(t.ProtocolName),
      kvp: t.KVP == null ? null : num(t.KVP), thickness: t.SliceThickness == null ? null : num(t.SliceThickness),
      mA: t.XRayTubeCurrent == null ? null : num(t.XRayTubeCurrent),
      mAs: t.Exposure == null ? null : num(t.Exposure),
      kernel: str(t.ConvolutionKernel), pitch: pitch,
      ipp: ipp.length === 3 ? ipp : null, z: z,
      sliceLocation: t.SliceLocation == null ? null : num(t.SliceLocation),
      rows: t.Rows == null ? null : num(t.Rows), cols: t.Columns == null ? null : num(t.Columns),
      pixelSpacing: arr(t.PixelSpacing).map(Number), reconDiameter: t.ReconstructionDiameter == null ? null : num(t.ReconstructionDiameter),
      hasPixel: !!px, uncompressed: !!(px && px.uncompressed),
      transferSyntax: parsed.transferSyntax, patientName: str(t.PatientName),
      windowCenter: t.WindowCenter == null ? null : num(t.WindowCenter),
      windowWidth: t.WindowWidth == null ? null : num(t.WindowWidth),
      warnings: w
    };
  }

  // Valore HU del pixel (solo 16 bit non compressi)
  function pixelReader(buffer, parsed) {
    var px = parsed.pixel;
    if (!px || !px.uncompressed || px.bitsAllocated !== 16 || !px.rows || !px.cols) return null;
    var u8 = toBytes(buffer);
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (px.offset + px.rows * px.cols * 2 > u8.length) return null;
    var signed = px.pixelRepresentation === 1, le = px.littleEndian;
    return function (r, c) {
      var o = px.offset + (r * px.cols + c) * 2;
      var raw = signed ? dv.getInt16(o, le) : dv.getUint16(o, le);
      return raw * px.slope + px.intercept;
    };
  }

  /** Media HU della ROI centrale size x size; null se non disponibile. */
  function centralRoiMean(buffer, parsed, size) {
    var get = pixelReader(buffer, parsed);
    if (!get) return null;
    var px = parsed.pixel, s = size || 40;
    var r0 = Math.floor((px.rows - s) / 2), c0 = Math.floor((px.cols - s) / 2), sum = 0;
    for (var r = r0; r < r0 + s; r++) for (var c = c0; c < c0 + s; c++) sum += get(r, c);
    return sum / (s * s);
  }

  /** Miniatura RGBA (Uint8ClampedArray) out x out, finestra center/width in HU; null se non possibile. */
  function thumbnailRGBA(buffer, parsed, out, center, width) {
    var get = pixelReader(buffer, parsed);
    if (!get) return null;
    var px = parsed.pixel, o = out || 96, c = center == null ? 40 : center, w = width || 400;
    var lo = c - w / 2, data = new Uint8ClampedArray(o * o * 4);
    for (var y = 0; y < o; y++) for (var x = 0; x < o; x++) {
      var hu = get(Math.min(px.rows - 1, Math.floor(y * px.rows / o)), Math.min(px.cols - 1, Math.floor(x * px.cols / o)));
      var v = Math.max(0, Math.min(255, (hu - lo) / w * 255));
      var i = (y * o + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
    }
    return data;
  }

  return {
    parseDicom: parseDicom, toRecord: toRecord, centralRoiMean: centralRoiMean, thumbnailRGBA: thumbnailRGBA,
    TS_IMPLICIT: TS_IMPLICIT, TS_EXPLICIT_LE: TS_EXPLICIT_LE
  };
});
