const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 設定ウィンドウ制御
  openSettings: () => ipcRenderer.invoke('window:openSettings'),
  closeSettings: () => ipcRenderer.invoke('window:closeSettings'),
  onAuthStatusChanged: (callback) => {
    const listener = (_e, status) => callback(status);
    ipcRenderer.on('auth:statusChanged', listener);
    return () => ipcRenderer.removeListener('auth:statusChanged', listener);
  },

  // 認証・設定
  getModel: () => ipcRenderer.invoke('gemini:getModel'),
  setModel: (modelName) => ipcRenderer.invoke('gemini:setModel', modelName),
  getAuthStatus: () => ipcRenderer.invoke('auth:getStatus'),
  saveConfig: (config) => ipcRenderer.invoke('auth:saveConfig', config),
  loginGoogle: () => ipcRenderer.invoke('auth:loginGoogle'),
  logoutGoogle: () => ipcRenderer.invoke('auth:logoutGoogle'),

  // ファイル選択・バッチ実行
  selectFiles: () => ipcRenderer.invoke('dialog:selectFiles'),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  startBatch: (filePaths) => ipcRenderer.invoke('batch:start', filePaths),

  // 履歴・詳細・追加プロンプト再変換
  getJobs: () => ipcRenderer.invoke('db:getJobs'),
  getJobDetail: (jobId) => ipcRenderer.invoke('db:getJobDetail', jobId),
  reviseJob: (payload) => ipcRenderer.invoke('job:revise', payload),
  retryJob: (jobId) => ipcRenderer.invoke('job:retry', jobId),
  deleteJob: (jobId) => ipcRenderer.invoke('db:deleteJob', jobId),
  deleteFailedJobs: () => ipcRenderer.invoke('db:deleteFailedJobs'),
  resetDb: () => ipcRenderer.invoke('db:reset'),
  onDbReset: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on('db:resetDone', listener);
    return () => ipcRenderer.removeListener('db:resetDone', listener);
  },

  // 外部URL起動
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  // リアルタイム進捗イベント購読
  onJobUpdated: (callback) => {
    const listener = (_e, job) => callback(job);
    ipcRenderer.on('job:updated', listener);
    return () => ipcRenderer.removeListener('job:updated', listener);
  },
  onJobLog: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on('job:log', listener);
    return () => ipcRenderer.removeListener('job:log', listener);
  },
  onBatchState: (callback) => {
    const listener = (_e, state) => callback(state);
    ipcRenderer.on('batch:state', listener);
    return () => ipcRenderer.removeListener('batch:state', listener);
  }
});