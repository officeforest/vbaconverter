const { app, BrowserWindow, ipcMain, dialog, shell , nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const auth = require('./auth');
const gemini = require('./gemini');
const googleApi = require('./googleApi');

let mainWindow = null;
let settingsWindow = null;
let isBatchRunning = false;
const jobLogs = new Map();

function appendJobLog(jobId, message) {
  const time = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  const entry = { time, message };
  if (!jobLogs.has(jobId)) jobLogs.set(jobId, []);
  jobLogs.get(jobId).push(entry);
  notifyRenderer('job:log', { jobId, entry });
}

function resolveAppIconPath() {
  const buildDir = path.join(__dirname, '../../build');
  const pngPath = path.join(buildDir, 'icon.png');
  const icoPath = path.join(buildDir, 'icon.ico');
  const icnsPath = path.join(buildDir, 'icon.icns');

  if (process.platform === 'win32') {
    if (fs.existsSync(icoPath)) return icoPath;
    if (fs.existsSync(pngPath)) return pngPath;
  } else if (process.platform === 'darwin') {
    if (fs.existsSync(pngPath)) return pngPath;
    if (fs.existsSync(icnsPath)) return icnsPath;
  } else {
    if (fs.existsSync(pngPath)) return pngPath;
  }
  return undefined;
}

async function createWindow() {
  await db.init();
  await db.run(
    "UPDATE migration_jobs SET status = 'FAILED', error_message = '前回のアプリ終了により処理が中断されました。再実行してください。', updated_at = CURRENT_TIMESTAMP WHERE status IN ('PENDING', 'ANALYZING', 'CONVERTING', 'DEPLOYING')"
  );

    if (process.platform === 'darwin' && app.dock) {
    const dockIconPath = path.join(__dirname, '../../build/icon.png');
    if (fs.existsSync(dockIconPath)) {
      app.dock.setIcon(nativeImage.createFromPath(dockIconPath));
    }
  }
  mainWindow = new BrowserWindow({
    icon: resolveAppIconPath(),
    width: 1280,
    height: 840,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function notifyRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function updateJobStatus(jobId, fields) {
  const keys = Object.keys(fields);
  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => fields[k]);
  await db.run(
    `UPDATE migration_jobs SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [...values, jobId]
  );
  const updated = await db.get('SELECT * FROM migration_jobs WHERE id = ?', [jobId]);
  notifyRenderer('job:updated', updated);
  return updated;
}

/**
 * 単一ジョブの初回移行パイプライン
 */
async function processSingleJob(job) {
  try {
    // 1. Gemini Pythonコード実行でxlsm解析
    appendJobLog(job.id, `処理開始: ${job.file_name}`);
    await updateJobStatus(job.id, { status: 'ANALYZING', error_message: null });
    appendJobLog(job.id, '[1/3] Gemini (oletools/openpyxl) へxlsmを送信し構造解析中...');
    const analysisJson = await gemini.analyzeXlsm(job.source_file_path);
    const modCount = Array.isArray(analysisJson?.vba_modules) ? analysisJson.vba_modules.length : 0;
    const sheetCount = Array.isArray(analysisJson?.sheets) ? analysisJson.sheets.length : 0;
    appendJobLog(job.id, `構造解析完了（シート: ${sheetCount}件 / VBAモジュール: ${modCount}件）`);

    await updateJobStatus(job.id, {
      status: 'CONVERTING',
      analysis_json: JSON.stringify(analysisJson)
    });

    // 2. GAS / HTMLコード生成
    appendJobLog(job.id, '[2/3] VBA・リボン・UserFormをGAS/HTMLへ変換中...');
    const converted = await gemini.convertToGas(analysisJson);
    const fileCount = Array.isArray(converted?.files) ? converted.files.length : 0;
    appendJobLog(job.id, `GASコード生成完了（${fileCount}ファイル生成）`);
    const warnings = Array.isArray(converted.warnings) ? converted.warnings : [];
    const notes = Array.isArray(converted.notes) ? converted.notes : [];

    // 3. Googleスプレッドシート変換 & Apps Scriptデプロイ
    await updateJobStatus(job.id, { status: 'DEPLOYING' });
    appendJobLog(job.id, '[3/3] Googleスプレッドシートへ変換アップロード中...');
    const baseName = path.basename(job.file_name, path.extname(job.file_name));
    const { spreadsheetId, spreadsheetUrl } = await googleApi.uploadAndConvertXlsm(
      job.source_file_path,
      baseName
    );
    appendJobLog(job.id, `スプレッドシート作成完了 (ID: ${spreadsheetId})`);
    appendJobLog(job.id, 'Apps Scriptプロジェクトを作成しコードをプッシュ中...');
    const { scriptId } = await googleApi.createBoundScript(spreadsheetId, baseName);
    await googleApi.pushScriptFiles(scriptId, converted.files);

    // 4. リビジョン1として保存
    await db.run(
      `INSERT INTO migration_revisions (job_id, revision_no, user_prompt, generated_files_json, warning_summary)
       VALUES (?, 1, ?, ?, ?)`,
      [
        job.id,
        '初回自動変換',
        JSON.stringify(converted.files),
        JSON.stringify({ summary: converted.summary || '', warnings, notes })
      ]
    );

    await updateJobStatus(job.id, {
      status: 'SUCCESS',
      spreadsheet_id: spreadsheetId,
      spreadsheet_url: spreadsheetUrl,
      script_id: scriptId,
      warning_count: warnings.length,
      error_message: null
    });
    appendJobLog(job.id, `すべての移行処理が完了しました（警告: ${warnings.length}件）`);
  } catch (err) {
    console.error(`Job #${job.id} failed:`, err);
    appendJobLog(job.id, `エラー発生: ${err.message || String(err)}`);
    await updateJobStatus(job.id, {
      status: 'FAILED',
      error_message: err.message || String(err)
    });
  }
}

/**
 * バッチキュー実行（最大2並列でレート制限を配慮）
 */
async function runPendingQueue() {
  if (isBatchRunning) return;
  isBatchRunning = true;
  notifyRenderer('batch:state', { running: true });

  try {
    const pendingJobs = await db.all(
      `SELECT * FROM migration_jobs WHERE status = 'PENDING' ORDER BY id ASC`
    );

    const concurrency = 2;
    let index = 0;

    async function worker() {
      while (index < pendingJobs.length) {
        const current = pendingJobs[index++];
        await processSingleJob(current);
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, pendingJobs.length) }, () => worker())
    );
  } finally {
    isBatchRunning = false;
    notifyRenderer('batch:state', { running: false });
  }
}

// ==========================================
// IPC ハンドラ定義
// ==========================================

// 設定ダイアログを開く
ipcMain.handle('window:openSettings', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 540,
    height: 430,
    parent: mainWindow,
    modal: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'API / OAuth 設定',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, '../renderer/settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
});

