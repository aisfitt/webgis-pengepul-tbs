/* =====================================================================
   main.js – WebGIS Pengepul TBS Provinsi Riau
   Alur untuk petani: tentukan lokasi kebun -> sistem langsung menampilkan
   pengepul di sekitar, diurutkan dari harga bersih tertinggi.
   ===================================================================== */
const KOTA_ANALISIS = 'Kota Pekanbaru';
const LUAS_PEKANBARU_KM2 = 626.29;   // luas poligon batas HDX/BPS, sama dengan yang dipakai di ArcMap
// Harga acuan mingguan Disbun Riau: nilainya dibaca dari data/harga_acuan.json (cukup ubah berkas itu tiap minggu).
let HARGA_ACUAN = 3719.99;
let ACUAN_INFO = { periode: '11–17 November 2026', sumber: 'Disbun Riau, mitra swadaya umur tanam 9 tahun' };
const HARI_LAMA = 7;                 // harga yang tidak diperbarui > 7 hari diberi peringatan
const FAKTOR_RUTE = 1.3;             // cadangan: perkiraan jarak jalan = garis lurus × 1,3, dipakai hanya bila layanan routing tidak dapat dihubungi
const URL_ROUTING = 'https://router.project-osrm.org/table/v1/driving/';   // routing berbasis data OpenStreetMap (OSRM)
const WAKTU_ROUTING_MS = 7000;
const RASIO_RUTE_MAKS = 3;           // rute jalan > 3x garis lurus dianggap tidak wajar (mis. jalan di data OSM terputus): pakai perkiraan
const JUMLAH_TERDEKAT = 8;           // pengepul terdekat yang dibandingkan
const JUMLAH_TAMPIL = 5;             // pengepul yang ditampilkan di daftar rekomendasi
const KABKOTA_RIAU = ['Kota Pekanbaru','Kota Dumai','Kampar','Siak','Pelalawan','Rokan Hulu','Rokan Hilir',
  'Bengkalis','Kepulauan Meranti','Indragiri Hulu','Indragiri Hilir','Kuantan Singingi'];

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const rp  = n => 'Rp' + Math.round(n).toLocaleString('id-ID');
const tglIndo = t => new Date(t + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

// Rumus Haversine: jarak garis lurus antara dua koordinat (km)
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371, r = x => x * Math.PI / 180;
  const dLat = r(lat2 - lat1), dLon = r(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLon/2)**2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const umurHari = tgl => Math.floor((Date.now() - new Date(tgl + 'T00:00:00').getTime()) / 86400000);
const hargaLama = tgl => umurHari(tgl) > HARI_LAMA;

// Harga bersih yang diterima petani: H_b = H_p - B  (B = biaya jemput Rp/kg; 0 bila petani antar sendiri)
// Field tetap bernama tarif_jemput agar struktur data tidak berubah, satuannya Rp/kg.
const hargaBersih = (harga, biayaJemput) => harga - (biayaJemput || 0);

// Teks kecil yang dipakai berulang
const teksUmurHarga = p => 'Harga per ' + tglIndo(p.tanggal) + ' (' + (umurHari(p.tanggal) === 0 ? 'hari ini' : umurHari(p.tanggal) + ' hari lalu') + ')';
const teksPks = p => p.pks_tujuan ? esc(p.pks_tujuan) : '<span class="abu">belum diisi pengepul</span>';
const badgeKedaluwarsa = p => hargaLama(p.tanggal) ? ' <span class="badge kdl">Kedaluwarsa</span>' : '';
// Titik di luar Kota Pekanbaru hanya contoh sebaran (analisis spasial hanya untuk Kota Pekanbaru)
const labelSampel = p => dalamPekanbaru(p) ? '' : '<div class="abu kecil">Titik sampel: di luar area analisis spasial (Kota Pekanbaru).</div>';
const teksJemput = p => p.tarif_jemput ? 'Dijemput, biaya ' + rp(p.tarif_jemput) + '/kg' : 'Tidak menjemput (antar sendiri)';
function teksTelepon(p) {
  if (!p.telepon) return '–';
  const wa = '62' + String(p.telepon).replace(/^(\+62|62|0)/, '');
  return esc(p.telepon) + ' · <a href="https://wa.me/' + wa + '" target="_blank" rel="noopener">WhatsApp</a>';
}

let rows = [];          // pengepul terverifikasi (tampil di peta untuk semua pengguna)
let posisi = null;      // lokasi kebun pengguna
let hasilTerakhir = []; // rekomendasi untuk posisi saat ini
let user = null;        // pengguna yang sedang login (null = pengunjung)
let pilihLokasi = false, pinForm = null;       // mode memilih lokasi usaha di peta (halaman pengepul)
let formLok = { lat: NaN, lng: NaN, akurasi: null };
const markerById = {};


/* ---------- BAGIAN 2: peta dasar ---------- */
const map = L.map('map').setView([0.65, 101.7], 8);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; kontributor OpenStreetMap'
}).addTo(map);
const lPengepul = L.layerGroup().addTo(map), lPosisi = L.layerGroup().addTo(map);

const legend = L.control({ position: 'bottomleft' });
legend.onAdd = () => { const d = L.DomUtil.create('div', 'legend'); L.DomEvent.disableClickPropagation(d); d.onclick = () => d.classList.toggle('buka'); return d; };
legend.addTo(map);
const kotakWarna = (w, garis, bulat) => '<i style="background:' + w + (garis ? ';border:2px solid ' + garis + ';background:transparent' : '') +
  (bulat ? '' : ';border-radius:2px') + '"></i>';
function renderLegend() {
  let h = '<b class="leg-judul">Keterangan</b><div class="isi-leg">' +
    kotakWarna('#2e7d32', null, true) + 'Pengepul TBS<br>' +
    ((Backend.belumTerverifikasi && Backend.belumTerverifikasi().length) ? kotakWarna('#9e9e9e', null, true) + 'Belum terverifikasi (hanya Anda yang melihat)<br>' : '') +
    ((posisi && tabAktif === 't1') ? kotakWarna('#c62828', null, true) + 'Paling untung<br>' + kotakWarna('#f9a825', null, true) + 'Pilihan lain (nomor = urutan)<br>' +
              kotakWarna('#1565c0', null, true) + 'Lokasi kebun Anda<br>' : '');
  const aktif = k => lapisan[k] && map.hasLayer(lapisan[k]);
  if (aktif('usulan')) h += '<span class="leg-bintang">&#9733;</span>Usulan titik pengumpulan<br>';
  if (aktif('batas')) h += kotakWarna('transparent', '#111') + 'Batas Kota Pekanbaru<br>';
  if (aktif('belum')) h += kotakWarna('#d73027') + 'Kebun belum terlayani (&gt; 5 km)<br>';
  if (aktif('kebun')) h += kotakWarna('#74c476') + 'Kebun sawit rakyat' + (aktif('belum') ? ' terlayani' : '') + '<br>';
  if (aktif('jangkauan')) h += '<small>Jangkauan lewat jalan:</small><br>' + kotakWarna(WARNA_JANGKAUAN[2000]) + '&le; 2 km ' +
    kotakWarna(WARNA_JANGKAUAN[5000]) + '2–5 km ' + kotakWarna(WARNA_JANGKAUAN[10000]) + '5–10 km<br>';
  legend.getContainer().innerHTML = h + '</div>';
}


/* ---------- BAGIAN 2b: layer hasil analisis ArcMap (jangkauan, kebun, usulan titik) ---------- */
map.createPane('analisis'); map.getPane('analisis').style.zIndex = 350;   // di bawah garis dan marker
const WARNA_JANGKAUAN = { 2000: '#08519c', 5000: '#4292c6', 10000: '#c6dbef' };
const URUTAN_LAPISAN = ['jangkauan', 'kebun', 'belum', 'batas'];          // dari bawah ke atas
const LAPISAN_INFO = [
  ['batas', 'Batas kota'],
  ['usulan', '\u2605 Usulan titik'],
  ['belum', 'Kebun jauh dari pengepul'],
  ['kebun', 'Semua kebun sawit rakyat'],
  ['jangkauan', 'Jangkauan pengepul']];
let G = {};               // GeoJSON hasil ArcMap + angka hasil analisis
const lapisan = {};       // kunci -> layer Leaflet
// Pilihan layer analisis oleh pengguna (diingat). Layer hanya benar-benar ada di peta saat tab Peta Wilayah terbuka.
const pilihanLapisan = { batas: true, usulan: true, belum: true, kebun: false, jangkauan: false };
let tabAktif = 't1';      // tab yang sedang terbuka: t1 Jual TBS | t2 Peta Wilayah | t3 Pengepul | t4 Tentang
const vistaTab = {};      // posisi/zoom peta terakhir per tab, dipulihkan saat kembali ke tab itu

async function ambil(url) {
  try { const r = await fetch(url); if (r.ok === false) return null; return await r.json(); } catch (e) { return null; }
}
const km1 = n => n.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const angkaID = n => Number(n).toLocaleString('id-ID', { maximumFractionDigits: 3 });
const fmtHa = n => Number(n).toLocaleString('id-ID', { maximumFractionDigits: 0 });
const bintangIcon = no => L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12],
  html: '<div class="bintang">&#9733;<span>Usulan ' + no + '</span></div>' });
function popupUsulan(p) {
  return '<b>Usulan titik pengumpulan ' + p.no + '</b><br><small>Kec. ' + esc(p.kecamatan) + (p.jalan ? ' · dekat ' + esc(p.jalan) : '') + '</small>' +
    '<table class="info"><tr><td>Kebun terlayani</td><td><b>± ' + fmtHa(p.luas_ha) + ' ha</b> (' + p.petak + ' petak)</td></tr></table>' +
    '<small class="abu">Kebun ini sekarang lebih dari 5 km lewat jalan dari pengepul terdekat. Rekomendasi lokasi untuk kelompok tani, koperasi, atau pemerintah (hasil Location-Allocation).</small>';
}

