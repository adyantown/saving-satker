# Saving Satker

Aplikasi pencatatan uang persediaan berbasis Node.js, Express, dan Turso.

## Menjalankan lokal

1. Salin `.env.example` menjadi `.env`, lalu isi `TURSO_DATABASE_URL` dan `TURSO_AUTH_TOKEN`.
2. Jalankan `npm.cmd install`.
3. Jalankan `npm.cmd start`.
4. Buka `http://localhost:3000`.

## Impor CSV awal

CSV sumber diharapkan mengikuti format ekspor Google Sheets lama dengan dua baris judul sebelum header.

```powershell
npm.cmd run import:csv
```

Untuk mengganti seluruh transaksi yang sudah ada:

```powershell
node import_csv.js data_satker.csv --replace
```
