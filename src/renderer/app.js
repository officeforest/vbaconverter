let selectedFilePaths = [];
let jobsCache = [];
let activeJobId = null;
let activeRevisions = [];
let activeFiles = [];

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadge(status) {
  const map = {
    PENDING: ['待機中', 'badge-warn', false],
    ANALYZING: ['解析中...', 'badge-info', true],
    CONVERTING: ['GAS変換中...', 'badge-info', true],
    DEPLOYING: ['デプロイ中...', 'badge-info', true],
    SUCCESS: ['完了', 'badge-ok', false],
    FAILED: ['失敗', 'badge-err', false]
  };
  const [label, cls, spinning] = map[status] || [status, 'badge-warn', false];
  const spinHtml = spinning ? '<span class="spinner spinner-xs"></span>' : '';
  return `<span class="badge ${cls}">${spinHtml}${label}</span>`;
}

// ==========================================
// 認証ステータス表示
// ==========================================
function applyAuthBadge(st) {
  const badge = $('auth-badge');
  if (st.isGoogleAuthenticated) {
    badge.textContent = '準備完了（Google OAuth2接続済）';
    badge.className = 'badge badge-ok';
  } else {
    badge.textContent = 'API / OAuth未設定';
    badge.className = 'badge badge-warn';
  }
}

async function refreshAuthStatus() {
  const st = await window.api.getAuthStatus();
  applyAuthBadge(st);
}

// ==========================================
// 履歴一覧 & 詳細表示
// ==========================================
async function loadJobs() {
  jobsCache = await window.api.getJobs();
  renderJobList();
  if (activeJobId) {
    const exists = jobsCache.some((j) => j.id === activeJobId);
    if (exists) await loadJobDetail(activeJobId);
    else clearDetail();
  }
}

function renderJobList() {
  const container = $('job-list');
  if (!jobsCache.length) {
    container.innerHTML = '<p class="muted small">変換履歴はまだありません。</p>';
    return;
  }

  container.innerHTML = jobsCache
    .map(
      (j) => `
      <div class="job-item ${j.id === activeJobId ? 'active' : ''}" data-id="${j.id}">
        <div class="job-item-top">
          <span class="job-name">${escapeHtml(j.file_name)}</span>
          ${statusBadge(j.status)}
        </div>
        <div class="job-meta">
          <span>警告: ${j.warning_count || 0}件</span>
          <span>${escapeHtml(j.updated_at || '')}</span>
        </div>
        <div class="job-card-actions">
          ${j.status === 'FAILED' ? `<button class="btn-xs btn-secondary btn-card-retry" data-id="${j.id}">再実行</button>` : ''}
          <button class="btn-xs btn-ghost-danger btn-card-delete" data-id="${j.id}">削除</button>
        </div>
      </div>`
    )
    .join('');

  container.querySelectorAll('.job-item').forEach((el) => {
    el.addEventListener('click', () => {
      activeJobId = Number(el.dataset.id);
      renderJobList();
      loadJobDetail(activeJobId);
    });
  });

  container.querySelectorAll('.btn-card-retry').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.id);
      try {
        await window.api.retryJob(id);
      } catch (err) {
        alert(`再実行エラー: ${err.message}`);
      }
    });
  });

  container.querySelectorAll('.btn-card-delete').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.id);
      if (!confirm('この変換履歴を削除しますか？')) return;
      await window.api.deleteJob(id);
      if (activeJobId === id) clearDetail();
      await loadJobs();
    });
  });
}

function clearDetail() {
  activeJobId = null;
  $('detail-empty').classList.remove('hidden');
  $('detail-content').classList.add('hidden');
}

async function executePromptRevision(promptText, triggerBtn = null) {
  const prompt = (promptText || '').trim();
  if (!prompt || !activeJobId) return;

  const reviseBtn = $('btn-revise');
  const statusEl = $('revise-status');
  const allQuickBtns = document.querySelectorAll('.btn-quick-fix');

  const origLabel = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) triggerBtn.textContent = '修正中...';
  reviseBtn.disabled = true;
  allQuickBtns.forEach((b) => { b.disabled = true; });
  statusEl.textContent = 'Geminiで個別修正コードを生成・上書きデプロイ中...';

  try {
    await window.api.reviseJob({ jobId: activeJobId, userPrompt: prompt });
    statusEl.textContent = '上書きデプロイ完了！';
    await loadJobDetail(activeJobId);
  } catch (err) {
    statusEl.textContent = '';
    alert(`再変換エラー: ${err.message}`);
    if (triggerBtn) triggerBtn.textContent = origLabel;
  } finally {
    reviseBtn.disabled = false;
    document.querySelectorAll('.btn-quick-fix').forEach((b) => { b.disabled = false; });
  }
}

