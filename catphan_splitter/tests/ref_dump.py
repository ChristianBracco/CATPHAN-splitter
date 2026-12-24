"""Riferimento indipendente (pydicom): scrive %TEMP%\\catphan_verify\\ref.json
Uso: python catphan_splitter/tests/ref_dump.py [cartella_dicom]"""
import json, os, sys, tempfile
import pydicom

here = os.path.dirname(os.path.abspath(__file__))
src = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(here, '..', '..'))
out_dir = os.path.join(tempfile.gettempdir(), 'catphan_verify')
os.makedirs(out_dir, exist_ok=True)
rows = []
for n in sorted(os.listdir(src)):
    if not n.lower().endswith('.dcm'):
        continue
    ds = pydicom.dcmread(os.path.join(src, n), stop_before_pixels=True)
    ipp = [float(x) for x in ds.get('ImagePositionPatient', [])]
    rows.append({
        'name': n, 'series': int(ds.SeriesNumber), 'instance': int(ds.InstanceNumber),
        'modality': ds.Modality, 'ts': str(ds.file_meta.TransferSyntaxUID),
        'z': ipp[2] if len(ipp) == 3 else None,
        'acq': int(ds.AcquisitionNumber) if 'AcquisitionNumber' in ds else None,
        'imageType': [str(x) for x in ds.get('ImageType', [])],
        'seriesUid': str(ds.SeriesInstanceUID),
    })
with open(os.path.join(out_dir, 'ref.json'), 'w') as f:
    json.dump(rows, f)
print('ref.json: %d files' % len(rows))
