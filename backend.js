/* =====================================================================
   backend.js  –  PENYIMPANAN DATA DENGAN FIREBASE
   - Firebase Authentication : daftar/masuk email + kata sandi, masuk dengan Google
   - Cloud Firestore         : koleksi pengepul, users, klaim
   Data dibaca secara langsung (realtime) lalu disimpan di memori, sehingga
   main.js bisa membacanya tanpa menunggu. Fungsi yang MENULIS data bersifat async.
   Keamanan sungguhan ada di aturan Firestore (firestore.rules), bukan di file ini.
   ===================================================================== */
const Backend = (() => {
  const BBOX_RIAU = { latMin: -1.3, latMax: 2.6, lngMin: 99.9, lngMax: 105.2 };   // sama dengan firestore.rules
  const HARGA = { min: 1000, max: 6000 }, TARIF = { min: 0, max: 300 } /* biaya jemput Rp/kg */, KAP = { min: 1, max: 1000 };

  let auth = null, db = null, urlData = null;
  let publik = [], dariBerkas = false, cacheBerkas = null;     // data terverifikasi (untuk semua pengunjung)
  let profil = null, memuatAkun = false;                     // pengguna yang sedang masuk
  let punyaSaya = [], klaimku = null;                        // pengepul: usaha miliknya + permintaan klaim
  let semuaData = [], semuaKlaim = [];                       // admin: semua data + semua permintaan
  let lepas = [];                                            // fungsi berhenti mendengar (saat ganti akun)
  let cadangan = null;                                       // nama/telepon saat daftar (sebelum dokumen users tersimpan)
  const pendengar = [];

  const galat = pesan => { throw new Error(pesan); };
  const jeda = ms => new Promise(r => setTimeout(r, ms));
  const hariIni = () => { const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const bersih = o => JSON.parse(JSON.stringify(o));          // buang nilai undefined (ditolak Firestore)
  const keRecord = d => Object.assign({}, d.data(), { id: d.id });
  const kabari = jenis => pendengar.forEach(f => { try { f(jenis); } catch (e) { console.error(e); } });
  const onChange = f => { pendengar.push(f); };

  /* ---------- pesan galat Firebase dalam bahasa Indonesia ---------- */
  const PESAN = {
    'auth/email-already-in-use': 'Email sudah terdaftar. Silakan masuk.',
    'auth/invalid-email': 'Format email tidak valid.',
    'auth/weak-password': 'Kata sandi minimal 6 karakter.',
    'auth/invalid-credential': 'Email atau kata sandi salah.',
    'auth/invalid-login-credentials': 'Email atau kata sandi salah.',
    'auth/wrong-password': 'Email atau kata sandi salah.',
    'auth/user-not-found': 'Email belum terdaftar.',
    'auth/missing-password': 'Kata sandi wajib diisi.',
    'auth/too-many-requests': 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.',
    'auth/network-request-failed': 'Tidak ada koneksi internet.',
    'auth/popup-closed-by-user': 'Jendela login Google ditutup sebelum selesai.',
    'auth/cancelled-popup-request': 'Jendela login Google ditutup sebelum selesai.',
    'auth/unauthorized-domain': 'Alamat web ini belum diizinkan di Firebase (Authentication > Settings > Authorized domains).',
    'auth/operation-not-allowed': 'Metode login ini belum diaktifkan di Firebase Console.',
    'permission-denied': 'Ditolak oleh aturan keamanan database.',
    'unavailable': 'Database tidak dapat dihubungi. Periksa koneksi internet.'
  };
  async function coba(fn) {
    try { return await fn(); }
    catch (e) { if (e && e.code) { console.error(e); throw new Error(PESAN[e.code] || e.message); } throw e; }
  }

  /* ---------- mulai: hubungkan ke Firebase ---------- */
  async function init(url) {
    urlData = url;
    if (typeof firebase === 'undefined') galat('Library Firebase gagal dimuat. Periksa koneksi internet.');
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    auth = firebase.auth(); db = firebase.firestore();
    if (auth.getRedirectResult) auth.getRedirectResult().catch(e => console.error(e));   // hasil login Google lewat redirect (HP)

    const siapPublik = new Promise(selesai => {
      db.collection('pengepul').where('status', '==', 'terverifikasi').onSnapshot(async s => {
        publik = s.docs.map(keRecord); dariBerkas = false;
        if (!publik.length) await pakaiBerkas();     // database masih kosong: tampilkan data kuesioner dari berkas
        selesai(); kabari('data');
      }, async err => { console.error(err); await pakaiBerkas(); selesai(); kabari('data'); });
    });
    const siapAkun = new Promise(selesai => {
      auth.onAuthStateChanged(async u => { await gantiPengguna(u); selesai(); kabari('akun'); });
    });
    await Promise.all([siapPublik, siapAkun]);
  }

  // Cadangan bila database kosong/gagal dihubungi: data kuesioner dibaca dari berkas (hanya untuk dilihat)
  async function bacaBerkas() {
    if (!cacheBerkas) cacheBerkas = await fetch(urlData).then(r => r.json());
    return cacheBerkas.features.map(f => {
      const p = f.properties, tgl = p.tanggal || hariIni();
      return bersih(Object.assign({}, p, { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
        tanggal: tgl, tarif_jemput: p.tarif_jemput ?? 0, pks_tujuan: p.pks_tujuan || null, status: 'terverifikasi', ownerUid: null,
        tampil_telepon: !!p.tampil_telepon, telepon: p.tampil_telepon && p.telepon ? String(p.telepon) : null,
        riwayat: [{ tanggal: tgl, harga: p.harga }] }));
    });
  }
  async function pakaiBerkas() {
    try { publik = (await bacaBerkas()).map(r => Object.assign(r, { id: String(r.id) })); dariBerkas = true; }
    catch (e) { console.error(e); publik = []; }
  }

  // Dengarkan perubahan sebuah query/dokumen; selesai setelah data pertama diterima
  function dengar(ref, simpanKe) {
    return new Promise(selesai => {
      let pertama = true;
      const henti = ref.onSnapshot(s => {
        simpanKe(s);
        if (pertama) { pertama = false; selesai(); } else kabari('akun');
      }, err => { console.error(err); if (pertama) { pertama = false; selesai(); } });
      lepas.push(henti);
    });
  }

  async function gantiPengguna(u) {
    memuatAkun = true;
    lepas.forEach(f => { try { f(); } catch (e) {} }); lepas = [];
    punyaSaya = []; klaimku = null; semuaData = []; semuaKlaim = [];
    if (!u) { profil = null; memuatAkun = false; return; }
    const admin = u.uid === ADMIN_UID;
    profil = { uid: u.uid, nama: u.displayName || u.email, email: u.email, telepon: '', role: admin ? 'admin' : 'pengepul' };
    const tunggu = [dengar(db.collection('users').doc(u.uid), s => {
      let d = s.exists ? s.data() : {};
      if (!s.exists && cadangan && cadangan.email === u.email) d = cadangan;
      if (profil && profil.uid === u.uid) Object.assign(profil, { nama: d.nama || profil.nama, telepon: d.telepon || '' });
    })];
    if (admin) {
      tunggu.push(dengar(db.collection('pengepul'), s => { semuaData = s.docs.map(keRecord); }));
      tunggu.push(dengar(db.collection('klaim'), s => { semuaKlaim = s.docs.map(d => Object.assign({}, d.data(), { uid: d.id })); }));
    } else {
      tunggu.push(dengar(db.collection('pengepul').where('ownerUid', '==', u.uid), s => { punyaSaya = s.docs.map(keRecord); }));
      tunggu.push(dengar(db.collection('klaim').doc(u.uid), s => { klaimku = s.exists ? s.data() : null; }));
    }
    await Promise.all(tunggu);
    memuatAkun = false;
  }
  async function tungguAkun(uid) {               // tunggu sampai data akun selesai dimuat
    for (let i = 0; i < 200; i++) { if (!memuatAkun && profil && profil.uid === uid) return; await jeda(50); }
  }

  /* ---------- autentikasi ---------- */
  const polaTelepon = t => /^(\+62|62|0)8[0-9]{7,12}$/.test(String(t || '').replace(/[\s-]/g, ''));
  async function daftar({ nama, email, telepon, password, setuju }) {
    nama = (nama || '').trim(); email = (email || '').trim().toLowerCase(); telepon = (telepon || '').replace(/[\s-]/g, '');
    if (!nama) galat('Nama lengkap wajib diisi.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) galat('Format email tidak valid.');
    if (!polaTelepon(telepon)) galat('Nomor telepon tidak valid (contoh 08123456789).');
    if ((password || '').length < 6) galat('Kata sandi minimal 6 karakter.');
    if (!setuju) galat('Anda harus menyetujui penggunaan data.');
    cadangan = { email, nama, telepon };
    const cred = await coba(() => auth.createUserWithEmailAndPassword(email, password));
    await coba(async () => {
      await cred.user.updateProfile({ displayName: nama });
      await db.collection('users').doc(cred.user.uid).set({ nama, email, telepon, dibuat: hariIni() });
    });
    await tungguAkun(cred.user.uid);
    return profil;
  }
  async function masuk(email, password) {
    email = (email || '').trim().toLowerCase();
    if (!email || !password) galat('Email dan kata sandi wajib diisi.');
    const cred = await coba(() => auth.signInWithEmailAndPassword(email, password));
    await tungguAkun(cred.user.uid);
    return profil;
  }
  async function masukGoogle() {
    const provider = new firebase.auth.GoogleAuthProvider();
    let cred;
    try { cred = await auth.signInWithPopup(provider); }
    catch (e) {
      if (e && ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) {
        await auth.signInWithRedirect(provider); return null;           // halaman akan berpindah ke Google lalu kembali
      }
      if (e && e.code) { console.error(e); throw new Error(PESAN[e.code] || e.message); } throw e;
    }
    const u = cred.user;
    await coba(async () => {                                            // buat profil bila belum ada
      const ref = db.collection('users').doc(u.uid);
      if (!(await ref.get()).exists) await ref.set({ nama: u.displayName || u.email, email: u.email, telepon: '', dibuat: hariIni() });
    });
    await tungguAkun(u.uid);
    return profil;
  }
  async function simpanProfil({ telepon }) {
    const u = wajibMasuk(); telepon = (telepon || '').replace(/[\s-]/g, '');
    if (!polaTelepon(telepon)) galat('Nomor WA tidak valid (contoh 08123456789).');
    await coba(() => db.collection('users').doc(u.uid).set({ nama: u.nama, email: u.email, telepon }, { merge: true }));
    if (profil && profil.uid === u.uid) profil.telepon = telepon;
  }
  async function lupaSandi(email) {
    email = (email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) galat('Tulis email Anda dulu di kolom Email.');
    await coba(() => auth.sendPasswordResetEmail(email));
  }
  function keluar() {                             // langsung kosongkan sesi agar tampilan bisa diperbarui seketika
    profil = null; lepas.forEach(f => { try { f(); } catch (e) {} }); lepas = [];
    punyaSaya = []; klaimku = null; semuaData = []; semuaKlaim = [];
    return auth.signOut();
  }
  const pengguna = () => profil ? Object.assign({}, profil) : null;
  function wajibMasuk() { if (!profil) galat('Silakan masuk terlebih dahulu.'); return profil; }
  function wajibAdmin() { if (!profil || profil.role !== 'admin') galat('Hanya admin yang diizinkan.'); }

  /* ---------- data pengepul ---------- */
  const terverifikasi = () => publik.slice();
  const milik = uid => (profil && profil.uid === uid && punyaSaya[0]) || null;
  const sumberBerkas = () => dariBerkas;
  // Data yang belum terverifikasi/ditolak diberi label di peta, hanya untuk admin (semua) dan pemilik (miliknya sendiri)
  const belumTerverifikasi = () => !profil ? [] :
    (profil.role === 'admin' ? semuaData : punyaSaya).filter(r => r.status !== 'terverifikasi' && isFinite(r.lat) && isFinite(r.lng));

  function validasi(d) {
    if (!(d.nama || '').trim()) galat('Nama usaha wajib diisi.');
    if (!d.kabkota) galat('Kabupaten/kota wajib dipilih.');
    if (!(d.harga >= HARGA.min && d.harga <= HARGA.max)) galat(`Harga beli harus antara Rp${HARGA.min} dan Rp${HARGA.max} per kg.`);
    if (!(d.tarif_jemput >= TARIF.min && d.tarif_jemput <= TARIF.max)) galat(`Biaya jemput harus antara Rp${TARIF.min} dan Rp${TARIF.max} per kg (isi 0 bila tidak menjemput).`);
    if (!(d.kapasitas >= KAP.min && d.kapasitas <= KAP.max)) galat(`Kapasitas harus antara ${KAP.min} dan ${KAP.max} ton/hari.`);
    if ((d.pks_tujuan || '').length > 100) galat('Nama PKS tujuan maksimal 100 huruf.');
    if (!isFinite(d.lat) || !isFinite(d.lng)) galat('Lokasi belum ditentukan. Gunakan GPS atau pilih titik di peta.');
    const b = BBOX_RIAU;
    if (d.lat < b.latMin || d.lat > b.latMax || d.lng < b.lngMin || d.lng > b.lngMax) galat('Koordinat berada di luar wilayah Provinsi Riau.');
  }
  // Pengepul hanya menulis datanya sendiri; status hanya diubah admin (dijaga juga oleh firestore.rules)
  async function simpan(uid, d) {
    const u = wajibMasuk(); if (u.uid !== uid || u.role !== 'pengepul') galat('Tidak diizinkan.');
    if (!d.setuju) galat('Anda harus menyetujui penggunaan data.');
    validasi(d);
    const lama = milik(uid);
    if (!lama && klaimku) galat('Masih ada permintaan menghubungkan usaha yang menunggu admin.');
    const tgl = hariIni();
    const isi = {
      nama: d.nama.trim(), kabkota: d.kabkota, lokasi: (d.lokasi || '').trim() || d.kabkota,
      lat: Number(d.lat), lng: Number(d.lng), harga: Number(d.harga), tarif_jemput: Number(d.tarif_jemput), kapasitas: Number(d.kapasitas),
      pks_tujuan: (d.pks_tujuan || '').trim() || null,
      selisih_harga: Number.isFinite(d.selisih_harga) ? Math.round(d.selisih_harga * 100) / 100 : 0,
      tanggal: tgl, tampil_telepon: !!d.tampil_telepon,
      telepon: d.tampil_telepon ? (u.telepon || (lama && lama.telepon) || null) : null,
      riwayat: ((lama && lama.riwayat) || []).concat([{ tanggal: tgl, harga: Number(d.harga) }]).slice(-300)
    };
    // Jangan kirim kolom pks_tujuan kosong bila dokumen belum punya: aturan Firestore lama (belum di-Publish ulang) menolaknya
    if (!isi.pks_tujuan && !(lama && lama.pks_tujuan)) delete isi.pks_tujuan;
    if (lama) {
      const lokasiBerubah = Math.abs(lama.lat - isi.lat) > 1e-6 || Math.abs(lama.lng - isi.lng) > 1e-6;
      isi.status = lokasiBerubah ? 'menunggu' : lama.status;           // lokasi baru harus diperiksa ulang admin
      await coba(() => db.collection('pengepul').doc(lama.id).update(isi));
      return Object.assign({}, lama, isi);
    }
    Object.assign(isi, { ownerUid: uid, status: 'menunggu' });
    await coba(() => db.collection('pengepul').doc(uid).set(isi));      // id dokumen = uid: satu akun satu usaha baru
    return Object.assign({ id: uid }, isi);
  }

  /* ---------- klaim usaha: pengepul yang datanya sudah ada (kuesioner) menghubungkan akunnya ---------- */
  // Semua klaim diperiksa admin. (Mencocokkan nomor WA otomatis tidak dipakai, karena nomor yang
  // tampil di peta bisa dilihat siapa saja sehingga orang lain bisa mengaku-aku.)
  const belumDiklaim = () => dariBerkas ? [] : publik.filter(r => !r.ownerUid)
    .map(r => ({ id: r.id, nama: r.nama, lokasi: r.lokasi, kabkota: r.kabkota }));
  const klaimSaya = uid => (profil && profil.uid === uid && klaimku) ? Object.assign({}, klaimku, { nama: klaimku.namaUsaha, pemohon: klaimku.nama }) : null;
  async function klaimUsaha(uid, id) {
    const u = wajibMasuk(); if (u.uid !== uid || u.role !== 'pengepul') galat('Tidak diizinkan.');
    if (!u.telepon) galat('Isi nomor WA Anda terlebih dahulu.');
    if (milik(uid)) galat('Akun ini sudah terhubung dengan satu usaha.');
    if (klaimku) galat('Masih ada permintaan yang menunggu persetujuan admin.');
    const r = publik.find(x => x.id === String(id));
    if (!r || r.ownerUid) galat('Usaha ini tidak bisa dipilih (sudah terhubung dengan akun lain).');
    await coba(() => db.collection('klaim').doc(uid).set({ pengepulId: r.id, namaUsaha: r.nama, nama: u.nama, telepon: u.telepon, tanggal: hariIni() }));
    return { langsung: false, nama: r.nama };
  }
  async function batalKlaim(uid) { await coba(() => db.collection('klaim').doc(uid).delete()); }

  /* ---------- admin ---------- */
  function daftarSemua() { wajibAdmin(); return semuaData.slice(); }
  function daftarKlaim() {
    wajibAdmin();
    return semuaKlaim.map(k => { const r = semuaData.find(x => x.id === k.pengepulId) || {};
      return Object.assign({}, k, { teleponData: r.telepon || null, sudahAdaPemilik: !!r.ownerUid }); });
  }
  async function putuskanKlaim(uidPemohon, setuju) {
    wajibAdmin();
    const k = semuaKlaim.find(x => x.uid === uidPemohon); if (!k) galat('Permintaan tidak ditemukan.');
    const batch = db.batch();
    if (setuju) {
      const r = semuaData.find(x => x.id === k.pengepulId);
      if (!r) galat('Data usaha sudah tidak ada.');
      if (r.ownerUid) galat('Usaha ini sudah terhubung dengan akun lain.');
      batch.update(db.collection('pengepul').doc(r.id), { ownerUid: uidPemohon });
      semuaKlaim.filter(x => x.pengepulId === k.pengepulId && x.uid !== uidPemohon)     // permintaan lain untuk usaha yang sama
        .forEach(x => batch.delete(db.collection('klaim').doc(x.uid)));
    }
    batch.delete(db.collection('klaim').doc(uidPemohon));
    await coba(() => batch.commit());
  }
  async function ubahStatus(id, status) {
    wajibAdmin(); if (!['terverifikasi', 'ditolak', 'menunggu'].includes(status)) galat('Status tidak valid.');
    await coba(() => db.collection('pengepul').doc(String(id)).update({ status }));
  }
  async function hapus(id) { wajibAdmin(); await coba(() => db.collection('pengepul').doc(String(id)).delete()); }
  // Admin memasukkan data awal pengepul yang diperoleh dari instansi (dinas, kecamatan, kelurahan)
  async function tambahDataAwal(d) {
    wajibAdmin(); validasi(d);
    const t = (d.telepon || '').replace(/[\s-]/g, '');
    if (t && !polaTelepon(t)) galat('Nomor telepon tidak valid (contoh 08123456789), atau kosongkan.');
    const tgl = hariIni();
    const isi = {
      nama: d.nama.trim(), kabkota: d.kabkota, lokasi: (d.lokasi || '').trim() || d.kabkota,
      lat: Number(d.lat), lng: Number(d.lng), harga: Number(d.harga), tarif_jemput: Number(d.tarif_jemput), kapasitas: Number(d.kapasitas),
      pks_tujuan: (d.pks_tujuan || '').trim() || null,
      selisih_harga: Number.isFinite(d.selisih_harga) ? Math.round(d.selisih_harga * 100) / 100 : 0,
      tanggal: tgl, tampil_telepon: !!t, telepon: t || null, sumber: (d.sumber || '').trim() || 'instansi',
      riwayat: [{ tanggal: tgl, harga: Number(d.harga) }], status: 'terverifikasi', ownerUid: null
    };
    const ref = await coba(() => db.collection('pengepul').add(isi));
    return Object.assign({ id: ref.id }, isi);
  }
  // Sekali saja: masukkan data kuesioner (data/pengepul.geojson) ke Firestore
  async function imporKuesioner() {
    wajibAdmin();
    if (semuaData.length) galat('Database sudah berisi data. Impor hanya untuk database yang masih kosong.');
    const data = await bacaBerkas();
    const batch = db.batch();
    data.forEach(r => { const id = String(r.id); const isi = Object.assign({}, r); delete isi.id;
      isi.no_kuesioner = r.id; batch.set(db.collection('pengepul').doc(id), isi); });
    await coba(() => batch.commit());
    return data.length;
  }

  return { init, onChange, daftar, masuk, masukGoogle, simpanProfil, lupaSandi, keluar, pengguna,
           terverifikasi, milik, sumberBerkas, simpan, belumDiklaim, klaimUsaha, klaimSaya, batalKlaim,
           daftarSemua, daftarKlaim, putuskanKlaim, ubahStatus, hapus, imporKuesioner, tambahDataAwal, belumTerverifikasi, BBOX_RIAU };
})();
if (typeof module !== 'undefined') module.exports = { Backend };
