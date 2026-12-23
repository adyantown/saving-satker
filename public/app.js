const state = { transactions: [], isAdmin: false, csrfToken: '' };
const rupiah = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
const rows = document.querySelector('#transactionRows');
const transactionDialog = document.querySelector('#transactionDialog');
const auditDialog = document.querySelector('#auditDialog');
const loginDialog = document.querySelector('#loginDialog');

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 1800);
}

async function copyText(value) {
  await navigator.clipboard.writeText(value);
  showToast('Berhasil disalin!');
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(state.csrfToken ? { 'X-CSRF-Token': state.csrfToken } : {})
    }
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || 'Permintaan gagal');
  }
  return response.status === 204 ? null : response.json();
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[character]);
}

function badgeClass(type) {
  if (type === 'Saldo Awal') return 'balance';
  if (type === 'Uang Masuk') return 'income';
  return 'outcome';
}

async function loadTransactions() {
  const data = await api('/api/transactions');
  state.transactions = data.transactions;
  document.querySelector('#currentBalance').textContent = rupiah.format(data.summary.sisa_saldo);
  document.querySelector('#totalIncome').textContent = rupiah.format(data.summary.total_masuk);
  document.querySelector('#totalOutcome').textContent = rupiah.format(data.summary.total_keluar);

  rows.innerHTML = data.transactions.map(transaction => {
    const lampiran = transaction.lampiran_url
      ? /^https?:\/\//i.test(transaction.lampiran_url)
        ? `<a href="${escapeHtml(transaction.lampiran_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(transaction.lampiran_url)}</a>`
        : `<span class="copyable" data-copy="${escapeHtml(transaction.lampiran_url)}">${escapeHtml(transaction.lampiran_url)}</span>`
      : '-';
    return `<tr>
      <td class="copyable" data-copy="${escapeHtml(transaction.tanggal)}">${escapeHtml(transaction.tanggal)}</td>
      <td><span class="badge ${badgeClass(transaction.jenis_transaksi)}">${escapeHtml(transaction.jenis_transaksi)}</span></td>
      <td class="copyable" data-copy="${escapeHtml(transaction.uraian)}">${escapeHtml(transaction.uraian)}</td>
      <td class="right copyable" data-copy="${transaction.nominal_masuk}">${rupiah.format(transaction.nominal_masuk)}</td>
      <td class="right copyable" data-copy="${transaction.nominal_keluar}">${rupiah.format(transaction.nominal_keluar)}</td>
      <td class="right copyable" data-copy="${transaction.sisa_saldo}">${rupiah.format(transaction.sisa_saldo)}</td>
      <td>${lampiran}</td>
      ${state.isAdmin ? `<td>
        <button class="action-button" type="button" data-edit="${transaction.id}">Edit</button>
        <button class="action-button delete" type="button" data-delete="${transaction.id}">Hapus</button>
      </td>` : ''}
    </tr>`;
  }).join('');
}

function updateNominalFields() {
  const type = document.querySelector('#jenisTransaksi').value;
  const masuk = document.querySelector('#nominalMasuk');
  const keluar = document.querySelector('#nominalKeluar');
  if (type === 'Uang Keluar') {
    masuk.value = 0;
    document.querySelector('#masukField').classList.add('hidden');
    document.querySelector('#keluarField').classList.remove('hidden');
  } else if (type === 'Saldo Awal' || type === 'Uang Masuk') {
    keluar.value = 0;
    document.querySelector('#keluarField').classList.add('hidden');
    document.querySelector('#masukField').classList.remove('hidden');
  } else {
    document.querySelector('#masukField').classList.remove('hidden');
    document.querySelector('#keluarField').classList.remove('hidden');
  }
}

function openCreateForm() {
  document.querySelector('#transactionForm').reset();
  document.querySelector('#transactionId').value = '';
  document.querySelector('#formTitle').textContent = 'Tambah Transaksi';
  document.querySelector('#tanggal').value = new Date().toISOString().slice(0, 10);
  updateNominalFields();
  transactionDialog.showModal();
}

function openEditForm(id) {
  const transaction = state.transactions.find(item => item.id === id);
  if (!transaction) return;
  document.querySelector('#transactionId').value = transaction.id;
  document.querySelector('#formTitle').textContent = 'Edit Transaksi';
  document.querySelector('#tanggal').value = transaction.tanggal;
  document.querySelector('#jenisTransaksi').value = transaction.jenis_transaksi;
  document.querySelector('#uraian').value = transaction.uraian;
  document.querySelector('#nominalMasuk').value = transaction.nominal_masuk;
  document.querySelector('#nominalKeluar').value = transaction.nominal_keluar;
  document.querySelector('#lampiranUrl').value = transaction.lampiran_url || '';
  updateNominalFields();
  transactionDialog.showModal();
}

