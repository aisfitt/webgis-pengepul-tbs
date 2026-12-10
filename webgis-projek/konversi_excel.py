"""Konversi data kuesioner pengepul (Excel Google Form) -> data/pengepul.geojson
Pemakaian:  pip install openpyxl   lalu   python konversi_excel.py "Data_Harga_dan_Lokasi_Pengepul_Sawit_TBS_Kel_2.xlsx"
Jalankan ulang setiap ada jawaban kuesioner baru. File Excel tidak diubah."""
import json, re, sys, datetime as dt
from pathlib import Path
import openpyxl

# Harga acuan Disbun Riau (mitra swadaya, umur 9 tahun) periode 11-17 Nov 2026 = Rp3.719,99/kg
# (dihitung dari berita 17/11/2026: harga periode 18-24 Nov Rp3.602,81 setelah turun Rp117,18).
# Cocokkan dengan dokumen resmi Disbun sebelum dipakai di laporan akhir.
HARGA_ACUAN = 3719.99
BBOX_RIAU = (-1.3, 2.6, 99.9, 105.2)            # lat_min, lat_max, lng_min, lng_max (sama dengan backend.js)
BBOX_PEKANBARU = (0.40, 0.72, 101.33, 101.60)   # kotak kasar, hanya untuk memberi peringatan
KOLOM = {  # nomor kolom di sheet "Form Responses 1"
    'waktu': 1, 'setuju': 2, 'nama': 3, 'jenis': 4, 'kabkota': 5, 'kecamatan': 6, 'desa': 7, 'alamat': 8,
    'link': 9, 'lat': 10, 'lng': 11, 'harga': 12, 'jemput': 13, 'biaya_jemput': 14, 'kapasitas': 15,
    'telepon': 16, 'tampil': 17}

def bersih_wilayah(s):
    s = re.sub(r'\s+', ' ', str(s or '')).strip()
    s = re.sub(r'^(Kecamatan|Kec\.|Kelurahan|Kel\.|Desa|Kampung)\s+', '', s, flags=re.I)
    return s.title() if s.islower() or s.isupper() else s

def telepon(s):
    s = re.sub(r'[\s\-]', '', str(s or ''))
    return s if re.fullmatch(r'(\+62|62|0)8\d{7,12}', s) else None

def angka(v):
    try: return float(str(v).replace(',', '.'))
    except (TypeError, ValueError): return None

def di_dalam(pt, geom):
    """Uji titik di dalam (Multi)Polygon GeoJSON dengan ray casting; lubang poligon ikut diperhitungkan."""
    x, y = pt
    def ring(r):
        c = False
        for i in range(len(r)):
            (x1, y1), (x2, y2) = r[i], r[i - 1]
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
        return c
    polys = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
    return any(ring(p[0]) and not any(ring(h) for h in p[1:]) for p in polys)

def main(path_xlsx, out='data/pengepul.geojson'):
    ws = openpyxl.load_workbook(path_xlsx, data_only=True)['Form Responses 1']
    fitur, catatan = [], []
    for r in range(2, ws.max_row + 1):
        g = lambda k: ws.cell(r, KOLOM[k]).value
        if not g('nama'): continue
        nama = re.sub(r'\s+', ' ', str(g('nama'))).strip()
        if not str(g('setuju') or '').lower().startswith('ya'):
            catatan.append(f'baris {r} {nama}: tidak bersedia -> dilewati'); continue
        lat, lng, harga, kap = angka(g('lat')), angka(g('lng')), angka(g('harga')), angka(g('kapasitas'))
        if lat is None or lng is None or not (BBOX_RIAU[0] <= lat <= BBOX_RIAU[1] and BBOX_RIAU[2] <= lng <= BBOX_RIAU[3]):
            catatan.append(f'baris {r} {nama}: koordinat kosong/di luar Riau -> dilewati'); continue
        menjemput = str(g('jemput') or '').lower().startswith('ada')
        biaya = angka(g('biaya_jemput')) if menjemput else 0.0
        if menjemput and biaya is None:
            catatan.append(f'baris {r} {nama}: menjemput tetapi biaya jemput kosong -> diisi 0, perlu dicek'); biaya = 0.0
        kab = str(g('kabkota')).strip()
        if kab == 'Kota Pekanbaru' and not (BBOX_PEKANBARU[0] <= lat <= BBOX_PEKANBARU[1] and BBOX_PEKANBARU[2] <= lng <= BBOX_PEKANBARU[3]):
            catatan.append(f'baris {r} {nama}: tercatat Kota Pekanbaru tetapi koordinat ({lat:.4f}, {lng:.4f}) di luar Pekanbaru -> CEK kab/kota atau titiknya')
        if harga is None or not 1000 <= harga <= 6000:
            catatan.append(f'baris {r} {nama}: harga {harga} di luar batas wajar -> dilewati'); continue
        w = g('waktu'); tgl = (w.date() if isinstance(w, dt.datetime) else dt.date.today()).isoformat()
        boleh = str(g('tampil') or '').lower().startswith('boleh') and telepon(g('telepon'))
        p = {'id': len(fitur) + 1, 'nama': nama, 'jenis': str(g('jenis') or '').strip(), 'kabkota': kab,
             'kecamatan': bersih_wilayah(g('kecamatan')), 'desa': bersih_wilayah(g('desa')),
             'lokasi': ', '.join(x for x in [bersih_wilayah(g('desa')), bersih_wilayah(g('kecamatan'))] if x),
             'harga': harga, 'tanggal': tgl, 'tarif_jemput': biaya, 'kapasitas': kap,
             'selisih_harga': round(harga - HARGA_ACUAN, 2), 'harga_acuan': HARGA_ACUAN,
             'tampil_telepon': bool(boleh), 'telepon': telepon(g('telepon')) if boleh else None,
             'sumber': 'kuesioner', 'baris_excel': r}
        fitur.append({'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [round(lng, 6), round(lat, 6)]}, 'properties': p})
    # Tandai pengepul yang berada di dalam poligon batas Kota Pekanbaru (hasil ArcMap), dipakai untuk ANN di web
    batas = Path(out).with_name('batas_pekanbaru.geojson')
    if batas.exists():
        geom = json.loads(batas.read_text(encoding='utf-8'))['features'][0]['geometry']
        for f in fitur:
            f['properties']['dalam_pekanbaru'] = di_dalam(f['geometry']['coordinates'], geom)
        print(f"{sum(f['properties']['dalam_pekanbaru'] for f in fitur)} pengepul berada di dalam batas Kota Pekanbaru")
    Path(out).write_text(json.dumps({'type': 'FeatureCollection', 'features': fitur}, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(fitur)} pengepul ditulis ke {out}')
    kab = {}
    for f in fitur: kab[f['properties']['kabkota']] = kab.get(f['properties']['kabkota'], 0) + 1
    for k, v in sorted(kab.items(), key=lambda x: -x[1]): print(f'  {k}: {v}')
    print('Catatan validasi:' if catatan else 'Tidak ada catatan validasi.')
    for c in catatan: print('  -', c)

if __name__ == '__main__':
    if len(sys.argv) < 2: sys.exit(__doc__)
    main(sys.argv[1])