async function muatAnalisis() {
  const nama = ['batas_pekanbaru', 'jangkauan', 'kebun_sawit', 'kebun_belum_terlayani', 'usulan_titik'];
  const [batas, jangkauan, kebun, belum, usulan, hasil] =
    await Promise.all(nama.map(n => ambil('data/' + n + '.geojson')).concat([ambil('data/hasil_analisis.json')]));
  G = { batas, jangkauan, kebun, belum, usulan, hasil };
  if (batas) lapisan.batas = L.geoJSON(batas, { pane: 'analisis', interactive: false,
    style: { color: '#111', weight: 2, fill: false } });
  if (jangkauan) lapisan.jangkauan = L.geoJSON(jangkauan, { pane: 'analisis', interactive: false,
    style: f => ({ stroke: false, fillColor: WARNA_JANGKAUAN[f.properties.jarak_m], fillOpacity: 0.6 }) });
  if (kebun) lapisan.kebun = L.geoJSON(kebun, { pane: 'analisis', style: { stroke: false, fillColor: '#74c476', fillOpacity: 0.85 },
    onEachFeature: (f, l) => l.bindPopup('<b>Kebun sawit rakyat</b><br>Luas ± ' + fmtHa(f.properties.luas_ha) + ' ha') });
  if (belum) lapisan.belum = L.geoJSON(belum, { pane: 'analisis', style: { stroke: false, fillColor: '#d73027', fillOpacity: 0.85 },
    onEachFeature: (f, l) => l.bindPopup('<b>Kebun belum terlayani</b><br>Luas ± ' + fmtHa(f.properties.luas_ha) +
      ' ha<br><small class="abu">Lebih dari 5 km lewat jalan dari pengepul terdekat.</small>') });
  if (usulan) lapisan.usulan = L.geoJSON(usulan, {
    pointToLayer: (f, ll) => L.marker(ll, { icon: bintangIcon(f.properties.no), zIndexOffset: 2000 }),
    onEachFeature: (f, l) => l.bindPopup(popupUsulan(f.properties)) });
}

function setLapisan(k, on) {
  if (!lapisan[k]) return;
  pilihanLapisan[k] = on;
  terapkanTampilan();
  const cb = document.querySelector('#lapisanToggle .chip[data-k="' + k + '"]'); if (cb) cb.classList.toggle('on', on);
}
// Satu tempat yang menentukan apa yang tampil di peta menurut tab aktif:
//  - Jual TBS: lokasi kebun, garis dan nomor rekomendasi (TANPA layer analisis Pekanbaru)
//  - Peta Wilayah: layer analisis sesuai pilihan (TANPA lokasi kebun dan rekomendasi, karena lokasi bisa di luar Pekanbaru)
//  - Tab lain: hanya titik pengepul biasa
function terapkanTampilan() {
  const wilayah = tabAktif === 't2';
  Object.keys(lapisan).forEach(k => {
    const mau = wilayah && pilihanLapisan[k];
    if (mau && !map.hasLayer(lapisan[k])) lapisan[k].addTo(map);
    else if (!mau && map.hasLayer(lapisan[k])) map.removeLayer(lapisan[k]);
  });
  URUTAN_LAPISAN.forEach(x => lapisan[x] && map.hasLayer(lapisan[x]) && lapisan[x].bringToFront());
  if (tabAktif === 't1') { if (!map.hasLayer(lPosisi)) lPosisi.addTo(map); }
  else if (map.hasLayer(lPosisi)) map.removeLayer(lPosisi);
  document.querySelectorAll('#lapisanToggle .chip').forEach(c => c.classList.toggle('on', !!pilihanLapisan[c.dataset.k]));
  gambar(); renderLegend();
}
function renderToggle() {
  const box = $('lapisanToggle'); if (!box) return;
  const ada = LAPISAN_INFO.filter(([k]) => lapisan[k]);
  if (!ada.length) { box.innerHTML = '<div class="note">Peta hasil analisis belum tersedia.</div>'; return; }
  box.innerHTML = '<div class="note kecil">Tampilkan di peta:</div><div class="chips">' + ada.map(([k, t]) =>
    '<button class="chip' + (pilihanLapisan[k] ? ' on' : '') + '" data-k="' + k + '">' + esc(t) + '</button>').join('') +
    '</div><span class="link" id="btnZoomPkb">Lihat seluruh Kota Pekanbaru</span>';
  box.querySelectorAll('.chip').forEach(c => c.onclick = () => setLapisan(c.dataset.k, !pilihanLapisan[c.dataset.k]));
  $('btnZoomPkb').onclick = zoomPekanbaru;
}
const zoomPekanbaru = () => lapisan.batas && map.fitBounds(lapisan.batas.getBounds().pad(0.05));

// Uji titik di dalam (Multi)Polygon GeoJSON (ray casting, lubang diperhitungkan)
function diDalam(pt, geom) {
  const [x, y] = pt;
  const ring = r => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [x1, y1] = r[i], [x2, y2] = r[j];
    if ((y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) c = !c; } return c; };
  const polys = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];
  return polys.some(p => ring(p[0]) && !p.slice(1).some(ring));
}
const dalamPekanbaru = p => G.batas ? G.batas.features.some(f => diDalam([p.lng, p.lat], f.geometry)) : p.kabkota === KOTA_ANALISIS;

// Status jangkauan lokasi kebun pengguna berdasarkan poligon Service Area ArcMap
function statusJangkauan(lat, lng) {
  if (!G.jangkauan) return null;
  const pt = [lng, lat];
  const dalamKota = G.batas ? G.batas.features.some(f => diDalam(pt, f.geometry)) : false;
  const zona = G.jangkauan.features.filter(f => diDalam(pt, f.geometry)).map(f => f.properties.jarak_m).sort((a, b) => a - b)[0] || null;
  let usulan = null;
  if (G.usulan && dalamKota && (!zona || zona > 5000))
    usulan = G.usulan.features.map(f => ({ p: f.properties, ll: [f.geometry.coordinates[1], f.geometry.coordinates[0]],
      j: haversine(lat, lng, f.geometry.coordinates[1], f.geometry.coordinates[0]) })).sort((a, b) => a.j - b.j)[0];
  return { dalamKota, zona, usulan };
}
function kartuJangkauan() {
  const s = posisi && statusJangkauan(posisi.lat, posisi.lng);
  if (!s || (!s.zona && !s.dalamKota)) return '';
  if (s.zona && s.zona <= 5000) return '';   // dekat: jarak sudah terlihat di kartu, tidak perlu kotak tambahan
  const teks = { 2000: ['baik', '&le; 2 km'], 5000: ['sedang', '2–5 km'], 10000: ['jauh', '5–10 km'] };
  const [kelas, jarak] = s.zona ? teks[s.zona] : ['luar', 'lebih dari 10 km'];
  return '<div class="status s-' + kelas + '">Pengepul terdekat <b>' + jarak + '</b> lewat jalan dari kebun Anda.' +
    (s.usulan ? '<div class="status-usulan">Daerah ini masih jauh dari pengepul. Ada usulan titik pengumpulan baru ± ' + km1(s.usulan.j) +
      ' km dari kebun Anda. <span class="link" id="btnUsulan">Lihat</span></div>' : '') +
    ' <span class="link" id="btnLihatJangkauan">Lihat di peta</span></div>';
}


/* ---------- BAGIAN 3: marker dan popup pengepul ---------- */
const pinIcon = (warna, teks) => L.divIcon({ className: '',
  html: '<div class="pin' + (teks ? ' besar' : '') + '" style="background:' + warna + '">' + (teks || '') + '</div>',
  iconSize: teks ? [24, 24] : [16, 16], iconAnchor: teks ? [12, 12] : [8, 8], popupAnchor: [0, -10] });

function popupHtml(p) {
  const adaPosisi = posisi && tabAktif === 't1';
  const o = adaPosisi ? (hasilTerakhir.find(x => x.p.id === p.id) || hitung(p)) : null;
  return '<b>' + esc(p.nama) + '</b><br><small>' + esc(p.lokasi) + ', ' + esc(p.kabkota) + '</small>' +
    '<table class="info">' +
    '<tr><td>Harga beli</td><td><b>' + rp(p.harga) + '/kg</b></td></tr>' +
    '<tr><td>Jemput</td><td>' + teksJemput(p) + '</td></tr>' +
    (o ? '<tr><td>Harga bersih</td><td><b>' + rp(o.bersih) + '/kg</b></td></tr><tr><td>Jarak dari Anda</td><td>' + teksJarak(o) + '</td></tr>' : '') +
    '<tr><td>PKS tujuan</td><td>' + teksPks(p) + '</td></tr>' +
    '<tr><td>Kapasitas</td><td>' + p.kapasitas + ' ton/hari</td></tr>' +
    '<tr><td>Telepon</td><td>' + teksTelepon(p) + '</td></tr></table>' +
    '<small class="' + (hargaLama(p.tanggal) ? 'lama' : 'abu') + '">' + teksUmurHarga(p) + badgeKedaluwarsa(p) + (hargaLama(p.tanggal) ? '. Harga mungkin sudah berubah, hubungi pengepul.' : '') + '</small>' + labelSampel(p) +
    (adaPosisi ? '<br><a href="' + urlRute(p) + '" target="_blank" rel="noopener">Petunjuk arah (Google Maps)</a>' : '');
}
const filtered = () => { const k = $('filterKab').value; return rows.filter(r => !k || r.kabkota === k); };
const urlRute = p => 'https://www.google.com/maps/dir/?api=1&origin=' + posisi.lat + ',' + posisi.lng + '&destination=' + p.lat + ',' + p.lng;

