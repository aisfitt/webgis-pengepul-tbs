"""Membuat kode QR (qr-webgis.svg) untuk tautan WebGIS, sesuai Luaran 4.1 proposal.
Pemakaian:  pip install qrcode   lalu   python buat_qr.py https://aisfitt.github.io/webgis-pengepul-tbs/
Ganti alamat dengan alamat WebGIS yang sebenarnya bila berbeda, lalu unggah ulang qr-webgis.svg."""
import sys, qrcode, qrcode.image.svg
url = sys.argv[1] if len(sys.argv) > 1 else "https://aisfitt.github.io/webgis-pengepul-tbs/"
img = qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage, box_size=10, border=2)
img.save("qr-webgis.svg")
open("qr-webgis.txt", "w", encoding="utf-8").write(url)
print("QR dibuat untuk:", url)
