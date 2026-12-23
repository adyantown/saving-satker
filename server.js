require('dotenv').config();
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

if (!process.env.SESSION_SECRET || !process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD_HASH) {
  throw new Error('Konfigurasi admin belum lengkap: butuh SESSION_SECRET, ADMIN_USERNAME, dan ADMIN_PASSWORD_HASH');
}

app.set('trust proxy', 1);
app.use(session({
  name: 'saving_satker.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function requireAdmin(req, res, next) {
  if (!req.session?.isAdmin) {
    return res.status(401).json({ error: 'Perlu login administrator' });
  }
  next();
}

function requireCsrf(req, res, next) {
  const submittedToken = req.get('X-CSRF-Token');
  if (!req.session?.csrfToken || !submittedToken ||
      req.session.csrfToken.length !== submittedToken.length ||
      !crypto.timingSafeEqual(Buffer.from(req.session.csrfToken), Buffer.from(submittedToken))) {
    return res.status(403).json({ error: 'Token keamanan tidak valid' });
  }
  next();
}

app.get('/api/auth/csrf', (req, res) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  res.json({ csrfToken: req.session.csrfToken });
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    isAdmin: Boolean(req.session?.isAdmin),
    username: req.session?.isAdmin ? process.env.ADMIN_USERNAME : null
  });
});

app.post('/api/auth/login', requireCsrf, async (req, res, next) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const validUsername = username.length === process.env.ADMIN_USERNAME.length &&
      crypto.timingSafeEqual(Buffer.from(username), Buffer.from(process.env.ADMIN_USERNAME));
    const validPassword = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);

    if (!validUsername || !validPassword) {
      return res.status(401).json({ error: 'Username atau password salah' });
    }

    req.session.regenerate(error => {
      if (error) return next(error);
      req.session.isAdmin = true;
      req.session.username = process.env.ADMIN_USERNAME;
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      res.json({
        isAdmin: true,
        username: process.env.ADMIN_USERNAME,
        csrfToken: req.session.csrfToken
      });
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', requireCsrf, (req, res, next) => {
  req.session.destroy(error => {
    if (error) return next(error);
    res.clearCookie('saving_satker.sid');
    res.json({ isAdmin: false });
  });
});

const VALID_TYPES = new Set(['Saldo Awal', 'Uang Masuk', 'Uang Keluar']);

async function initializeDatabase() {
  await db.batch([
    `CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tanggal TEXT NOT NULL,
      jenis_transaksi TEXT NOT NULL CHECK(jenis_transaksi IN ('Saldo Awal', 'Uang Masuk', 'Uang Keluar')),
      uraian TEXT NOT NULL,
      nominal_masuk INTEGER NOT NULL DEFAULT 0,
      nominal_keluar INTEGER NOT NULL DEFAULT 0,
      lampiran_url TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER,
      aksi TEXT NOT NULL,
      detail_perubahan TEXT NOT NULL,
      waktu TEXT DEFAULT (datetime('now', '+7 hours'))
    )`
  ], 'write');
}