const pinBelum = L.divIcon({ className: '', html: '<div class="pin belum"></div>', iconSize: [16, 16], iconAnchor: [8, 8], popupAnchor: [0, -10] });
function popupBelum(p) {
  return '<b>' + esc(p.nama) + '</b> <span class="badge ' + (p.status === 'ditolak' ? 'tolak' : 'tunggu') + '">' +
    (p.status === 'ditolak' ? 'Ditolak' : 'Belum terverifikasi') + '</span><br><small>' + esc(p.lokasi) + ', ' + esc(p.kabkota) + '</small>' +
    '<table class="info"><tr><td>Harga beli</td><td><b>' + rp(p.harga) + '/kg</b></td></tr><tr><td>Jemput</td><td>' + teksJemput(p) + '</td></tr>' +
    '<tr><td>PKS tujuan</td><td>' + teksPks(p) + '</td></tr></table>' +
    '<small class="lama">Belum tampil untuk petani dan belum dipakai dalam analisis. Hanya admin dan pemilik usaha yang melihat titik ini.</small>';
}
function gambar() {
  lPengepul.clearLayers();
  (Backend.belumTerverifikasi ? Backend.belumTerverifikasi() : []).forEach(p => {   // diberi label di peta (hanya untuk admin/pemilik)
    L.marker([p.lat, p.lng], { icon: pinBelum, zIndexOffset: -500 }).bindPopup(popupBelum(p)).addTo(lPengepul);
  });
  filtered().forEach(p => {
    const urut = tabAktif === 't1' ? hasilTerakhir.findIndex(o => o.p.id === p.id) : -1;
    const icon = urut === 0 ? pinIcon('#c62828', '1') : urut > 0 ? pinIcon('#f9a825', String(urut + 1))
               : pinIcon('#2e7d32');
    const m = L.marker([p.lat, p.lng], { icon, zIndexOffset: urut >= 0 ? 1000 - urut : 0, opacity: tabAktif === 't1' && posisi && urut < 0 ? 0.6 : 1 })
      .bindPopup(() => popupHtml(p));
    m.addTo(lPengepul); markerById[p.id] = m;
  });
}


/* ---------- BAGIAN 4: lokasi pengguna dan rekomendasi ---------- */
let sumberJarak = 'perkiraan';      // 'rute' = jarak lewat jalan (OSRM) | 'menghitung' | 'perkiraan' (cadangan)
let nomorHitung = 0;                // penanda agar hasil routing yang terlambat tidak menimpa pencarian yang lebih baru
const cacheRute = {};
const teksJarak = (o, singkat) => '± ' + km1(o.jr) + ' km' + (singkat ? '' : (o.rute ? ' lewat jalan' : ' (perkiraan)'));
function hitung(p) {
  const j = haversine(posisi.lat, posisi.lng, p.lat, p.lng);
  return { p, j, jr: j * FAKTOR_RUTE, rute: false, bersih: hargaBersih(p.harga, p.tarif_jemput) };
}
const urutHargaBersih = (a, b) => (b.bersih - a.bersih) || (a.jr - b.jr);
// Tahap 1 (langsung): saring JUMLAH_TERDEKAT pengepul terdekat dengan rumus Haversine, jarak sementara = perkiraan
// Tahap 2 (cadangan sambungan, di bawah): jarak diganti jarak rute jalan dari layanan routing OpenStreetMap
// Harga bersih = harga beli - biaya jemput; urut dari harga bersih tertinggi, bila sama yang lebih dekat dulu
function terdekatHaversine(daftar) {
  return daftar.map(hitung).sort((a, b) => a.j - b.j).slice(0, JUMLAH_TERDEKAT);
}
// Tampilkan JUMLAH_TAMPIL teratas menurut harga bersih. Bila pengepul terdekat tidak termasuk, ia ditambahkan di urutan terakhir
function pilihTampil(kandidat) {
  if (!kandidat.length) return [];
  const dekat = kandidat.reduce((a, b) => (b.jr < a.jr ? b : a));
  const hasil = kandidat.slice().sort(urutHargaBersih).slice(0, JUMLAH_TAMPIL);
  if (!hasil.includes(dekat)) hasil.push(dekat);
  return hasil;
}
function rekomendasi(daftar) { return pilihTampil(terdekatHaversine(daftar)); }
// Jarak rute jalan dari lokasi pengguna ke kandidat (satu panggilan "table" OSRM). Mengembalikan meter per kandidat atau null.
async function ambilJarakRute(asal, kandidat) {
  const kunci = asal.lat.toFixed(5) + ',' + asal.lng.toFixed(5) + '|' + kandidat.map(o => o.p.id).join(',');
  if (cacheRute[kunci]) return cacheRute[kunci];
  const koordinat = [asal].concat(kandidat.map(o => o.p)).map(t => t.lng.toFixed(6) + ',' + t.lat.toFixed(6)).join(';');
  const url = URL_ROUTING + koordinat + '?sources=0&annotations=distance';
  const kontrol = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const henti = kontrol ? setTimeout(() => kontrol.abort(), WAKTU_ROUTING_MS) : null;
  try {
    const r = await fetch(url, kontrol ? { signal: kontrol.signal } : undefined);
    if (!r.ok) return null;
    const d = await r.json();
    if (d.code !== 'Ok' || !d.distances || !d.distances[0]) return null;
    const hasil = d.distances[0].slice(1);
    if (hasil.length !== kandidat.length) return null;
    return (cacheRute[kunci] = hasil);
  } catch (e) { console.warn('Routing tidak tersedia, memakai perkiraan jarak.', e); return null; }
  finally { if (henti) clearTimeout(henti); }
}
// Hitung rekomendasi: tampil dulu dengan jarak perkiraan, lalu diperbarui bila jarak rute berhasil diambil
async function perbaruiRekomendasi(zoom) {
  const nomor = ++nomorHitung;
  if (!posisi) { hasilTerakhir = []; sumberJarak = 'perkiraan'; tampilkanHasil(zoom); return; }
  const kandidat = terdekatHaversine(filtered());
  sumberJarak = kandidat.length ? 'menghitung' : 'perkiraan';
  hasilTerakhir = pilihTampil(kandidat);
  tampilkanHasil(zoom);
  if (!kandidat.length) return;
  const jarak = await ambilJarakRute(posisi, kandidat);
  if (nomor !== nomorHitung || !posisi) return;               // pengguna sudah memilih lokasi lain
  if (jarak) {
    // per pengepul: pakai jarak rute hanya bila wajar; bila tidak ada / terlalu panjang dari garis lurus, tetap pakai perkiraan
    kandidat.forEach((o, i) => {
      const km = jarak[i] === null ? NaN : jarak[i] / 1000;
      if (isFinite(km) && km <= o.j * RASIO_RUTE_MAKS) { o.jr = km; o.rute = true; }
    });
    sumberJarak = kandidat.some(o => o.rute) ? 'rute' : 'perkiraan';
  } else sumberJarak = 'perkiraan';
  hasilTerakhir = pilihTampil(kandidat);
  tampilkanHasil(false);
}

function isiFilter() {
  [...new Set(rows.map(r => r.kabkota))].sort().forEach(k => $('filterKab').add(new Option(k, k)));
  $('filterKab').onchange = () => {
    perbarui();
    const f = filtered();
    if (!posisi && f.length) map.fitBounds(L.latLngBounds(f.map(p => [p.lat, p.lng])).pad(0.3), { maxZoom: 11 });
  };
}

function setPosisi(lat, lng) {
  posisi = { lat, lng };
  perbarui(true);
}

// Hitung ulang rekomendasi, gambar ulang peta, dan isi panel. zoom=true: peta menyesuaikan ke lokasi pengguna.
function perbarui(zoom) { perbaruiRekomendasi(zoom).catch(e => console.error(e)); }
function tampilkanHasil(zoom) {
  gambar(); renderHasil(); renderLegend();
  lPosisi.clearLayers();
  if (!posisi) return;
    L.circleMarker([posisi.lat, posisi.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#1565c0', fillOpacity: 1,
      bubblingMouseEvents: false })   // supaya klik di titik ini tidak ikut memindahkan lokasi
    .bindPopup('<b>Lokasi kebun Anda</b><br><button class="act sek" id="btnHapusTitik" style="margin-top:6px">Hapus lokasi ini</button>')
    .on('popupopen', () => { const b = document.getElementById('btnHapusTitik'); if (b) b.onclick = hapusLokasi; })
    .addTo(lPosisi);
  hasilTerakhir.forEach((o, i) => L.polyline([[posisi.lat, posisi.lng], [o.p.lat, o.p.lng]],
    { color: i === 0 ? '#c62828' : '#f9a825', weight: i === 0 ? 3 : 1.5, dashArray: '6 6', opacity: 0.9 }).addTo(lPosisi));
  if (zoom && hasilTerakhir.length)
    map.fitBounds(L.latLngBounds([[posisi.lat, posisi.lng], ...hasilTerakhir.map(o => [o.p.lat, o.p.lng])]).pad(0.15), { maxZoom: 13 });
}

// Tombol kontak untuk petani: telepon, WhatsApp, petunjuk arah
function tombolKontak(p) {
  const wa = p.telepon ? '62' + String(p.telepon).replace(/^(\+62|62|0)/, '') : null;
  return '<div class="aksi">' +
    (p.telepon ? '<a class="tombol" href="tel:' + esc(p.telepon) + '">Telepon</a><a class="tombol wa" href="https://wa.me/' + wa + '" target="_blank" rel="noopener">WhatsApp</a>'
               : '<span class="tanpa-telp">Nomor tidak dicantumkan</span>') +
    '<a class="tombol abu" href="' + urlRute(p) + '" target="_blank" rel="noopener">Arah</a></div>';
}
const infoTanggal = p => '<div class="' + (hargaLama(p.tanggal) ? 'lama' : 'abu') + ' kecil">Harga per ' + tglIndo(p.tanggal) + badgeKedaluwarsa(p) +
  (hargaLama(p.tanggal) ? ' · tanyakan harga terbaru sebelum menjual' : '') + '</div>';

