const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { app, shell, safeStorage } = require('electron');
const { google } = require('googleapis');

const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/generative-language.retriever',
  'https://www.googleapis.com/auth/generative-language.tuning',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/script.projects'
];

class AuthManager {
  constructor() {
    this.secretsPath = path.join(app.getPath('userData'), 'secrets.enc');
    this.secrets = null;
  }

  emptySecrets() {
    return {
      googleClientId: '',
      googleClientSecret: '',
      tokens: null
    };
  }

  loadSecrets() {
    if (this.secrets) return this.secrets;
    if (!fs.existsSync(this.secretsPath)) {
      this.secrets = this.emptySecrets();
      return this.secrets;
    }

    try {
      const encrypted = fs.readFileSync(this.secretsPath);
      const jsonStr = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(encrypted)
        : encrypted.toString('utf8');
      this.secrets = JSON.parse(jsonStr);
    } catch (err) {
      console.error('Failed to load secrets:', err);
      this.secrets = this.emptySecrets();
    }
    return this.secrets;
  }

  saveSecrets(partial) {
    const current = this.loadSecrets();
    this.secrets = { ...current, ...partial };
    const jsonStr = JSON.stringify(this.secrets);

    const dir = path.dirname(this.secretsPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const data = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(jsonStr)
      : Buffer.from(jsonStr, 'utf8');
    fs.writeFileSync(this.secretsPath, data);
  }

  getStatus() {
    const s = this.loadSecrets();
    return {
      hasGoogleClient: Boolean(s.googleClientId && s.googleClientSecret),
      isGoogleAuthenticated: Boolean(s.tokens && (s.tokens.refresh_token || s.tokens.access_token)),
      googleClientId: s.googleClientId || ''
    };
  }

  getOAuth2Client(redirectUri = 'http://127.0.0.1') {
    const s = this.loadSecrets();
    if (!s.googleClientId || !s.googleClientSecret) {
      throw new Error('Google OAuth Client ID / Client Secret が設定されていません。');
    }

    const oauth2Client = new google.auth.OAuth2(
      s.googleClientId,
      s.googleClientSecret,
      redirectUri
    );

    if (s.tokens) {
      oauth2Client.setCredentials(s.tokens);
    }

    oauth2Client.on('tokens', (newTokens) => {
      const latest = this.loadSecrets();
      this.saveSecrets({
        tokens: { ...latest.tokens, ...newTokens }
      });
    });

    return oauth2Client;
  }

  async getAccessToken() {
    const oauth2Client = this.getOAuth2Client();
    const res = await oauth2Client.getAccessToken();
    const token = typeof res === 'string' ? res : res?.token;
    if (!token) {
      throw new Error('Google OAuth2のアクセストークンを取得できません。再ログインしてください。');
    }
    return token;
  }

  loginGoogle() {
    return new Promise((resolve, reject) => {
      const server = http.createServer();

      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;

        let oauth2Client;
        try {
          oauth2Client = this.getOAuth2Client(redirectUri);
        } catch (err) {
          server.close();
          return reject(err);
        }

        const authUrl = oauth2Client.generateAuthUrl({
          access_type: 'offline',
          prompt: 'consent',
          scope: SCOPES
        });

        server.on('request', async (req, res) => {
          try {
            const reqUrl = new URL(req.url, redirectUri);
            if (reqUrl.pathname !== '/oauth2callback') {
              res.writeHead(404);
              res.end('Not Found');
              return;
            }

            const error = reqUrl.searchParams.get('error');
            const code = reqUrl.searchParams.get('code');

            if (error || !code) {
              res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
              res.end('<h2>認証がキャンセルされました。このタブを閉じてアプリに戻ってください。</h2>');
              server.close();
              return reject(new Error(error || '認証コードを取得できませんでした。'));
            }

            const { tokens } = await oauth2Client.getToken(code);
            this.saveSecrets({ tokens });

            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>Google認証が完了しました！このタブを閉じてアプリに戻ってください。</h2>');
            server.close();
            resolve({ ok: true });
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>認証処理中にエラーが発生しました。</h2>');
            server.close();
            reject(err);
          }
        });

        shell.openExternal(authUrl);
      });

      server.on('error', (err) => {
        reject(err);
      });
    });
  }

  logoutGoogle() {
    this.saveSecrets({ tokens: null });
    return { ok: true };
  }

  resetAll() {
    if (fs.existsSync(this.secretsPath)) {
      fs.unlinkSync(this.secretsPath);
    }
    this.secrets = this.emptySecrets();
    return { ok: true };
  }
}

module.exports = new AuthManager();