async function loadJobDetail(jobId) {
  const { job, revisions, logs } = await window.api.getJobDetail(jobId);
  if (!job) return clearDetail();

  activeRevisions = revisions || [];
  $('detail-empty').classList.add('hidden');
  $('detail-content').classList.remove('hidden');

  $('detail-title').textContent = job.file_name;
  $('detail-path').textContent = job.source_file_path;

  const btnSheet = $('btn-open-sheet');
  if (job.spreadsheet_url) {
    btnSheet.classList.remove('hidden');
    btnSheet.onclick = () => window.api.openExternal(job.spreadsheet_url);
  } else {
    btnSheet.classList.add('hidden');
  }

  const btnRetry = $('btn-retry-job');
  if (job.status === 'FAILED') {
    btnRetry.classList.remove('hidden');
    btnRetry.onclick = async () => {
      try {
        await window.api.retryJob(job.id);
      } catch (err) {
        alert(`再実行エラー: ${err.message}`);
      }
    };
  } else {
    btnRetry.classList.add('hidden');
  }

  renderProgress(job, logs || []);

  const errBox = $('detail-error');
  if (job.error_message) {
    const canAutoFixError = Boolean(job.script_id && job.analysis_json);
    errBox.innerHTML = `
      <div class="error-box-header">
        <div class="error-box-msg">${escapeHtml(job.error_message)}</div>
        ${canAutoFixError ? '<button id="btn-fix-error" class="btn-quick-fix">⚡ 自動修正</button>' : ''}
      </div>`;
    errBox.classList.remove('hidden');
    const btnFixErr = $('btn-fix-error');
    if (btnFixErr) {
      btnFixErr.onclick = () => {
        const fixPrompt = `前回の生成・デプロイ時に以下のエラーが発生しました。このエラーが解消されるようにコードを修正してください。\n\n【エラー内容】\n${job.error_message}`;
        executePromptRevision(fixPrompt, btnFixErr);
      };
    }
  } else {
    errBox.innerHTML = '';
    errBox.classList.add('hidden');
  }

  // リビジョン選択プルダウン
  const revSelect = $('revision-select');
  if (activeRevisions.length) {
    revSelect.innerHTML = activeRevisions
      .map((r, idx) => `<option value="${idx}">Rev.${r.revision_no}${r.revision_no === 1 ? "（初回）" : idx === 0 ? "（最新）" : ""}</option>`)
      .join("");
    revSelect.disabled = false;
    renderRevision(activeRevisions[0]);
  } else {
    revSelect.innerHTML = '<option>生成ファイルなし</option>';
    revSelect.disabled = true;
    $('warning-list').innerHTML = '<p class="muted small">解析・変換完了後に表示されます。</p>';
    if ($('note-list')) $('note-list').innerHTML = '';
    $('file-tabs').innerHTML = '';
    $('code-preview').textContent = '';
  }

  // 再変換ボタンはscript_idがある場合のみ有効
  $('btn-revise').disabled = !job.script_id || job.status === 'CONVERTING' || job.status === 'DEPLOYING';
}

function renderProgress(job, logs) {
  const card = $('progress-card');
  const runningStates = ['PENDING', 'ANALYZING', 'CONVERTING', 'DEPLOYING'];
  const isRunning = runningStates.includes(job.status);

  if (!isRunning && (!logs || logs.length === 0)) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  $('progress-spinner').classList.toggle('hidden', !isRunning);

  const labelMap = {
    PENDING: 'キューで待機中...',
    ANALYZING: 'Gemini Pythonコード実行でxlsmを解析中...',
    CONVERTING: 'VBA・リボン・UserFormをGAS/HTMLへ変換中...',
    DEPLOYING: 'Googleスプレッドシート作成・Apps Scriptへデプロイ中...',
    SUCCESS: '移行処理が完了しました',
    FAILED: '処理中にエラーが発生しました'
  };
  $('progress-status-text').textContent = labelMap[job.status] || job.status;

  const order = ['ANALYZING', 'CONVERTING', 'DEPLOYING'];
  const currentIdx = order.indexOf(job.status);
  card.querySelectorAll('.step-pill').forEach((el) => {
    el.classList.remove('active', 'done');
    const idx = order.indexOf(el.dataset.step);
    if (job.status === 'SUCCESS') el.classList.add('done');
    else if (currentIdx >= 0 && idx < currentIdx) el.classList.add('done');
    else if (idx === currentIdx) el.classList.add('active');
  });

  const viewer = $('job-log-viewer');
  viewer.innerHTML = (logs && logs.length)
    ? logs.map((l) => `<div class="log-line"><span class="log-time">[${escapeHtml(l.time)}]</span>${escapeHtml(l.message)}</div>`).join('')
    : '<div class="log-line"><span class="log-time">--:--:--</span>処理ログを待機しています...</div>';
  viewer.scrollTop = viewer.scrollHeight;
}