// Pilihan terbaik: kartu besar dengan angka uang yang diterima
function kartuTerbaik(o) {
  const p = o.p;
  return '<div class="kartu terbaik" data-id="' + p.id + '">' +
    '<div class="label-atas">Paling untung</div>' +
    '<div class="judul">' + esc(p.nama) + '</div>' +
    '<div class="sub">' + esc(p.lokasi) + ', ' + esc(p.kabkota) + ' · ' + teksJarak(o) + '</div>' +
    '<div class="uang"><small>Uang diterima per kg</small><b>' + rp(o.bersih) + '</b></div>' +
    '<div class="rincian">Harga beli ' + rp(p.harga) + (p.tarif_jemput ? ' − jemput ' + rp(p.tarif_jemput) : ' · antar sendiri') + '</div>' +
    '<div class="pks">PKS tujuan: ' + teksPks(p) + ' · ' + p.kapasitas + ' ton/hari</div>' +
    bandingTerdekat(o) + infoTanggal(p) + labelSampel(p) + tombolKontak(p) + '</div>';
}
// Bila pilihan paling untung bukan yang terdekat, tunjukkan selisihnya supaya petani bisa menimbang jarak
const terdekat = () => hasilTerakhir.reduce((a, b) => (b.jr < a.jr ? b : a), hasilTerakhir[0]);
function bandingTerdekat(o) {
  const t = terdekat();
  if (!t || t.p.id === o.p.id || o.bersih <= t.bersih) return '';
  return '<div class="banding">' + rp(o.bersih - t.bersih) + '/kg lebih untung daripada pengepul terdekat (' + esc(t.p.nama) +
    ', ± ' + km1(t.jr) + ' km), tapi ± ' + km1(o.jr - t.jr) + ' km lebih jauh.</div>';
}
// Pilihan lain: baris ringkas, ketuk untuk membuka detail
function barisLain(o, i) {
  const p = o.p;
  return '<details class="baris-lain" data-id="' + p.id + '"><summary>' +
    '<span class="no">' + (i + 1) + '</span><span class="nama">' + esc(p.nama) + (terdekat().p.id === p.id ? ' <span class="badge biru">Terdekat</span>' : '') +
    '<small>' + teksJarak(o, true) + ' · ' + esc(p.kabkota) + '</small></span>' +
    '<span class="nilai">' + rp(o.bersih) + '<small>/kg</small></span></summary>' +
    '<div class="isi"><div class="rincian">Harga beli ' + rp(p.harga) + (p.tarif_jemput ? ' − jemput ' + rp(p.tarif_jemput) : ' · antar sendiri') + '</div>' +
    '<div class="pks">PKS tujuan: ' + teksPks(p) + ' · ' + p.kapasitas + ' ton/hari</div>' +
    infoTanggal(p) + labelSampel(p) + tombolKontak(p) + '</div></details>';
}

function renderHasil() {
  const box = $('hasil');
  $('hero').hidden = !!posisi; $('lokasiBar').hidden = !posisi;
  if (!posisi) { box.innerHTML = '<div class="kosong">Setelah lokasi kebun ditentukan, pengepul di sekitar Anda langsung tampil di sini, diurutkan dari <b>uang yang Anda terima per kg</b>.</div>'; return; }
  if (!hasilTerakhir.length) { box.innerHTML = '<div class="kosong">Tidak ada pengepul pada kabupaten/kota yang dipilih.</div>'; return; }
  box.innerHTML = kartuJangkauan() + kartuTerbaik(hasilTerakhir[0]) +
    (hasilTerakhir.length > 1 ? '<h4 class="sub-judul">Pilihan lain di sekitar Anda</h4>' + hasilTerakhir.slice(1).map((o, i) => barisLain(o, i + 1)).join('') : '') +
    '<details class="lipat"><summary>Bagaimana urutannya dihitung?</summary><div class="note">Uang diterima per kg = harga beli − biaya jemput per kg. ' +
    'Kami membandingkan ' + JUMLAH_TERDEKAT + ' pengepul terdekat lalu menampilkan ' + JUMLAH_TAMPIL + ' yang paling untung. Bila pengepul terdekat belum termasuk, ia ditambahkan di urutan terakhir. ' +
    (sumberJarak === 'rute' ? 'Jarak adalah jarak lewat jalan menurut layanan routing OpenStreetMap.'
      : sumberJarak === 'menghitung' ? 'Jarak lewat jalan sedang dihitung...'
      : 'Layanan routing tidak dapat dihubungi, jadi jarak berupa perkiraan (garis lurus × ' + FAKTOR_RUTE + ').') + '</div></details>';
  if ($('btnLihatJangkauan')) $('btnLihatJangkauan').onclick = () => { pilihanLapisan.batas = true; pilihanLapisan.jangkauan = true; bukaTab('t2'); zoomPekanbaru(); };
  if ($('btnUsulan')) $('btnUsulan').onclick = () => {
    const s = statusJangkauan(posisi.lat, posisi.lng); pilihanLapisan.usulan = true; bukaTab('t2');
    lapisan.usulan.eachLayer(l => { if (l.feature.properties.no === s.usulan.p.no) { map.setView(l.getLatLng(), 13); l.openPopup(); } });
  };
  // ketuk kartu/baris: sorot pengepul di peta
  box.querySelectorAll('[data-id]').forEach(el => el.addEventListener('click', e => {
    if (e.target.closest('a')) return;
    const m = markerById[el.dataset.id]; if (m) { map.panTo(m.getLatLng()); m.openPopup(); }
  }));
}

function cariGps() {
  if (!navigator.geolocation) { alert('Browser tidak mendukung lokasi. Ketuk lokasi kebun di peta.'); return; }
  const b = $('btnLokasi'); b.textContent = 'Mencari lokasi...';
  navigator.geolocation.getCurrentPosition(
    p => { b.textContent = 'Pakai lokasi saya (GPS)'; setPosisi(p.coords.latitude, p.coords.longitude); },
    () => { b.textContent = 'Pakai lokasi saya (GPS)'; alert('Lokasi tidak dapat diakses. Ketuk lokasi kebun Anda di peta.'); },
    { enableHighAccuracy: true, timeout: 15000 });
}
$('btnLokasi').onclick = cariGps;
$('btnLokasiLagi').onclick = cariGps;
map.on('click', e => {
  if (pilihLokasi) { setLokasiForm(e.latlng.lat, e.latlng.lng, null); return; }
  if (tabAktif === 't2') return;     // tab Peta Wilayah hanya untuk melihat analisis, klik peta tidak memilih lokasi kebun
  if (tabAktif !== 't1') bukaTab('t1');
  setPosisi(e.latlng.lat, e.latlng.lng);
});
function hapusLokasi() {
  posisi = null;
  map.closePopup();
  perbarui();
  const f = filtered();
  if (f.length) map.fitBounds(L.latLngBounds(f.map(p => [p.lat, p.lng])).pad(0.3), { maxZoom: 11 });
  else map.setView([0.65, 101.7], 8);
}
$('btnLokasiHapus').onclick = hapusLokasi;


