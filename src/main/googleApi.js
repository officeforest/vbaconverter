const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const auth = require('./auth');

class GoogleApiService {
  getClients() {
    const oauth2Client = auth.getOAuth2Client();
    return {
      drive: google.drive({ version: 'v3', auth: oauth2Client }),
      script: google.script({ version: 'v1', auth: oauth2Client })
    };
  }

  /**
   * 1. xlsmをGoogleスプレッドシート形式へネイティブ変換してアップロード
   */
  async uploadAndConvertXlsm(filePath, customTitle = '') {
    const { drive } = this.getClients();
    const baseName = customTitle || path.basename(filePath, path.extname(filePath));

    const res = await drive.files.create({
      requestBody: {
        name: `${baseName} (Migrated)`,
        mimeType: 'application/vnd.google-apps.spreadsheet'
      },
      media: {
        mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
        body: fs.createReadStream(filePath)
      },
      fields: 'id, name, webViewLink'
    });

    return {
      spreadsheetId: res.data.id,
      spreadsheetUrl: res.data.webViewLink || `https://docs.google.com/spreadsheets/d/${res.data.id}/edit`
    };
  }

  /**
   * 2. スプレッドシートにコンテナバインドされたApps Scriptプロジェクトを作成
   */
  async createBoundScript(spreadsheetId, title) {
    const { script } = this.getClients();

    try {
      const res = await script.projects.create({
        requestBody: {
          title: `${title} - GAS`,
          parentId: spreadsheetId
        }
      });

      return {
        scriptId: res.data.scriptId
      };
    } catch (err) {
      this.handleScriptApiError(err);
    }
  }

  /**
   * 3. GAS / HTML / appsscript.json を対象プロジェクトへ一括プッシュ（初回・上書き共通）
   */
  async pushScriptFiles(scriptId, files) {
    const { script } = this.getClients();

    // Apps Script API仕様に合わせて必須フィールドのみ整形
    const formattedFiles = files.map((f) => ({
      name: f.name,
      type: f.type, // 'SERVER_JS' | 'HTML' | 'JSON'
      source: f.source
    }));

    try {
      const res = await script.projects.updateContent({
        scriptId,
        requestBody: {
          files: formattedFiles
        }
      });

      return {
        scriptId: res.data.scriptId,
        fileCount: formattedFiles.length
      };
    } catch (err) {
      this.handleScriptApiError(err);
    }
  }

  /**
   * Apps Script API特有のエラーを分かりやすくラップする
   */
  handleScriptApiError(err) {
    const msg = err?.response?.data?.error?.message || err.message || '';
    if (msg.includes('User has not enabled the Apps Script API')) {
      throw new Error(
        'Googleアカウント側でApps Script APIが無効になっています。' +
        ' https://script.google.com/home/usersettings を開いて「Google Apps Script API」をオンにしてから再実行してください。'
      );
    }
    throw new Error(`Apps Script APIエラー: ${msg}`);
  }
}

module.exports = new GoogleApiService();