// 設定ダイアログを閉じる
ipcMain.handle('window:closeSettings', () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.close();
  }
});

// 設定・認証
ipcMain.handle('auth:getStatus', () => auth.getStatus());

ipcMain.handle('gemini:getModel', () => gemini.getModel());
ipcMain.handle('gemini:setModel', (_e, modelName) => gemini.setModel(modelName));

ipcMain.handle('auth:saveConfig', (_e, { googleClientId, googleClientSecret }) => {
  const partial = {};
  if (googleClientId) partial.googleClientId = googleClientId.trim();
  if (googleClientSecret) partial.googleClientSecret = googleClientSecret.trim();
  auth.saveSecrets(partial);
  const status = auth.getStatus();
  notifyRenderer('auth:statusChanged', status);
  return status;
});

ipcMain.handle('auth:loginGoogle', async () => {
  await auth.loginGoogle();
  const status = auth.getStatus();
  notifyRenderer('auth:statusChanged', status);
  return status;
});

ipcMain.handle('auth:logoutGoogle', () => {
  auth.logoutGoogle();
  const status = auth.getStatus();
  notifyRenderer('auth:statusChanged', status);
  return status;
});

// ファイル / フォルダ選択
ipcMain.handle('dialog:selectFiles', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '変換するExcelファイル（.xlsm）を選択',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Excel Macro-Enabled', extensions: ['xlsm'] }]
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('dialog:selectFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'xlsmファイルが入ったフォルダを選択',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths.length) return [];

  const dir = res.filePaths[0];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries
    .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.xlsm') && !ent.name.startsWith('~$'))
    .map((ent) => path.join(dir, ent.name));
});

// バッチ登録 & 実行
ipcMain.handle('batch:start', async (_e, filePaths) => {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new Error('対象ファイルが選択されていません。');
  }

  const batchName = `Batch ${new Date().toLocaleString('ja-JP')}`;
  const { lastID: batchId } = await db.run(
    'INSERT INTO migration_batches (name) VALUES (?)',
    [batchName]
  );

  for (const fp of filePaths) {
    await db.run(
      `INSERT INTO migration_jobs (batch_id, source_file_path, file_name, status)
       VALUES (?, ?, ?, 'PENDING')`,
      [batchId, fp, path.basename(fp)]
    );
  }

  // 非同期でキュー実行開始
  runPendingQueue();
  return { batchId, count: filePaths.length };
});

