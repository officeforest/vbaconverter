const $ = (id) => document.getElementById(id);

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`panel-${target}`).classList.add('active');
  });
});

async function loadStatus() {
  const st = await window.api.getAuthStatus();
  $('input-client-id').value = st.googleClientId || '';
  $('oauth-status-text').textContent = st.isGoogleAuthenticated
    ? 'Googleアカウント: ログイン済み'
    : 'Googleアカウント: 未ログイン';
  $('btn-google-logout').classList.toggle('hidden', !st.isGoogleAuthenticated);
}

$('btn-save-settings').addEventListener('click', async () => {
  await window.api.saveConfig({
    googleClientId: $('input-client-id').value,
    googleClientSecret: $('input-client-secret').value
  });
  $('input-client-secret').value = '';
  await loadStatus();
  alert('OAuth設定を暗号化保存しました。');
});

$('btn-google-login').addEventListener('click', async () => {
  try {
    await window.api.loginGoogle();
    await loadStatus();
    alert('Googleアカウントの認証が完了しました！');
  } catch (err) {
    alert(`Google認証エラー: ${err.message}`);
  }
});

$('btn-google-logout').addEventListener('click', async () => {
  await window.api.logoutGoogle();
  await loadStatus();
});

$('btn-reset-auth').addEventListener('click', async () => {
  if (!confirm('保存されているGoogle OAuth設定とトークンをすべて削除しますか？')) return;
  await window.api.resetAuth();
  $('input-client-id').value = '';
  $('input-client-secret').value = '';
  await loadStatus();
  alert('OAuth認証情報をすべて初期化しました。');
});

$('btn-reset-db').addEventListener('click', async () => {
  if (!confirm('履歴DBを完全にリセットしますか？（OAuth認証は保持されます）')) return;
  try {
    await window.api.resetDb();
    alert('履歴データベースを初期化しました。');
  } catch (err) {
    alert(`DBリセットエラー: ${err.message}`);
  }
});

$('btn-open-script-settings').addEventListener('click', () => {
  window.api.openExternal('https://script.google.com/home/usersettings');
});

$('btn-close-settings').addEventListener('click', () => {
  window.api.closeSettings();
});

loadStatus();