document.querySelector('#openForm').addEventListener('click', openCreateForm);
document.querySelector('#jenisTransaksi').addEventListener('change', updateNominalFields);

document.querySelector('#transactionForm').addEventListener('submit', async event => {
  event.preventDefault();
  const id = document.querySelector('#transactionId').value;
  const payload = {
    tanggal: document.querySelector('#tanggal').value,
    jenis_transaksi: document.querySelector('#jenisTransaksi').value,
    uraian: document.querySelector('#uraian').value,
    nominal_masuk: document.querySelector('#nominalMasuk').value,
    nominal_keluar: document.querySelector('#nominalKeluar').value,
    lampiran_url: document.querySelector('#lampiranUrl').value
  };
  try {
    await api(id ? `/api/transactions/${id}` : '/api/transactions', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload)
    });
    transactionDialog.close();
    showToast(id ? 'Transaksi berhasil diperbarui' : 'Transaksi berhasil ditambahkan');
    await loadTransactions();
  } catch (error) {
    showToast(error.message);
  }
});

rows.addEventListener('click', async event => {
  const copyTarget = event.target.closest('[data-copy]');
  if (copyTarget) {
    try { await copyText(copyTarget.dataset.copy); } catch (_) { showToast('Gagal menyalin teks'); }
  }
  const edit = event.target.closest('[data-edit]');
  if (edit) openEditForm(Number(edit.dataset.edit));
  const remove = event.target.closest('[data-delete]');
  if (remove) {
    if (!window.confirm('Hapus transaksi ini? Tindakan akan tercatat pada audit log.')) return;
    try {
      await api(`/api/transactions/${remove.dataset.delete}`, { method: 'DELETE' });
      showToast('Transaksi berhasil dihapus');
      await loadTransactions();
    } catch (error) {
      showToast(error.message);
    }
  }
});

async function loadAuditLogs() {
  const logs = await api('/api/audit-logs');
  document.querySelector('#auditLogs').innerHTML = logs.map(log => `
    <article class="audit-item">
      <div class="audit-meta">
        <strong>${escapeHtml(log.aksi)} - Transaksi #${escapeHtml(log.transaction_id)}</strong>
        <span>${escapeHtml(log.waktu)} WIB</span>
      </div>
      <pre>${escapeHtml(JSON.stringify(log.detail_perubahan, null, 2))}</pre>
    </article>
  `).join('') || '<p>Belum ada riwayat perubahan.</p>';
  auditDialog.showModal();
}

document.querySelector('#openAudit').addEventListener('click', async () => {
  try { await loadAuditLogs(); } catch (error) { showToast(error.message); }
});

document.querySelectorAll('[data-close]').forEach(button => {
  button.addEventListener('click', () => document.querySelector(`#${button.dataset.close}`).close());
});

function applyAdminUi() {
  document.querySelectorAll('.admin-only').forEach(element => {
    element.classList.toggle('hidden', !state.isAdmin);
  });
  document.querySelector('#openLogin').classList.toggle('hidden', state.isAdmin);
  document.querySelector('#openLogin').textContent = state.isAdmin ? '' : 'Login Admin';
  document.querySelectorAll('th.admin-only').forEach(element => {
    element.classList.toggle('hidden', !state.isAdmin);
  });
  loadTransactions().catch(error => showToast(error.message));
}

async function initializeAuth() {
  const csrf = await api('/api/auth/csrf');
  state.csrfToken = csrf.csrfToken;
  const auth = await api('/api/auth/me');
  state.isAdmin = auth.isAdmin;
  applyAdminUi();
}

document.querySelector('#openLogin').addEventListener('click', () => {
  document.querySelector('#loginForm').reset();
  loginDialog.showModal();
});

document.querySelector('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const auth = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.querySelector('#adminUsername').value,
        password: document.querySelector('#adminPassword').value
      })
    });
    state.isAdmin = auth.isAdmin;
    state.csrfToken = auth.csrfToken;
    loginDialog.close();
    showToast('Login administrator berhasil');
    applyAdminUi();
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector('#logout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
    state.isAdmin = false;
    showToast('Berhasil logout');
    applyAdminUi();
  } catch (error) {
    showToast(error.message);
  }
});

initializeAuth().catch(error => showToast(error.message));