/* ---------- BAGIAN 5: statistik untuk tab Analisis ---------- */
function normCdf(z) {                     // Abramowitz-Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429*t - 1.453152027)*t) + 1.421413741)*t - 0.284496736)*t + 0.254829592)*t*Math.exp(-z*z/2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
function nnr(pts, A_m2) {                 // Average Nearest Neighbor, proyeksi lokal pendekatan (meter)
  const lat0 = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const lng0 = pts.reduce((a, p) => a + p.lng, 0) / pts.length;
  const xy = pts.map(p => [(p.lng - lng0) * 111320 * Math.cos(lat0 * Math.PI / 180), (p.lat - lat0) * 110574]);
  const n = xy.length; let sum = 0;
  for (let i = 0; i < n; i++) {
    let m = Infinity;
    for (let j = 0; j < n; j++) if (i !== j) m = Math.min(m, Math.hypot(xy[i][0]-xy[j][0], xy[i][1]-xy[j][1]));
    sum += m;
  }
  const Do = sum / n, De = 0.5 / Math.sqrt(n / A_m2), se = 0.26136 / Math.sqrt(n * n / A_m2), z = (Do - De) / se;
  return { n, Do, De, NNR: Do / De, z, p: 2 * (1 - normCdf(Math.abs(z))) };
}

function analisis() {
  const pek = rows.filter(dalamPekanbaru);
  const harga = rows.map(r => r.harga), rata = a => a.reduce((s, x) => s + x, 0) / a.length;
  const jemput = rows.filter(r => r.tarif_jemput > 0);
  $('kpi').innerHTML =
    '<div><b>' + rows.length + '</b>pengepul terdata</div><div><b>' + new Set(rows.map(r => r.kabkota)).size + '</b>kabupaten/kota</div>' +
    '<div><b>' + rp(rata(harga)) + '</b>rata-rata harga beli/kg</div><div><b>' + jemput.length + '</b>pengepul menjemput</div>';
  $('acuan').innerHTML = 'Rata-rata harga beli pengepul <b>' + rp(Math.abs(rata(harga) - HARGA_ACUAN)) + '/kg ' +
    (rata(harga) < HARGA_ACUAN ? 'di bawah' : 'di atas') + '</b> harga acuan (' + rp(HARGA_ACUAN) + '/kg; ' + esc(ACUAN_INFO.sumber) + ', periode ' + esc(ACUAN_INFO.periode) + '). Harga acuan hanya pembanding, tidak dipakai dalam urutan rekomendasi. ' +
    'Rata-rata biaya jemput ' + (jemput.length ? rp(rata(jemput.map(r => r.tarif_jemput))) + '/kg.' : '–.');

  const rek = {}; rows.forEach(r => (rek[r.kabkota] = rek[r.kabkota] || []).push(r.harga));
  $('rekap').innerHTML = '<table><tr><th>Kabupaten/Kota</th><th>n</th><th>Rata-rata</th><th>Terendah</th><th>Tertinggi</th></tr>' +
    Object.entries(rek).sort((a, b) => b[1].length - a[1].length).map(([k, v]) =>
      '<tr><td>' + esc(k) + '</td><td>' + v.length + '</td><td>' + rp(rata(v)) + '</td><td>' + rp(Math.min(...v)) + '</td><td>' + rp(Math.max(...v)) + '</td></tr>').join('') + '</table>';

  renderANN(pek);
  renderTabelAnalisis();
  renderToggle();
}

function renderANN(pek) {
  const A = G.hasil && G.hasil.ann;
  if (A) {   // angka resmi hasil ArcMap (Average Nearest Neighbor, jarak Euclidean, proyeksi UTM 47N)
    $('nnr').innerHTML =
      '<table><tr><th>n (pengepul di dalam batas kota)</th><td>' + A.n + '</td></tr><tr><th>D̄<sub>O</sub> (m)</th><td>' + A.do_m.toLocaleString('id-ID') + '</td></tr>' +
      '<tr><th>D̄<sub>E</sub> (m)</th><td>' + A.de_m.toLocaleString('id-ID') + '</td></tr><tr><th>NNR</th><td>' + angkaID(A.nnr) + '</td></tr>' +
      '<tr><th>z-score</th><td>' + angkaID(A.z) + '</td></tr><tr><th>p-value</th><td>' + angkaID(A.p) + '</td></tr></table>' +
      '<div class="note">Pola sebaran: <b>' + esc(A.pola) + '</b> (p ' + (A.p < 0.05 ? '&lt;' : '&ge;') + ' 0,05). Luas wilayah ' + angkaID(A.luas_km2) + ' km². Hasil ArcMap 10.8.</div>' +
      (A.n < 30 ? '<div class="note kecil">Catatan: jumlah titik masih sedikit (n = ' + A.n + '), sehingga ANN kurang andal untuk menyimpulkan pola. Hasil ini dibaca bersama peta kepadatan (KDE) dan akan lebih kuat bila data pengepul bertambah.</div>' : '');
    return A;
  }
  if (pek.length < 3) { $('nnr').innerHTML = '<div class="note">Titik di Kota Pekanbaru belum cukup.</div>'; return; }
  const N = nnr(pek, LUAS_PEKANBARU_KM2 * 1e6);
  const pola = N.p < 0.05 ? (N.NNR < 1 ? 'mengelompok' : 'menyebar merata') : 'acak (tidak berbeda nyata)';
  $('nnr').innerHTML =
    '<table><tr><th>n (Pekanbaru)</th><td>' + N.n + '</td></tr><tr><th>NNR</th><td>' + N.NNR.toFixed(3) + '</td></tr>' +
    '<tr><th>z-score</th><td>' + N.z.toFixed(2) + '</td></tr><tr><th>p-value</th><td>' + N.p.toFixed(4) + '</td></tr></table>' +
    '<div class="note">Pola sebaran: <b>' + pola + '</b> (perhitungan sementara di browser).</div>';
  return N;
}

function renderTabelAnalisis() {
  const H = G.hasil;
  if (H && H.jangkauan) {
    const T = H.kebun.total_ha;
    $('tblJangkauan').innerHTML = '<table><tr><th>Jarak lewat jalan</th><th>Kebun terlayani</th><th>Belum terlayani</th></tr>' +
      H.jangkauan.map(r => '<tr><td>≤ ' + r.jarak_km + ' km</td><td>' + fmtHa(r.terlayani_ha) + ' ha (' + r.persen.toLocaleString('id-ID') + '%)</td><td>' +
        fmtHa(T - r.terlayani_ha) + ' ha (' + (100 - r.persen).toLocaleString('id-ID', { maximumFractionDigits: 2 }) + '%)</td></tr>').join('') + '</table>' +
      '<div class="note">Total kebun sawit rakyat ' + fmtHa(T) + ' ha (' + H.kebun.petak + ' petak, ' + esc(H.kebun.sumber) + '). Jangkauan dihitung dari ' +
      H.pengepul_jangkauan + ' pengepul di dalam dan sekitar kota (Service Area, jaringan jalan OpenStreetMap).</div>';
  } else $('tblJangkauan').innerHTML = '<div class="note">Belum ada hasil analisis jangkauan.</div>';
  if (H && H.jangkauan) {
    const lima = H.jangkauan.find(r => r.jarak_km === 5);
    $('ringkasWilayah').innerHTML = '<div class="ringkas">' +
      '<div class="angka-besar merah">' + Math.round(100 - lima.persen) + '%</div>' +
      '<div>kebun sawit rakyat di Kota Pekanbaru berjarak <b>lebih dari 5 km lewat jalan</b> dari pengepul (± ' + fmtHa(H.kebun.total_ha - lima.terlayani_ha) + ' dari ' + fmtHa(H.kebun.total_ha) + ' ha).</div></div>' +
      (G.usulan ? '<div class="ringkas"><div class="angka-besar">' + G.usulan.features.length + '</div><div>lokasi usulan titik pengumpulan baru dapat menjangkau ± ' + fmtHa(H.usulan_total_ha) +
        ' ha kebun tersebut, sehingga cakupan 5 km naik dari ' + Math.round(lima.persen) + '% menjadi ± ' +
        Math.round((lima.terlayani_ha + H.usulan_total_ha) / H.kebun.total_ha * 100) + '%.</div></div>' : '');
  } else $('ringkasWilayah').innerHTML = '';
  if (G.usulan) {
    $('tblUsulan').innerHTML = G.usulan.features.map(f => { const p = f.properties;
      return '<div class="usulan-item" data-no="' + p.no + '"><span class="bintang-kecil">&#9733;</span><div><b>Usulan ' + p.no + '</b> · Kec. ' + esc(p.kecamatan) +
        '<small>Menjangkau ± ' + fmtHa(p.luas_ha) + ' ha kebun (' + p.petak + ' petak)</small></div><span class="link">Lihat</span></div>'; }).join('') +
      '<div class="note kecil">Usulan dihitung dengan Location-Allocation (ArcMap): titik di persimpangan jalan yang paling banyak menjangkau kebun yang kini lebih dari 5 km dari pengepul.</div>';
    $('tblUsulan').querySelectorAll('.usulan-item').forEach(tr => tr.onclick = () => {
      setLapisan('usulan', true);
      lapisan.usulan.eachLayer(l => { if (String(l.feature.properties.no) === tr.dataset.no) { map.setView(l.getLatLng(), 13); l.openPopup(); } });
    });
  } else $('tblUsulan').innerHTML = '<div class="note">Belum ada hasil usulan titik.</div>';
}


/* ---------- BAGIAN 7: akun ---------- */
let akunMode = 'masuk';      // 'masuk' | 'daftar'
let pesanAkun = null;        // { jenis: 'err'|'ok', teks }
const pesanHtml = () => pesanAkun ? '<div class="pesan ' + pesanAkun.jenis + '">' + esc(pesanAkun.teks) + '</div>' : '';
const nilai = id => $(id).value;
const tampilPesan = (idEl, jenis, teks) => { $(idEl).innerHTML = '<div class="pesan ' + jenis + '">' + esc(teks) + '</div>'; };
const angka = id => parseFloat($(id).value);

function setLokasiForm(lat, lng, akurasi) {
  formLok = { lat, lng, akurasi };
  if ($('f_lat')) { $('f_lat').value = lat.toFixed(6); $('f_lng').value = lng.toFixed(6); }
  if ($('f_info')) $('f_info').textContent = 'Lokasi dipilih' + (akurasi ? ' (akurasi GPS ± ' + Math.round(akurasi) + ' m)' : ' dari peta') + '.';
  if (pinForm) map.removeLayer(pinForm);
  pinForm = L.marker([lat, lng], { draggable: true }).addTo(map);
  if (pinForm.on) pinForm.on('dragend', () => { const ll = pinForm.getLatLng(); setLokasiForm(ll.lat, ll.lng, null); });
}

async function renderAkun() {
  user = Backend.pengguna();
  const el = $('akun');
  if (!user) { el.innerHTML = formMasukDaftar(); pasangMasukDaftar(); return; }
  if (user.role === 'admin') { el.innerHTML = halamanAdmin(); pasangAdmin(); return; }
  el.innerHTML = halamanPengepul(); pasangPengepul();
}

/* --- pengunjung: masuk / daftar --- */
function formMasukDaftar() {
  const daftar = akunMode === 'daftar';
  return '<div class="langkah"><b>Untuk pengepul dan RAM</b>' +
    '<div class="note">Daftarkan usaha Anda sekali, lalu perbarui harga beli kapan saja. Petani di sekitar bisa langsung melihat harga, menelepon, dan mencari arah ke tempat Anda. Gratis.</div></div>' +
    '<div class="segmen"><button id="segMasuk" class="' + (daftar ? '' : 'on') + '">Masuk</button><button id="segDaftar" class="' + (daftar ? 'on' : '') + '">Daftar baru</button></div>' +
    pesanHtml() + '<div id="r_pesan"></div>' +
    (daftar ? '<label>Nama pemilik<input type="text" id="r_nama"></label>' : '') +
    '<label>Email<input type="email" id="r_email"></label>' +
    (daftar ? '<label>Nomor telepon/WA usaha<input type="tel" id="r_tel" placeholder="08123456789"></label>' : '') +
    '<label>Kata sandi<input type="password" id="r_pass"></label>' +
    (daftar ? '<label class="cek"><input type="checkbox" id="r_setuju"> Saya setuju data usaha saya (nama, lokasi, harga, biaya jemput) ditampilkan di peta.</label>' : '') +
    '<button class="act besar" id="btnAksi">' + (daftar ? 'Daftar' : 'Masuk') + '</button>' +
    (daftar ? '' : '<span class="link kecil" id="btnLupa">Lupa kata sandi?</span>') +
    '<div class="atau">atau</div><button class="act sek" id="btnGoogle">' + (daftar ? 'Daftar' : 'Masuk') + ' dengan Google</button>' +
    '<span class="link" id="lnk" hidden></span>';
}
function pasangMasukDaftar() {
  const ganti = mode => { akunMode = mode; pesanAkun = null; renderAkun(); };
  $('segMasuk').onclick = () => ganti('masuk');
  $('segDaftar').onclick = () => ganti('daftar');
  $('lnk').onclick = () => ganti(akunMode === 'daftar' ? 'masuk' : 'daftar');
  $('btnGoogle').onclick = async () => {
    try { await Backend.masukGoogle(); pesanAkun = null; } catch (e) { tampilPesan('r_pesan', 'err', e.message); return; }
    renderAkun();
  };
  if ($('btnLupa')) $('btnLupa').onclick = async () => {
    try { await Backend.lupaSandi(nilai('r_email')); tampilPesan('r_pesan', 'ok', 'Tautan untuk membuat kata sandi baru sudah dikirim ke email Anda (cek juga folder Spam).'); }
    catch (e) { tampilPesan('r_pesan', 'err', e.message); }
  };
  $('btnAksi').onclick = async () => {
    const tombol = $('btnAksi'); tombol.disabled = true; tombol.textContent = 'Memproses...';
    try {
      if (akunMode === 'daftar') {
        await Backend.daftar({ nama: nilai('r_nama'), email: nilai('r_email'), telepon: nilai('r_tel'), password: nilai('r_pass'), setuju: $('r_setuju').checked });
        pesanAkun = { jenis: 'ok', teks: 'Pendaftaran berhasil. Sekarang hubungkan akun dengan usaha Anda.' };
      } else {
        await Backend.masuk(nilai('r_email'), nilai('r_pass')); pesanAkun = null;
      }
    } catch (e) { tampilPesan('r_pesan', 'err', e.message); tombol.disabled = false; tombol.textContent = akunMode === 'daftar' ? 'Daftar' : 'Masuk'; return; }
    renderAkun();
  };
}

/* --- pengepul: harga hari ini + data usaha --- */
const LABEL_STATUS = { terverifikasi: 'Tampil di peta', menunggu: 'Menunggu pemeriksaan admin', ditolak: 'Ditolak admin' };
function badgeStatus(s) { return '<span class="badge ' + (s === 'terverifikasi' ? 'ok' : s === 'ditolak' ? 'tolak' : 'tunggu') + '">' + esc(LABEL_STATUS[s] || s) + '</span>'; }
let uidForm = null;
let modeUsaha = null;          // null = pilih, 'cari' = usaha sudah ada di peta, 'baru' = daftarkan usaha baru
let kataCari = '';
// Akun baru belum terhubung dengan usaha: pilih usaha yang sudah ada (data kuesioner) atau daftarkan usaha baru
function halamanHubungkan(formUsaha) {
  const k = Backend.klaimSaya(user.uid);
  if (k) return '<div class="langkah"><b>Menunggu persetujuan admin</b><div class="note">Anda meminta menghubungkan akun ini dengan <b>' + esc(k.nama) +
    '</b>. Tim peneliti akan menghubungi nomor WA Anda (' + esc(user.telepon) + ') untuk memastikan, biasanya dalam 1 hari. Setelah disetujui, Anda bisa langsung memperbarui harga.</div>' +
    '<span class="link" id="btnBatalKlaim">Batalkan permintaan</span></div>';
  if (modeUsaha === 'baru') return '<div class="langkah"><b>Daftarkan usaha baru</b><div class="note">Isi data usaha. Setelah diperiksa admin, usaha Anda tampil di peta petani.</div>' +
    '<span class="link" id="btnKembaliUsaha">&larr; Kembali</span></div>' + formUsaha;
  if (modeUsaha === 'cari' && !user.telepon) return '<div class="langkah"><b>Nomor WA Anda</b><div class="note">Admin akan menghubungi nomor ini untuk memastikan Anda pemilik usaha.</div>' +
    '<span class="link" id="btnKembaliUsaha">&larr; Kembali</span></div><div id="k_pesan"></div>' +
    '<label>Nomor telepon/WA<input type="tel" id="k_tel" placeholder="08123456789"></label><button class="act" id="btnSimpanWa">Lanjut</button>';
  if (modeUsaha === 'cari') {
    const q = kataCari.trim().toLowerCase();
    const daftar = Backend.belumDiklaim().filter(r => !q || (r.nama + ' ' + r.lokasi + ' ' + r.kabkota).toLowerCase().includes(q)).slice(0, 8);
    return '<div class="langkah"><b>Cari usaha Anda</b><div class="note">Ketik nama usaha atau desa. Pilih yang sesuai, lalu admin akan memastikan lewat nomor WA Anda.</div>' +
      '<input type="text" id="cariUsaha" placeholder="Contoh: Peron Sawit, Rumbai" value="' + esc(kataCari) + '">' +
      '<span class="link" id="btnKembaliUsaha">&larr; Kembali</span></div>' +
      '<div id="k_pesan"></div>' +
      (daftar.length ? daftar.map(r => '<div class="usaha-item"><div><b>' + esc(r.nama) + '</b><small>' + esc(r.lokasi) + ', ' + esc(r.kabkota) + '</small></div>' +
        '<button class="kecil" data-klaim="' + r.id + '">Ini usaha saya</button></div>').join('')
        : '<div class="kosong">Tidak ditemukan. Kalau usaha Anda belum ada di peta, <span class="link" id="btnKeBaru">daftarkan usaha baru</span>.</div>');
  }
  return '<div class="langkah"><b>Hubungkan akun dengan usaha Anda</b><div class="note">Langkah ini hanya sekali. Setelah itu Anda cukup memperbarui harga beli.</div></div>' +
    '<button class="pilihan" id="btnModeCari"><b>Usaha saya sudah ada di peta</b><small>Pernah mengisi kuesioner atau sudah tampil di peta. Cari lalu pilih usaha Anda.</small></button>' +
    '<button class="pilihan" id="btnModeBaru"><b>Usaha saya belum terdaftar</b><small>Isi nama, lokasi, harga, dan biaya jemput usaha Anda.</small></button>';
}
function pasangHubungkan() {
  const ke = m => { modeUsaha = m; pesanAkun = null; renderAkun(); };
  if ($('btnModeCari')) $('btnModeCari').onclick = () => ke('cari');
  if ($('btnModeBaru')) $('btnModeBaru').onclick = () => ke('baru');
  if ($('btnKeBaru')) $('btnKeBaru').onclick = () => ke('baru');
  if ($('btnKembaliUsaha')) $('btnKembaliUsaha').onclick = () => ke(null);
  if ($('btnBatalKlaim')) $('btnBatalKlaim').onclick = async () => {
    try { await Backend.batalKlaim(user.uid); } catch (e) { pesanAkun = { jenis: 'err', teks: e.message }; }
    ke(null);
  };
  if ($('btnSimpanWa')) $('btnSimpanWa').onclick = async () => {
    try { await Backend.simpanProfil({ telepon: nilai('k_tel') }); } catch (e) { tampilPesan('k_pesan', 'err', e.message); return; }
    renderAkun();
  };
  if ($('cariUsaha')) {
    const el = $('cariUsaha');
    el.oninput = () => { kataCari = el.value; renderAkun(); const b = $('cariUsaha'); b.focus(); b.setSelectionRange(b.value.length, b.value.length); };
  }
  $('akun').querySelectorAll('[data-klaim]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      const h = await Backend.klaimUsaha(user.uid, b.dataset.klaim);
      pesanAkun = { jenis: 'ok', teks: 'Permintaan untuk ' + h.nama + ' terkirim ke admin.' };
      modeUsaha = null; kataCari = '';
    } catch (e) { tampilPesan('k_pesan', 'err', e.message); b.disabled = false; return; }
    renderAkun();
  });
}
function halamanPengepul() {
  if (uidForm !== user.uid) { formLok = { lat: NaN, lng: NaN, akurasi: null }; uidForm = user.uid; }   // reset lokasi saat ganti akun
  const r = Backend.milik(user.uid) || {};
  if (r.lat !== undefined && !isFinite(formLok.lat)) formLok = { lat: r.lat, lng: r.lng, akurasi: null };
  const opsiKab = '<option value="">– pilih –</option>' + KABKOTA_RIAU.map(k => '<option' + (r.kabkota === k ? ' selected' : '') + '>' + k + '</option>').join('');
  const riwayat = (r.riwayat || []).slice().reverse().slice(0, 6).map(x => '<tr><td>' + esc(tglIndo(x.tanggal)) + '</td><td>' + rp(x.harga) + '</td></tr>').join('');
  const kepala = '<div class="akun-bar"><span>Halo, <b>' + esc(user.nama) + '</b></span><span class="link" id="btnKeluar">Keluar</span></div>' + pesanHtml();

  const lama = r.id && hargaLama(r.tanggal);
  const jemput = r.id && r.tarif_jemput > 0;
  const kartuHarga = r.id ?
    (lama ? '<div class="peringatan">Harga Anda belum diperbarui ' + umurHari(r.tanggal) + ' hari. Petani masih melihat harga lama.</div>' : '') +
    '<div class="kartu-harga"><div class="label-atas">' + esc(r.nama) + ' · ' + badgeStatus(r.status) + '</div>' +
    '<label>Harga beli TBS hari ini (Rp/kg)<input type="number" id="q_harga" class="input-besar" inputmode="numeric" value="' + (r.harga ?? '') + '"></label>' +
    '<label>Biaya jemput</label><div class="segmen kecil-seg"><button id="q_jt" class="' + (jemput ? '' : 'on') + '">Tidak menjemput</button>' +
      '<button id="q_jy" class="' + (jemput ? 'on' : '') + '">Menjemput</button></div>' +
    '<div id="q_tarifBox"' + (jemput ? '' : ' hidden') + '><input type="number" id="q_tarif" inputmode="numeric" placeholder="Biaya jemput (Rp/kg)" value="' + (jemput ? r.tarif_jemput : '') + '"></div>' +
    '<div class="pratinjau">Dilihat petani sebagai <b id="q_lihat"></b> diterima per kg</div>' +
    '<div class="note kecil">Terakhir diperbarui ' + esc(tglIndo(r.tanggal)) + '.</div>' +
    '<div id="q_pesan"></div><button class="act besar" id="btnHargaCepat">Simpan harga</button></div>'
    : '';

  const formUsaha =
    '<label>Nama usaha<input type="text" id="f_nama" value="' + esc(r.nama || '') + '"></label>' +
    '<div class="baris"><label>Kabupaten/kota<select id="f_kab">' + opsiKab + '</select></label><label>Kecamatan/desa<input type="text" id="f_lok" value="' + esc(r.lokasi || '') + '"></label></div>' +
    '<div class="baris"><label>Harga beli (Rp/kg)<input type="number" id="f_harga" value="' + (r.harga ?? '') + '"></label><label>Biaya jemput (Rp/kg)<input type="number" id="f_tarif" step="5" value="' + (r.tarif_jemput ?? '') + '"></label></div>' +
    '<div class="note">Isi biaya jemput 0 bila petani mengantar sendiri.</div>' +
    '<label>Kapasitas (ton/hari)<input type="number" id="f_kap" value="' + (r.kapasitas ?? '') + '"></label>' +
    '<label>PKS tujuan (pabrik tempat TBS dijual, boleh dikosongkan)<input type="text" id="f_pks" maxlength="100" placeholder="Contoh: PKS PT ... , Kampar" value="' + esc(r.pks_tujuan || '') + '"></label>' +
    '<label>Lokasi usaha</label><div class="baris"><button class="act sek" id="btnGps">Pakai GPS HP</button><button class="act sek" id="btnPeta">' + (pilihLokasi ? 'Selesai memilih' : 'Pilih di peta') + '</button></div>' +
    '<div class="baris"><input type="text" id="f_lat" readonly placeholder="latitude" value="' + (isFinite(formLok.lat) ? formLok.lat.toFixed(6) : '') + '"><input type="text" id="f_lng" readonly placeholder="longitude" value="' + (isFinite(formLok.lng) ? formLok.lng.toFixed(6) : '') + '"></div>' +
    '<div class="note" id="f_info">' + (pilihLokasi ? 'Ketuk titik di peta atau geser pin.' : 'Berdiri di lokasi usaha lalu tekan "Pakai GPS HP", atau pilih di peta.') + '</div>' +
    '<label class="cek"><input type="checkbox" id="f_tel"' + (r.tampil_telepon ? ' checked' : '') + '> Tampilkan nomor telepon/WA saya kepada petani</label>' +
    '<label class="cek"><input type="checkbox" id="f_setuju"> Saya setuju data usaha ini ditampilkan di peta.</label>' +
    '<div id="f_pesan"></div><button class="act" id="btnSimpan">Simpan data usaha</button>';

  if (!r.id) return kepala + halamanHubungkan(formUsaha);
  return kepala + kartuHarga +
    '<details class="lipat"><summary>Data usaha (nama, lokasi, kapasitas, nomor WA)</summary>' + formUsaha + '</details>' +
    (riwayat ? '<details class="lipat"><summary>Riwayat harga</summary><table><tr><th>Tanggal</th><th>Harga</th></tr>' + riwayat + '</table></details>' : '');
}
function pasangPengepul() {
  pasangHubungkan();
  $('btnKeluar').onclick = () => { Backend.keluar().catch(console.error); pesanAkun = null; pilihLokasi = false; akunMode = 'masuk'; modeUsaha = null; kataCari = ''; renderAkun(); };
  if ($('btnHargaCepat')) {
    let menjemput = !$('q_tarifBox').hidden;
    const lihat = () => { const h = angka('q_harga'), t = menjemput ? (angka('q_tarif') || 0) : 0;
      $('q_lihat').textContent = isFinite(h) ? rp(hargaBersih(h, t)) : '–'; };
    const pilih = y => { menjemput = y; $('q_jy').classList.toggle('on', y); $('q_jt').classList.toggle('on', !y); $('q_tarifBox').hidden = !y; lihat(); };
    $('q_jt').onclick = () => pilih(false); $('q_jy').onclick = () => pilih(true);
    $('q_harga').oninput = lihat; $('q_tarif').oninput = lihat; lihat();
    $('btnHargaCepat').onclick = async () => {
      const r = Backend.milik(user.uid), harga = angka('q_harga'), tarif = menjemput ? angka('q_tarif') : 0;
      const tombol = $('btnHargaCepat'); tombol.disabled = true; tombol.textContent = 'Menyimpan...';
      try {
        await Backend.simpan(user.uid, { nama: r.nama, kabkota: r.kabkota, lokasi: r.lokasi, harga, tarif_jemput: tarif,
          kapasitas: r.kapasitas, pks_tujuan: r.pks_tujuan, lat: r.lat, lng: r.lng, selisih_harga: harga - HARGA_ACUAN, tampil_telepon: r.tampil_telepon, setuju: true });
        pesanAkun = { jenis: 'ok', teks: 'Harga ' + rp(harga) + '/kg tersimpan' + (r.status === 'terverifikasi' ? ' dan langsung tampil di peta.' : '. Tampil setelah diperiksa admin.') };
        muatUlang();
      } catch (e) { tampilPesan('q_pesan', 'err', e.message); tombol.disabled = false; tombol.textContent = 'Simpan harga'; return; }
      renderAkun();
    };
  }
  if (!$('btnSimpan')) return;           // form data usaha sedang tidak ditampilkan
  $('btnGps').onclick = () => {
    if (!navigator.geolocation) { tampilPesan('f_pesan', 'err', 'Browser tidak mendukung GPS.'); return; }
    navigator.geolocation.getCurrentPosition(
      p => { setLokasiForm(p.coords.latitude, p.coords.longitude, p.coords.accuracy); map.setView([p.coords.latitude, p.coords.longitude], 14); },
      () => tampilPesan('f_pesan', 'err', 'GPS tidak dapat diakses. Gunakan "Pilih di peta".'),
      { enableHighAccuracy: true, timeout: 15000 });
  };
  $('btnPeta').onclick = () => {
    pilihLokasi = !pilihLokasi;
    $('btnPeta').textContent = pilihLokasi ? 'Selesai memilih' : 'Pilih di peta';
    $('f_info').textContent = pilihLokasi ? 'Ketuk titik di peta atau geser pin.' : 'Berdiri di lokasi usaha lalu tekan "Pakai GPS HP", atau pilih di peta.';
  };
  $('btnSimpan').onclick = async () => {
    const tombol = $('btnSimpan'); tombol.disabled = true; tombol.textContent = 'Menyimpan...';
    try {
      const lat = formLok.lat, lng = formLok.lng, harga = angka('f_harga'), punya = Backend.milik(user.uid);
      const r = await Backend.simpan(user.uid, { nama: nilai('f_nama'), kabkota: nilai('f_kab'), lokasi: nilai('f_lok'), harga, tarif_jemput: angka('f_tarif'),
        kapasitas: angka('f_kap'), pks_tujuan: nilai('f_pks'), lat, lng, selisih_harga: harga - HARGA_ACUAN,
        tampil_telepon: $('f_tel').checked, setuju: $('f_setuju').checked });
      pesanAkun = { jenis: 'ok', teks: r.status === 'terverifikasi' ? 'Data usaha tersimpan dan langsung tampil di peta.'
        : 'Data tersimpan. ' + (punya && punya.status === 'terverifikasi' ? 'Lokasi berubah, jadi admin memeriksa ulang sebelum tampil di peta.' : 'Menunggu pemeriksaan admin sebelum tampil di peta.') }; modeUsaha = null;
      pilihLokasi = false; if (pinForm) { map.removeLayer(pinForm); pinForm = null; }
      muatUlang();
    } catch (e) { tampilPesan('f_pesan', 'err', e.message); tombol.disabled = false; tombol.textContent = 'Simpan data usaha'; return; }   // isian tetap
    renderAkun();
  };
}