function parseMoney(value) {
  const number = Number.parseInt(String(value ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(number) ? number : 0;
}

function validateTransaction(body) {
  const jenis = String(body.jenis_transaksi ?? '').trim();
  const tanggal = String(body.tanggal ?? '').trim();
  const uraian = String(body.uraian ?? '').trim();
  const lampiran = String(body.lampiran_url ?? '').trim();

  if (!VALID_TYPES.has(jenis)) {
    throw Object.assign(new Error('Jenis transaksi tidak valid'), { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
    throw Object.assign(new Error('Tanggal harus menggunakan format YYYY-MM-DD'), { status: 400 });
  }
  if (!uraian) {
    throw Object.assign(new Error('Uraian wajib diisi'), { status: 400 });
  }

  let nominalMasuk = parseMoney(body.nominal_masuk);
  let nominalKeluar = parseMoney(body.nominal_keluar);
  if (jenis === 'Uang Keluar') {
    nominalMasuk = 0;
  } else {
    nominalKeluar = 0;
  }

  if (nominalMasuk < 0 || nominalKeluar < 0) {
    throw Object.assign(new Error('Nominal tidak boleh negatif'), { status: 400 });
  }

  return {
    tanggal,
    jenis_transaksi: jenis,
    uraian,
    nominal_masuk: nominalMasuk,
    nominal_keluar: nominalKeluar,
    lampiran_url: lampiran || null
  };
}

async function getAuditLogInsert(transactionId, action, oldData, newData) {
  const detail = {
    lama: oldData,
    baru: newData,
    perubahan: oldData && newData
      ? Object.fromEntries(Object.keys(newData).filter(key => oldData[key] !== newData[key]).map(key => [key, {
          dari: oldData[key],
          ke: newData[key]
        }]))
      : undefined
  };
  await db.execute({
    sql: `INSERT INTO audit_logs (transaction_id, aksi, detail_perubahan)
          VALUES (?, ?, ?)`,
    args: [transactionId, action, JSON.stringify(detail)]
  });
}

app.get('/api/transactions', async (_req, res, next) => {
  try {
    const result = await db.execute(`
      WITH ordered AS (
        SELECT id, tanggal, jenis_transaksi, uraian, nominal_masuk, nominal_keluar,
               lampiran_url, created_at, updated_at,
               SUM(nominal_masuk - nominal_keluar) OVER (
                 ORDER BY tanggal ASC, id ASC
                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
               ) AS sisa_saldo
        FROM transactions
      )
      SELECT * FROM ordered
      ORDER BY tanggal DESC, id DESC
    `);
    const totals = await db.execute(`
      SELECT
        COALESCE(SUM(nominal_masuk), 0) AS total_masuk,
        COALESCE(SUM(nominal_keluar), 0) AS total_keluar,
        COALESCE(SUM(nominal_masuk - nominal_keluar), 0) AS sisa_saldo
      FROM transactions
    `);

    const transactions = result.rows.map(row => ({
      ...row,
      nominal_masuk: Number(row.nominal_masuk),
      nominal_keluar: Number(row.nominal_keluar),
      sisa_saldo: Number(row.sisa_saldo)
    }));
    const summaryRow = totals.rows[0];
    res.json({
      summary: {
        sisa_saldo: Number(summaryRow.sisa_saldo),
        total_masuk: Number(summaryRow.total_masuk),
        total_keluar: Number(summaryRow.total_keluar)
      },
      transactions
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/transactions', requireAdmin, requireCsrf, async (req, res, next) => {
  try {
    const data = validateTransaction(req.body);
    const result = await db.execute({
      sql: `INSERT INTO transactions
            (tanggal, jenis_transaksi, uraian, nominal_masuk, nominal_keluar, lampiran_url)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [data.tanggal, data.jenis_transaksi, data.uraian, data.nominal_masuk, data.nominal_keluar, data.lampiran_url]
    });
    await getAuditLogInsert(Number(result.lastInsertRowid), 'INSERT', null, data);
    res.status(201).json({ id: Number(result.lastInsertRowid), ...data });
  } catch (error) {
    next(error);
  }
});

app.put('/api/transactions/:id', requireAdmin, requireCsrf, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'ID transaksi tidak valid' });

    const existingResult = await db.execute({
      sql: 'SELECT * FROM transactions WHERE id = ?',
      args: [id]
    });
    if (!existingResult.rows.length) return res.status(404).json({ error: 'Transaksi tidak ditemukan' });

    const data = validateTransaction(req.body);
    const oldData = { ...existingResult.rows[0] };
    delete oldData.id;
    delete oldData.created_at;
    delete oldData.updated_at;

    await db.batch([
      {
        sql: `UPDATE transactions
              SET tanggal = ?, jenis_transaksi = ?, uraian = ?, nominal_masuk = ?,
                  nominal_keluar = ?, lampiran_url = ?, updated_at = CURRENT_TIMESTAMP
              WHERE id = ?`,
        args: [data.tanggal, data.jenis_transaksi, data.uraian, data.nominal_masuk, data.nominal_keluar, data.lampiran_url, id]
      },
      {
        sql: `INSERT INTO audit_logs (transaction_id, aksi, detail_perubahan)
              VALUES (?, 'UPDATE', ?)`,
        args: [id, JSON.stringify({
          lama: oldData,
          baru: data,
          perubahan: Object.fromEntries(Object.keys(data).filter(key => oldData[key] !== data[key]).map(key => [key, {
            dari: oldData[key],
            ke: data[key]
          }]))
        })]
      }
    ], 'write');
    res.json({ id, ...data });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/transactions/:id', requireAdmin, requireCsrf, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'ID transaksi tidak valid' });

    const existingResult = await db.execute({
      sql: 'SELECT * FROM transactions WHERE id = ?',
      args: [id]
    });
    if (!existingResult.rows.length) return res.status(404).json({ error: 'Transaksi tidak ditemukan' });

    const oldData = { ...existingResult.rows[0] };
    await db.batch([
      {
        sql: 'DELETE FROM transactions WHERE id = ?',
        args: [id]
      },
      {
        sql: `INSERT INTO audit_logs (transaction_id, aksi, detail_perubahan)
              VALUES (?, 'DELETE', ?)`,
        args: [id, JSON.stringify({ lama: oldData, baru: null })]
      }
    ], 'write');
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/audit-logs', requireAdmin, async (_req, res, next) => {
  try {
    const result = await db.execute(`
      SELECT id, transaction_id, aksi, detail_perubahan, waktu
      FROM audit_logs
      ORDER BY id DESC
      LIMIT 500
    `);
    const logs = result.rows.map(row => ({
      ...row,
      detail_perubahan: JSON.parse(row.detail_perubahan)
    }));
    res.json(logs);
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(error.status || 500).json({
    error: error.status ? error.message : 'Terjadi kesalahan pada server'
  });
});

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Saving Satker berjalan di http://localhost:${PORT}`);
    });
  })
  .catch(error => {
    console.error('Gagal menginisialisasi database:', error);
    process.exit(1);
  });
