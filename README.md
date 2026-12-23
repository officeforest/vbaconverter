# VBA to GAS Migrator

Excel ファイル（`.xlsm`）の VBA・リボン（CustomUI）・UserForm を Google Apps Script（GAS）へ移行するための Electron デスクトップアプリケーションです。Google OAuth2 認証を使って Gemini API・Google Drive API・Apps Script API と連携し、SQLite で変換履歴とリビジョンを管理します。

---

## 主な機能

- **`.xlsm` の自動解析と GAS 変換**: ローカルでシート一覧・CustomUI XML・`xl/vbaProject.bin` を抽出し、Gemini の Python コード実行ツール（`code_execution`）経由で構造解析したうえで、GAS / HTML / `appsscript.json` 一式を生成
- **Google スプレッドシートへの自動アップロード＆デプロイ**: `.xlsm` を Google スプレッドシート形式へ変換アップロードし、コンテナバインドされた Apps Script プロジェクトを作成してコードをプッシュ
- **バッチ変換＆進捗ログ表示**: ファイル複数選択・フォルダ一括選択に対応（最大 2 並列）。`PENDING` / `ANALYZING` / `CONVERTING` / `DEPLOYING` / `SUCCESS` / `FAILED` のステータス遷移とリアルタイムログを表示
- **警告（`warnings`）と変換メモ（`notes`）の分離表示**: 対処必須の未対応箇所と、代替実装済みの仕様変更・任意の改善提案を分けて表示し、ワンクリックでプロンプト欄へ追記・即時再変換可能
- **追加プロンプト再変換＆リビジョン管理**: 追加指示をもとに GAS コードを再生成して既存スクリプトへ上書きデプロイし、リビジョン単位（`Rev.1`, `Rev.2` ...）で履歴とコードを保持
- **中断ジョブのリカバリ**: 前回のアプリ終了で処理中だったジョブを次回起動時に自動で `FAILED` に更新し、再実行可能
- **クロスプラットフォーム対応**: macOS（`arm64` / `.dmg`）・Windows（`x64` / NSIS インストーラ）向けパッケージングおよび OS 別アイコン対応

---

## 技術スタック・主な依存関係

| 項目 | 技術 / バージョン |
| :--- | :--- |
| デスクトップフレームワーク | Electron（`^33.0.0`） |
| ビルド / パッケージャ | electron-builder（`^25.1.8`） |
| データベース | `@vscode/sqlite3`（`^5.1.7-vscode`） |
| Google API 連携 | `googleapis`（`^144.0.0`） |
| Gemini API 連携 | REST API（OAuth2 Bearer トークン経由、`generativelanguage.googleapis.com`）※ `package.json` には `@google/genai`（`^3.12.0`）も記載 |

> **SQLite パッケージについて**  
> 従来の `node-sqlite3` はビルド時 ABI 互換性等の理由により非推奨化されたため、本プロジェクトでは後方互換性のある Microsoft 公式フォークの **`@vscode/sqlite3`（`^5.1.7-vscode`）** を使用しています。

---

## ディレクトリ構成

```text
vba-to-gas-migrator/
├── build/
│   ├── icon.png              # 元アイコン画像（および macOS 開発時 Dock 用）
│   ├── icon.icns             # macOS ビルド用アイコン
│   └── icon.ico              # Windows ビルド用アイコン
├── resources/
│   └── template.db           # 初回起動時にユーザー領域へコピーされる空の SQLite テンプレート
├── src/
│   ├── main/
│   │   ├── main.js           # メインプロセス・ウィンドウ・バッチキュー・IPC 管理
│   │   ├── db.js             # SQLite 初期化・CRUD（migration.db）
│   │   ├── auth.js           # Google OAuth2 認証・safeStorage 暗号化保存（secrets.enc）
│   │   ├── gemini.js         # xlsm 抽出・Gemini API 呼び出し（解析 / GAS 変換）
│   │   └── googleApi.js      # Google Drive / Apps Script API 連携
│   ├── preload/
│   │   └── preload.js        # プリロードスクリプト（contextIsolation 有効）
│   └── renderer/
│       ├── index.html        # メイン画面 UI
│       ├── app.js            # メイン画面ロジック
│       ├── settings.html     # 設定ダイアログ UI（Google OAuth2 / データ管理）
│       ├── settings.js       # 設定ダイアログロジック
│       └── styles.css        # スタイルシート
├── dist/                     # ビルド成果物（.dmg / .exe）出力先
├── LICENSE
├── README.md
└── package.json
```