function renderRevision(rev) {
  const warnData = JSON.parse(rev.warning_summary || '{}');
  const warnings = Array.isArray(warnData.warnings) ? warnData.warnings : [];
  const notes = Array.isArray(warnData.notes) ? warnData.notes : [];
  const summaryText = (warnData.summary || "").trim() || (rev.revision_no === 1 ? "初回変換" : "修正反映");
  const promptText = (rev.user_prompt || "").trim();

  const metaEl = $("revision-meta");
  if (metaEl) {
    metaEl.classList.remove("hidden");
    metaEl.innerHTML = `
      <div class="revision-meta-summary">Rev.${rev.revision_no} 変更内容: ${escapeHtml(summaryText)}</div>
      ${promptText ? `
        <details class="revision-prompt-details">
          <summary>送信したプロンプトを表示</summary>
          <div class="revision-prompt-box">${escapeHtml(promptText)}</div>
          <div class="revision-prompt-actions">
            <button type="button" class="btn-insert-prompt btn-copy-rev-prompt">プロンプトをコピー</button>
          </div>
        </details>` : ""}`;

    const copyBtn = metaEl.querySelector(".btn-copy-rev-prompt");
    if (copyBtn && navigator.clipboard) {
      copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(promptText);
        const prev = copyBtn.textContent;
        copyBtn.textContent = "コピー済み";
        setTimeout(() => { copyBtn.textContent = prev; }, 1200);
      });
    }
  }
  const currentJob = jobsCache.find((j) => j.id === activeJobId);
  const canQuickFix = Boolean(currentJob && currentJob.script_id && currentJob.status !== 'CONVERTING' && currentJob.status !== 'DEPLOYING');

  if (!warnings.length) {
    $('warning-list').innerHTML = '<div class="status-clean-box">✓ 要対処の未対応エラーはありません（すべてGAS互換コードへ変換済み）</div>';
  } else {
    $('warning-list').innerHTML = warnings
      .map((w) => {
        const autoPrompt = (w.suggested_prompt && w.suggested_prompt.trim())
          ? w.suggested_prompt.trim()
          : `「${w.location}」の未対応箇所（理由: ${w.reason}）について、次の対処案で動作するように実装を修正してください: ${w.suggestion || 'GASの標準機能で代替実装'}`;
        return `
        <div class="warning-item">
          <strong>${escapeHtml(w.location)}</strong>: ${escapeHtml(w.reason)}<br/>
          <span class="muted">対処案: ${escapeHtml(w.suggestion || '')}</span>
          <div class="prompt-chip-row">
            <button class="btn-insert-prompt" data-prompt="${escapeHtml(autoPrompt)}">追記</button>
            <button class="btn-quick-fix" data-prompt="${escapeHtml(autoPrompt)}" ${canQuickFix ? '' : 'disabled'}>⚡ 即修正</button>
          </div>
        </div>`;
      })
      .join('');
  }

  const noteEl = $('note-list');
  if (noteEl) {
    if (!notes.length) {
      noteEl.innerHTML = '';
    } else {
      noteEl.innerHTML = `
        <details class="notes-details">
          <summary>自動変換メモ・任意のUI改善提案（${notes.length}件・対処不要）</summary>
          <div class="notes-body">
            ${notes
              .map((n) => {
                const changeText = n.change || n.reason || '';
                const optPrompt = (n.suggested_prompt || '').trim();
                return `
              <div class="note-item">
                <strong>${escapeHtml(n.location)}</strong>: ${escapeHtml(changeText)}
                ${optPrompt ? `
                  <div class="prompt-chip-row">
                    <button class="btn-insert-prompt" data-prompt="${escapeHtml(optPrompt)}">追記</button>
                    <button class="btn-quick-fix" data-prompt="${escapeHtml(optPrompt)}" ${canQuickFix ? '' : 'disabled'}>⚡ 即適用</button>
                  </div>` : ''}
              </div>`;
              })
              .join('')}
          </div>
        </details>`;
    }
  }

  document.querySelectorAll('.btn-insert-prompt').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = $('revise-prompt');
      const text = btn.dataset.prompt || '';
      box.value = box.value.trim() ? `${box.value.trim()}\n${text}` : text;
      box.focus();
    });
  });

  document.querySelectorAll('.warning-item .btn-quick-fix, .note-item .btn-quick-fix').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.prompt || '';
      executePromptRevision(text, btn);
    });
  });

  activeFiles = JSON.parse(rev.generated_files_json || '[]');
  const tabsEl = $('file-tabs');
  tabsEl.innerHTML = activeFiles
    .map((f, idx) => `<button class="file-tab ${idx === 0 ? 'active' : ''}" data-idx="${idx}">${escapeHtml(f.name)} (${f.type})</button>`)
    .join('');

  tabsEl.querySelectorAll('.file-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      tabsEl.querySelectorAll('.file-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const file = activeFiles[Number(btn.dataset.idx)];
      $('code-preview').textContent = file ? file.source : '';
    });
  });

  $('code-preview').textContent = activeFiles[0] ? activeFiles[0].source : '';
}

