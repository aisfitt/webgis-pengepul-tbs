"""Ubah hasil analisis ArcMap (shapefile di folder export_web) menjadi GeoJSON ringan untuk WebGIS.
Pemakaian:  pip install geopandas   lalu   python siapkan_layer_arcmap.py "D:/SIG_Kel2/export_web"
Hasil: data/batas_pekanbaru.geojson, jangkauan.geojson, kebun_sawit.geojson, kebun_belum_terlayani.geojson, usulan_titik.geojson"""
import sys, json
from pathlib import Path
import geopandas as gpd

SRC = Path(sys.argv[1] if len(sys.argv) > 1 else 'export_web')
OUT = Path('data')

def simpan(gdf, nama, toleransi_m, kolom):
    g = gdf[kolom + ['geometry']].copy()
    if toleransi_m:
        g['geometry'] = g.geometry.simplify(toleransi_m, preserve_topology=True)   # disederhanakan dalam meter (UTM)
    g = g[~g.geometry.is_empty].to_crs(4326)
    fc = json.loads(g.to_json(drop_id=True))
    def bulat(c):  # 5 desimal ~ 1 m, cukup untuk web
        return [bulat(x) for x in c] if isinstance(c[0], (list, tuple)) else [round(c[0], 5), round(c[1], 5)]
    for f in fc['features']:
        f['geometry']['coordinates'] = bulat(f['geometry']['coordinates'])
    p = OUT / nama
    p.write_text(json.dumps(fc, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'{p}: {len(fc["features"])} fitur, {p.stat().st_size / 1024:.0f} KB')

baca = lambda n: gpd.read_file(SRC / f'{n}.shp')

b = baca('batas_pekanbaru'); b['nama'] = b['adm2_name']; b['luas_km2'] = (b.area / 1e6).round(2)
simpan(b, 'batas_pekanbaru.geojson', 15, ['nama', 'luas_km2'])

j = baca('jangkauan_pkb'); j['jarak_m'] = j['ToBreak'].astype(int)
simpan(j.sort_values('jarak_m', ascending=False), 'jangkauan.geojson', 15, ['jarak_m'])

s = baca('areal_sawit_rakyat2'); s['luas_ha'] = (s.area / 1e4).round(2)
simpan(s, 'kebun_sawit.geojson', 8, ['luas_ha'])

k = baca('belum_terlayani_5km'); k['luas_ha'] = (k.area / 1e4).round(2)
simpan(k, 'kebun_belum_terlayani.geojson', 8, ['luas_ha'])

u = baca('usulan_titik_kec')
u['no'] = u['TARGET_FID'].astype(int); u['petak'] = u['DemandCoun'].astype(int)
u['luas_ha'] = u['DemandWeig'].round(1); u['kecamatan'] = u['adm3_name']; u['jalan'] = u['Name'].fillna('')
simpan(u.sort_values('no'), 'usulan_titik.geojson', 0, ['no', 'petak', 'luas_ha', 'kecamatan', 'jalan'])
