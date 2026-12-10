"""Analisis dari data/pengepul.geojson: statistik deskriptif, dan ANN (Kota Pekanbaru).
Pemakaian:  pip install numpy scipy   lalu   python analisis.py
Hasil ini untuk mengecek angka di tab Analisis WebGIS; hasil resmi ANN tetap dari ArcMap."""
import json, numpy as np
from scipy.stats import norm, spearmanr

KOTA = "Kota Pekanbaru"
A = 626.29e6          # luas poligon batas Kota Pekanbaru (HDX/BPS), sama dengan ArcMap
P = [f["properties"] | {"lng": f["geometry"]["coordinates"][0], "lat": f["geometry"]["coordinates"][1]}
     for f in json.load(open("data/pengepul.geojson", encoding="utf-8"))["features"]]

# --- Deskriptif
h = np.array([p["harga"] for p in P]); b = np.array([p["tarif_jemput"] or 0 for p in P])
print(f"[Deskriptif] n={len(P)}  harga beli: rata2 Rp{h.mean():,.0f}  median Rp{np.median(h):,.0f}  min Rp{h.min():,.0f}  maks Rp{h.max():,.0f}")
print(f"             selisih thd acuan: rata2 Rp{np.mean([p['selisih_harga'] for p in P]):,.0f}/kg")
print(f"             menjemput: {(b > 0).sum()} pengepul, biaya jemput rata2 Rp{b[b > 0].mean():,.0f}/kg")
kab = {}
for p in P: kab.setdefault(p["kabkota"], []).append(p["harga"])
for k, v in sorted(kab.items(), key=lambda x: -len(x[1])): print(f"   {k:<18} n={len(v):>2}  rata2 harga Rp{np.mean(v):,.0f}")

# --- RM 1: Average Nearest Neighbor (proyeksi lokal pendekatan -> meter)
pek = [p for p in P if p.get("dalam_pekanbaru", p["kabkota"] == KOTA)]
lng = np.array([p["lng"] for p in pek]); lat = np.array([p["lat"] for p in pek])
x = (lng - lng.mean()) * 111320 * np.cos(np.radians(lat.mean())); y = (lat - lat.mean()) * 110574
n = len(x); d = np.hypot(x[:, None] - x[None], y[:, None] - y[None]); np.fill_diagonal(d, np.inf)
Do = d.min(axis=1).mean(); De = 0.5 / np.sqrt(n / A); se = 0.26136 / np.sqrt(n**2 / A)
z = (Do - De) / se; p = 2 * norm.sf(abs(z))
print(f"[ANN] n={n}  Do={Do:.0f} m  De={De:.0f} m  NNR={Do/De:.3f}  z={z:.2f}  p={p:.4f}")
print("      pola:", "acak (tidak berbeda nyata)" if p >= 0.05 else ("mengelompok" if Do/De < 1 else "seragam"))