// ==========================================
// イベントリスナー登録
// ==========================================
$('btn-settings').addEventListener('click', () => {
  window.api.openSettings();
});

$('btn-select-files').addEventListener('click', async () => {
  const files = await window.api.selectFiles();
  if (files.length) {
    selectedFilePaths = files;
    $('selected-info').textContent = `${files.length} 件の .xlsm を選択中`;
    $('btn-start-batch').disabled = false;
  }
});

$('btn-select-folder').addEventListener('click', async () => {
  const files = await window.api.selectFolder();
  if (files.length) {
    selectedFilePaths = files;
    $('selected-info').textContent = `フォルダから ${files.length} 件の .xlsm を検出`;
    $('btn-start-batch').disabled = false;
  } else {
    alert('指定されたフォルダ内に .xlsm ファイルが見つかりませんでした。');
  }
});

$('btn-start-batch').addEventListener('click', async () => {
  try {
    await window.api.startBatch(selectedFilePaths);
    selectedFilePaths = [];
    $('selected-info').textContent = 'バッチをキューに登録しました';
    $('btn-start-batch').disabled = true;
    await loadJobs();
  } catch (err) {
    alert(`バッチ開始エラー: ${err.message}`);
  }
});

$('revision-select').addEventListener('change', (e) => {
  const revNo = Number(e.target.value);
  const found = activeRevisions.find((r) => r.revision_no === revNo);
  if (found) renderRevision(found);
});

$('btn-revise').addEventListener('click', async () => {
  const prompt = $('revise-prompt').value.trim();
  if (!prompt || !activeJobId) return;
  await executePromptRevision(prompt, $('btn-revise'));
  $('revise-prompt').value = '';
});
// Mainプロセスからのリアルタイムイベント受信
window.api.onAuthStatusChanged((st) => {
  applyAuthBadge(st);
});

window.api.onDbReset(async () => {
  clearDetail();
  await loadJobs();
});

window.api.onJobUpdated(async (updatedJob) => {
  const idx = jobsCache.findIndex((j) => j.id === updatedJob.id);
  if (idx >= 0) jobsCache[idx] = updatedJob;
  else jobsCache.unshift(updatedJob);
  renderJobList();

  if (activeJobId === updatedJob.id) {
    await loadJobDetail(activeJobId);
  }
});

window.api.onJobLog(({ jobId, entry }) => {
  if (activeJobId !== jobId) return;
  const card = $('progress-card');
  card.classList.remove('hidden');
  const viewer = $('job-log-viewer');
  if (viewer.textContent.includes('処理ログを待機しています')) {
    viewer.innerHTML = '';
  }
  const line = document.createElement('div');
  line.className = 'log-line';
  line.innerHTML = `<span class="log-time">[${escapeHtml(entry.time)}]</span>${escapeHtml(entry.message)}`;
  viewer.appendChild(line);
  viewer.scrollTop = viewer.scrollHeight;
});

window.api.onBatchState(({ running }) => {
  $('batch-indicator').classList.toggle('hidden', !running);
});

$( 'btn-clear-failed' ).addEventListener('click', async () => {
  if (!confirm('失敗した変換履歴をすべて削除しますか？')) return;
  await window.api.deleteFailedJobs();
  await loadJobs();
});

$( 'btn-delete-job' ).addEventListener('click', async () => {
  if (!activeJobId) return;
  if (!confirm('この変換履歴を削除しますか？')) return;
  await window.api.deleteJob(activeJobId);
  clearDetail();
  await loadJobs();
});

// 初期化
window.api.getModel().then((m) => {
  const sel = $('model-select');
  if (sel && m) sel.value = m;
});

$('model-select').addEventListener('change', async (e) => {
  await window.api.setModel(e.target.value);
});

refreshAuthStatus();
loadJobs();