/* --- admin: verifikasi --- */
function halamanAdmin() {
  const data = Backend.daftarSemua(), klaim = Backend.daftarKlaim();
  const urutStatus = r => r.status === 'menunggu' ? 0 : r.status === 'ditolak' ? 1 : 2;
  const baris = data.slice().sort((a, b) => urutStatus(a) - urutStatus(b) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true })).map(r =>
    '<tr><td>' + esc(r.nama) + '<br><small>' + esc(r.kabkota) + (r.ownerUid ? ' · punya akun' : '') + '</small></td><td>' + r.harga + '</td><td>' + badgeStatus(r.status) + '</td><td>' +
    (r.status !== 'terverifikasi' ? '<button class="kecil" data-aksi="ok" data-id="' + esc(r.id) + '">Verifikasi</button>' : '') +
    (r.status !== 'ditolak' ? '<button class="kecil abu" data-aksi="tolak" data-id="' + esc(r.id) + '">Tolak</button>' : '') +
    '<button class="kecil merah" data-aksi="hapus" data-id="' + esc(r.id) + '">Hapus</button></td></tr>').join('');
  const hitung = s => data.filter(r => r.status === s).length;
  const blokKlaim = klaim.length ? '<h4>Permintaan menghubungkan akun ke usaha</h4><table><tr><th>Usaha</th><th>Pemohon</th><th>Aksi</th></tr>' +
    klaim.map(k => '<tr><td>' + esc(k.namaUsaha) + '<br><small>WA di data: ' + esc(k.teleponData || 'tidak ada') + '</small></td><td>' + esc(k.nama) +
      '<br><small>' + esc(k.telepon) + ' · ' + esc(tglIndo(k.tanggal)) + '</small></td><td><button class="kecil" data-klaim-ok="' + esc(k.uid) + '">Setujui</button>' +
      '<button class="kecil abu" data-klaim-tolak="' + esc(k.uid) + '">Tolak</button></td></tr>').join('') +
    '</table><div class="note">Hubungi nomor WA pemohon dan pastikan ia memang pemilik usaha sebelum menyetujui.</div>' : '';
  const blokImpor = data.length ? '' : '<div class="langkah"><b>Database masih kosong</b><div class="note">Masukkan 41 data hasil kuesioner (data/pengepul.geojson) ke Firestore. Cukup sekali.</div>' +
    '<button class="act" id="btnImpor">Impor data kuesioner</button></div>';
  const opsiKabA = '<option value="">– pilih –</option>' + KABKOTA_RIAU.map(k => '<option>' + k + '</option>').join('');
  const formTambah = '<details class="lipat"><summary>Tambah data awal dari instansi</summary>' +
    '<div class="note">Untuk pengepul yang datanya diperoleh dari dinas perkebunan, kecamatan, atau kelurahan. Data langsung berstatus terverifikasi.</div>' +
    '<label>Nama usaha<input type="text" id="a_nama"></label>' +
    '<div class="baris"><label>Kabupaten/kota<select id="a_kab">' + opsiKabA + '</select></label><label>Kecamatan/desa<input type="text" id="a_lok"></label></div>' +
    '<div class="baris"><label>Harga beli (Rp/kg)<input type="number" id="a_harga"></label><label>Biaya jemput (Rp/kg)<input type="number" id="a_tarif" step="5" value="0"></label></div>' +
    '<div class="baris"><label>Kapasitas (ton/hari)<input type="number" id="a_kap"></label><label>Nomor telepon (opsional)<input type="tel" id="a_tel" placeholder="08123456789"></label></div>' +
    '<label>PKS tujuan (opsional)<input type="text" id="a_pks" maxlength="100"></label>' +
    '<label>Sumber data<input type="text" id="a_sumber" placeholder="Contoh: Disbun Kota Pekanbaru, surat tgl ..."></label>' +
    '<label>Lokasi usaha</label><button class="act sek" id="btnPeta">' + (pilihLokasi ? 'Selesai memilih' : 'Pilih di peta') + '</button>' +
    '<div class="baris"><input type="text" id="f_lat" readonly placeholder="latitude" value="' + (isFinite(formLok.lat) ? formLok.lat.toFixed(6) : '') + '"><input type="text" id="f_lng" readonly placeholder="longitude" value="' + (isFinite(formLok.lng) ? formLok.lng.toFixed(6) : '') + '"></div>' +
    '<div class="note" id="f_info">Tekan "Pilih di peta", lalu ketuk titik di peta atau geser pin.</div>' +
    '<div id="a_pesan"></div><button class="act" id="btnTambahAdmin">Simpan data</button></details>';
  return '<div class="akun-bar"><span>Admin · <b>' + esc(user.email) + '</b></span><span class="link" id="btnKeluar">Keluar</span></div>' + pesanHtml() + blokImpor + formTambah +
    '<div class="kpi"><div><b>' + hitung('menunggu') + '</b>usaha baru menunggu</div><div><b>' + klaim.length + '</b>permintaan klaim</div><div><b>' + hitung('terverifikasi') + '</b>tampil di peta</div></div>' + blokKlaim +
    (data.length ? '<h4>Data pengepul (' + data.length + ')</h4><table><thead><tr><th>Pengepul</th><th>Harga</th><th>Status</th><th>Aksi</th></tr></thead><tbody>' + baris + '</tbody></table>' +
    '<div class="note">Hanya data terverifikasi yang tampil di peta dan dipakai dalam analisis.</div>' : '');
}
function pasangAdmin() {
  $('btnKeluar').onclick = () => { Backend.keluar().catch(console.error); pesanAkun = null; akunMode = 'masuk'; pilihLokasi = false; renderAkun(); };
  $('btnPeta').onclick = () => {
    pilihLokasi = !pilihLokasi;
    $('btnPeta').textContent = pilihLokasi ? 'Selesai memilih' : 'Pilih di peta';
    $('f_info').textContent = pilihLokasi ? 'Ketuk titik di peta atau geser pin.' : 'Tekan "Pilih di peta", lalu ketuk titik di peta atau geser pin.';
  };
  $('btnTambahAdmin').onclick = async () => {
    const tombol = $('btnTambahAdmin'); tombol.disabled = true; tombol.textContent = 'Menyimpan...';
    try {
      await Backend.tambahDataAwal({ nama: nilai('a_nama'), kabkota: nilai('a_kab'), lokasi: nilai('a_lok'), harga: angka('a_harga'),
        tarif_jemput: angka('a_tarif') || 0, kapasitas: angka('a_kap'), telepon: nilai('a_tel'), pks_tujuan: nilai('a_pks'), sumber: nilai('a_sumber'),
        lat: formLok.lat, lng: formLok.lng, selisih_harga: angka('a_harga') - HARGA_ACUAN });
      pesanAkun = { jenis: 'ok', teks: 'Data awal tersimpan dan langsung tampil di peta.' };
      pilihLokasi = false; if (pinForm) { map.removeLayer(pinForm); pinForm = null; }
      formLok = { lat: NaN, lng: NaN, akurasi: null };
      muatUlang();
    } catch (e) { tampilPesan('a_pesan', 'err', e.message); tombol.disabled = false; tombol.textContent = 'Simpan data'; return; }
    renderAkun();
  };
  const jalankan = async (b, fn) => {
    b.disabled = true;
    try { await fn(); pesanAkun = null; } catch (e) { pesanAkun = { jenis: 'err', teks: e.message }; }
    renderAkun();
  };
  if ($('btnImpor')) $('btnImpor').onclick = () => jalankan($('btnImpor'), async () => {
    const n = await Backend.imporKuesioner(); setTimeout(() => { pesanAkun = { jenis: 'ok', teks: n + ' data kuesioner berhasil dimasukkan ke database.' }; renderAkun(); }, 0);
  });
  $('akun').querySelectorAll('[data-klaim-ok],[data-klaim-tolak]').forEach(b => b.onclick = () =>
    jalankan(b, () => Backend.putuskanKlaim(b.dataset.klaimOk || b.dataset.klaimTolak, !!b.dataset.klaimOk)));
  $('akun').querySelectorAll('button[data-aksi]').forEach(b => b.onclick = () => {
    const id = b.dataset.id;
    if (b.dataset.aksi === 'hapus' && !confirm('Hapus data ini dari database? Tindakan ini tidak bisa dibatalkan.')) return;
    jalankan(b, () => b.dataset.aksi === 'ok' ? Backend.ubahStatus(id, 'terverifikasi')
      : b.dataset.aksi === 'tolak' ? Backend.ubahStatus(id, 'ditolak') : Backend.hapus(id));
  });
}