---

## 事前準備

### 1. Google Cloud / Google アカウント側の準備

本アプリは Gemini API キーではなく、**Google OAuth2（デスクトップアプリ）** のアクセストークンで Gemini API・Google Drive API・Apps Script API を呼び出します。

1. Google Cloud プロジェクトで OAuth 2.0 クライアント ID（種類: **デスクトップアプリ**）を作成し、**Client ID** と **Client Secret** を控える
2. 利用する API を有効化し、必要に応じて以下の OAuth スコープを許可する
   - `https://www.googleapis.com/auth/cloud-platform`
   - `https://www.googleapis.com/auth/generative-language.retriever`
   - `https://www.googleapis.com/auth/generative-language.tuning`
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/spreadsheets`
   - `https://www.googleapis.com/auth/script.projects`
3. 認証に使う Google アカウントで [Google Apps Script API 設定](https://script.google.com/home/usersettings) を開き、**「Google Apps Script API」をオン**にする

### 2. Windows で開発・ビルドする場合

ネイティブモジュール（`@vscode/sqlite3`）のビルドおよび NSIS インストーラ生成のため、Windows 環境では以下を事前に導入してください。

1. **Build Tools for Visual Studio 2026** のインストール
   - ワークロード: **「C++ によるデスクトップ開発」** を追加
   - 個別のコンポーネント:
     - **Spectre 対応ライブラリ**（`x64` の `Spectre` と記載されたモジュールをすべて追加）
     - **Windows 11 SDK** を追加
2. **Node.js（AMD64 / x64 版）** のインストール
   - **20.x 系以上**（ARM 版ではなく AMD64 版を使用。24.x 系でもビルド確認済み）
3. **Python** のインストール
   - **3.15 系以上**を手動でインストール
4. **`unzip` コマンド**: `.xlsm` のローカル展開で `unzip` コマンドを呼び出すため、実行環境の `PATH` に `unzip` が通っている必要があります（macOS は標準搭載）

### 3. macOS で開発・ビルドする場合

- Apple Silicon（`arm64`）環境
- Node.js（20.x / 22.x 系など）
- 必要に応じて Xcode Command Line Tools（`xcode-select --install`）

---

## セットアップ & 開発モードでの起動

```bash
git clone <リポジトリURL>
cd vba-to-gas-migrator
npm install
npm start
```

### Windows で `npm` スクリプトがブロックされる場合

環境によっては依存パッケージのインストールスクリプトがブロックされるため、`node_modules` をフォルダごと削除してから承認コマンドを実行し、再インストールしてください。

```cmd
rmdir /s /q node_modules
npm install-scripts approve @vscode/sqlite3
npm install-scripts approve electron
npm install
```

> **補足（macOS の `npm start` 時のアイコン）**  
> パッケージ化前の開発起動では、macOS の仕様上 `BrowserWindow` の `icon` 指定だけでは Dock アイコンは切り替わりません。本アプリでは `app.dock.setIcon(...)` で `build/icon.png` を適用しています。

---

## アプリの使い方

1. **Google OAuth2 の設定とログイン**
   - 右上の **「API / OAuth設定」** ボタンをクリックします。
   - **「Google OAuth2」** タブでデスクトップアプリの **Client ID** と **Client Secret** を入力し、**「設定を保存」** をクリックします（OS のセキュアストレージ `safeStorage` で暗号化保存されます）。
   - **「Googleでログイン」** をクリックし、ブラウザで認証を完了します（ローカルの一時コールバック `http://127.0.0.1:<port>/oauth2callback` で受け取ります）。
   - 初回のみ、画面下の **「API設定を開く ↗」** から Google Apps Script API を有効化してください。
2. **Gemini モデルの選択**
   - 右上のプルダウンから使用するモデル（`Gemini 4 Neon（標準）` / `Gemini 4 Carbon（最上位）` / `Gemini 4 Helium（高速）` / `Gemini 4 Hydrogen`）を選べます。
3. **バッチ変換の実行**
   - **「xlsmファイルを選択」** または **「フォルダから一括選択」** で対象ファイルを選び（一時ファイル `~$...` は自動除外）、**「バッチ変換を開始」** をクリックします。
   - 最大 2 並列で `1. 解析` → `2. GAS変換` → `3. デプロイ` が順次実行され、左ペインの **「変換履歴」** と右ペインの進捗ログで状況を確認できます。
4. **結果確認・追加プロンプトによる再変換**
   - 完了したジョブを選択すると、**「スプレッドシートを開く ↗」** から変換先スプレッドシートを開けます。
   - **「移行チェック結果・追加プロンプト調整」** では、警告・メモの **「追記」** / **「⚡ 即修正」** / **「⚡ 即適用」** ボタンや、自由入力欄＋ **「追加プロンプトで再変換＆上書き」** で GAS コードを再生成・上書きデプロイできます。
   - **「生成ファイル」** エリアでリビジョンや各ファイル（`appsscript` / `.gs` / `.html`）の中身をプレビューできます。
5. **履歴・認証データの管理**
   - 履歴ごとの削除・再実行、左ペインの **「失敗を削除」** での一括削除が可能です。
   - 設定ダイアログの **「データ管理」** タブから DB リセット・認証リセットが行えます。

### ローカルデータの保存先

`asar` パッケージ内は読み書きできないため、アプリは Electron の `app.getPath('userData')` 配下に以下のファイルを保存します。

- `migration.db`: 変換ジョブ・バッチ・リビジョン履歴（初回起動時に `resources/template.db` から自動コピー）
- `secrets.enc`: Google OAuth2 の Client ID / Client Secret / トークン（`safeStorage` 利用可能時は暗号化保存）

---

## ビルド方法（配布パッケージの作成）

> **重要: クロスビルド非対応について**  
> 本アプリはネイティブモジュール `@vscode/sqlite3` を含んでいます。`node-gyp` はソースからのクロスコンパイルに非対応であり、macOS 上の Wine 経由での NSIS ビルドも失敗しやすいため、**それぞれの OS 上で直接ビルドしてください**（macOS では `dist:mac` のみ、Windows 実機または VM 上では `dist:win` のみ）。

### 1. アイコンの準備（変更時のみ）

`build/icon.png` を更新した場合、プラットフォーム別のアイコンを再生成します。

- **Windows 用 `build/icon.ico`（macOS 上で作成する例）**
  ```bash
  sips -z 256 256 build/icon.png --out /tmp/icon-256.png
  node -e "
  const fs = require('fs');
  const { execSync } = require('child_process');
  const buf = execSync('npx --yes png-to-ico /tmp/icon-256.png');
  fs.writeFileSync('build/icon.ico', buf);
  "
  rm -f /tmp/icon-256.png
  file build/icon.ico
  ```
  `MS Windows icon resource` と表示されれば正常です（`npx png-to-ico ... > build/icon.ico` の直接リダイレクトは初回メッセージ混入でファイルが壊れることがあります）。

### 2. macOS（`arm64` / `.dmg`）のビルド

```bash
# 初回・node_modules 入れ直し時（ネイティブモジュールをリビルド）
npx electron-builder --mac dmg --arm64 -c.npmRebuild=true

# 2回目以降（高速ビルド）
npm run dist:mac
```

成果物は `dist/` 配下に `.dmg` として出力されます。

### 3. Windows（`x64` / NSIS `.exe`）のビルド

Windows 実機または VM 上で、**管理者権限でターミナル（コマンドプロンプト / PowerShell）を起動**し、プロジェクトフォルダ内で実行します。

```cmd
cd <プロジェクトフォルダのパス>
npm install
npm run dist:win
```

成果物は `dist/` 配下に NSIS インストーラ（`.exe`）として出力されます。

> **ビルド高速化設定（`npmRebuild`）**  
> `package.json` の `build.npmRebuild` を `false` に設定しているため、一度その OS 向けに `@vscode/sqlite3` がビルドされれば、2回目以降の `npm run dist:mac` / `npm run dist:win` は数十秒〜1分程度で完了します。`node_modules` を削除した場合や Electron / `@vscode/sqlite3` のバージョンを更新した場合のみ、`-c.npmRebuild=true` を付けて実行してください。

---

## トラブルシューティング

### `npm install` で `node-gyp` の Visual Studio 検出エラー（`unknown version "undefined"`）が出る

`package.json` で依存関係が古い `node-gyp` に固定されていると、新しい Visual Studio Build Tools を認識できずエラーになります。

- `package.json` に **`"overrides": { "node-gyp": "^10.2.0" }` のような不要な固定が入っていないか** 確認し、あれば削除してください。
- `@vscode/sqlite3` のバージョンは **`"^5.1.7-vscode"`** を指定してください。
- 修正後、`package-lock.json` と `node_modules` を削除してから `npm install` を再実行します。

### `preparing moduleName=@vscode/sqlite3` のままビルドが進まない・遅い

初回ビルド時は裏で C++ のソースコンパイルやダウンロードが走っているため、数分〜十数分無出力になることがあります（Windows では Defender のスキャンも重なります）。

- **Windows の確認方法**: タスクマネージャーで `cl.exe` / `node.exe` / `python.exe` が動いていれば正常に処理中です。
- **ログの見える化**: 進捗を確認したい場合はデバッグログ付きで実行します。
  ```cmd
  set DEBUG=electron-rebuild
  npx electron-builder --win nsis --x64 -c.npmRebuild=true
  ```
  ※ ログ先頭に `⨯` マークが大量に出ても、stderr に出力されたデバッグログに一律で付いているだけであり、エラーではありません。

### IPv6 が原因でタイムアウトしてビルドに失敗する（Windows）

ネットワーク環境によって IPv6 経由の取得がタイムアウトする場合は、IPv4 優先に切り替えて実行してください。

```powershell
# IPv6 バインディングを無効化（必要に応じて対象のアダプター名を指定）
Disable-NetAdapterBinding -Name "*" -ComponentID ms_tcpip6
```

```cmd
:: Node.js の名前解決を IPv4 優先に設定（コマンドプロンプト）
set NODE_OPTIONS=--dns-result-order=ipv4first --no-network-family-autoselection
```

```powershell
# PowerShell の場合
$env:NODE_OPTIONS="--dns-result-order=ipv4first --no-network-family-autoselection"
```

### `ENOTFOUND registry.npmjs.org` が出る

DNS の名前解決失敗またはプロキシ設定の不一致です。以下を確認してください。

```cmd
nslookup registry.npmjs.org
npm config get proxy
npm config get https-proxy
```

不要なプロキシが残っている場合は `npm config delete proxy` / `npm config delete https-proxy` で解除し、社内プロキシ必須環境では正しい URL を設定してから `npm install` を再実行します。

### `User has not enabled the Apps Script API` エラーが出る

Google アカウント側で Apps Script API が無効になっています。[https://script.google.com/home/usersettings](https://script.google.com/home/usersettings) を開いて「Google Apps Script API」をオンにしてから再実行してください。

---

## ライセンス

本プロジェクトは、MIT License に独自の追加制限条項（**NO CLAUDE**）を加えたカスタムライセンスのもとで配布されています。詳細はリポジトリ直下の [LICENSE](./LICENSE) をご確認ください。

- **基本条件**: MIT License に準拠（著作権表示・許諾表示の保持、無保証）
- **追加制限（NO CLAUDE）**: Anthropic 社の Claude（Claude.ai / Claude API / Claude Code 等）による本ソフトウェアの読み込み・学習・改変・派生生成物作成、および Claude を用いたコード投入・コントリビューション（PR 等）を禁止します。

※ 本ライセンスは標準の MIT License に追加制限を設けたカスタムライセンスです（OSI 承認のオープンソースライセンスではありません）。