// 追加プロンプトによる再変換 & 上書きデプロイ
ipcMain.handle('job:revise', async (_e, { jobId, userPrompt }) => {
  if (!userPrompt || !userPrompt.trim()) {
    throw new Error('追加プロンプトを入力してください。');
  }

  const job = await db.get('SELECT * FROM migration_jobs WHERE id = ?', [jobId]);
  if (!job || !job.analysis_json || !job.script_id) {
    throw new Error('再変換に必要な解析データまたはスクリプトIDが見つかりません。');
  }

  const latestRev = await db.get(
    'SELECT * FROM migration_revisions WHERE job_id = ? ORDER BY revision_no DESC LIMIT 1',
    [jobId]
  );

  const analysisJson = JSON.parse(job.analysis_json);
  const previousFiles = latestRev ? JSON.parse(latestRev.generated_files_json) : null;
  const nextRevNo = latestRev ? latestRev.revision_no + 1 : 1;

  try {
    appendJobLog(jobId, `追加プロンプト再変換を開始: ${userPrompt.trim().slice(0, 60)}...`);
    await updateJobStatus(jobId, { status: 'CONVERTING', error_message: null });
    const converted = await gemini.convertToGas(analysisJson, {
      userPrompt: userPrompt.trim(),
      previousFiles
    });
    const warnings = Array.isArray(converted.warnings) ? converted.warnings : [];
    const notes = Array.isArray(converted.notes) ? converted.notes : [];

    appendJobLog(jobId, '修正版GASコード生成完了。Apps Scriptへ上書きデプロイ中...');
    await updateJobStatus(jobId, { status: 'DEPLOYING' });
    await googleApi.pushScriptFiles(job.script_id, converted.files);

    await db.run(
      `INSERT INTO migration_revisions (job_id, revision_no, user_prompt, generated_files_json, warning_summary)
       VALUES (?, ?, ?, ?, ?)`,
      [
        jobId,
        nextRevNo,
        userPrompt.trim(),
        JSON.stringify(converted.files),
        JSON.stringify({ summary: converted.summary || '', warnings, notes })
      ]
    );

    await updateJobStatus(jobId, {
      status: 'SUCCESS',
      warning_count: warnings.length,
      error_message: null
    });

    appendJobLog(jobId, `Rev.${nextRevNo} の上書きデプロイが完了しました（警告: ${warnings.length}件）`);
    return { ok: true, revisionNo: nextRevNo };
  } catch (err) {
    await updateJobStatus(jobId, {
      status: 'FAILED',
      error_message: err.message || String(err)
    });
    throw err;
  }
});

// 履歴取得 & DBリセット
ipcMain.handle('db:getJobs', async () => {
  return db.all('SELECT * FROM migration_jobs ORDER BY id DESC');
});

ipcMain.handle('db:getJobDetail', async (_e, jobId) => {
  const job = await db.get('SELECT * FROM migration_jobs WHERE id = ?', [jobId]);
  const revisions = await db.all(
    'SELECT * FROM migration_revisions WHERE job_id = ? ORDER BY revision_no DESC',
    [jobId]
  );
  return { job, revisions, logs: jobLogs.get(jobId) || [] };
});

ipcMain.handle('job:retry', async (_e, jobId) => {
  const job = await db.get('SELECT * FROM migration_jobs WHERE id = ?', [jobId]);
  if (!job) throw new Error('対象のジョブが見つかりません。');
  await updateJobStatus(jobId, { status: 'PENDING', error_message: null });
  runPendingQueue();
  return { ok: true };
});

ipcMain.handle('db:deleteJob', async (_e, jobId) => {
  await db.run('DELETE FROM migration_jobs WHERE id = ?', [jobId]);
  return { ok: true };
});

ipcMain.handle('db:deleteFailedJobs', async () => {
  await db.run("DELETE FROM migration_jobs WHERE status = 'FAILED'");
  return { ok: true };
});

ipcMain.handle('db:reset', async () => {
  if (isBatchRunning) {
    throw new Error('バッチ処理の実行中はDBをリセットできません。');
  }
  await db.reset();
  notifyRenderer('db:resetDone', { ok: true });
  return { ok: true };
});

// 外部ブラウザでURLを開く
ipcMain.handle('shell:openExternal', (_e, url) => {
  if (url && /^https?:\/\//i.test(url)) {
    return shell.openExternal(url);
  }
});

app.whenReady().then(createWindow);

// macOSを含め、ウィンドウを閉じたらDBを閉じてアプリごと終了
app.on('window-all-closed', async () => {
  await db.close();
  app.quit();
});