/* ---------- BAGIAN 8: tab panel dan menjalankan program ---------- */
const TABS = [['t1','p1'], ['t2','p2'], ['t3','p3'], ['t4','p4']];
function bukaTab(b) {
  if (b === tabAktif) return;
  if (tabAktif === 't1' || tabAktif === 't2') vistaTab[tabAktif] = { c: map.getCenter(), z: map.getZoom() };
  TABS.forEach(([bb, pp]) => { $(bb).classList.toggle('on', bb === b); $(pp).classList.toggle('on', pp === TABS.find(t => t[0] === b)[1]); });
  tabAktif = b;
  if (b !== 't3' && pilihLokasi) { pilihLokasi = false; }
  map.closePopup();
  terapkanTampilan();
  if (b === 't3') renderAkun();
  if (b === 't2' || b === 't1') {
    const v = vistaTab[b];
    if (v) map.setView(v.c, v.z);
    else if (b === 't2') zoomPekanbaru();
  }
}
TABS.forEach(([b]) => $(b).onclick = () => bukaTab(b));

function muatUlang() {                    // ambil ulang data terverifikasi lalu gambar ulang peta dan analisis
  rows = Backend.terverifikasi(); tandaBelum = tandaBelumVerif();
  perbarui(); analisis();
}
// Data di database berubah (oleh pengguna ini atau orang lain): perbarui tampilan
function sedangMengisi() { const a = document.activeElement; return !!a && $('akun').contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName); }
let tandaBelum = '';
const tandaBelumVerif = () => (Backend.belumTerverifikasi ? Backend.belumTerverifikasi() : []).map(p => p.id + p.status + p.lat + p.lng).join('|');
function saatBerubah(jenis) {
  if (jenis === 'data') muatUlang();
  else if (tandaBelum !== tandaBelumVerif()) { tandaBelum = tandaBelumVerif(); gambar(); renderLegend(); }
  if ($('p3').classList.contains('on') && !sedangMengisi() && !pilihLokasi) renderAkun();
}

async function muatAcuan() {
  const d = await ambil('data/harga_acuan.json');
  if (d && Number(d.harga) > 0) { HARGA_ACUAN = Number(d.harga); ACUAN_INFO = { periode: d.periode || ACUAN_INFO.periode, sumber: d.sumber || ACUAN_INFO.sumber }; }
}
async function init() {
  try {
    await Promise.all([Backend.init('data/pengepul.geojson'), muatAnalisis(), muatAcuan()]);
    rows = Backend.terverifikasi();
    tandaBelum = tandaBelumVerif();
    isiFilter(); perbarui(); analisis();
    if (rows.length) map.fitBounds(L.latLngBounds(rows.map(p => [p.lat, p.lng])).pad(0.05));
    Backend.onChange(saatBerubah);
  } catch (err) {
    console.error(err);
    alert('Data gagal dimuat: ' + err.message + '\nBuka lewat Live Server / GitHub Pages (bukan klik dua kali), pastikan ada koneksi internet dan folder data/ ada.');
  }
}
const siap = init();
if (typeof module !== 'undefined') module.exports = { siap };
