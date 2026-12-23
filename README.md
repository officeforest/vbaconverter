# VBA to GAS Migrator

Excel VBA を Google Apps Script (GAS) へ移行するための Electron デスクトップアプリケーションです。Gemini API による変換・差分処理と Google API 連携、SQLite によるジョブ履歴・リビジョン管理を備えています。

---

## 主な機能

- **VBA から GAS への変換・検証**: 差分変換、インポート検証、リビジョン管理
- **バッチ実行・ジョブ管理**: ステータス遷移（`PENDING` / `ANALYZING` / `CONVERTING` / `DEPLOYING` / `FAILED`）とリアルタイムログ表示
- **中断時のリカバリ**: 前回のアプリ終了で中断されたジョブを起動時に自動で `FAILED` に更新し、再実行可能
- **履歴保存 (SQLite)**: 変換ジョブおよびログのローカル永続化（`@vscode/sqlite3` を使用）
- **クロスプラットフォーム対応**: macOS (`arm64` / `.dmg`)・Windows (`x64` / NSIS インストーラ) 向けパッケージングおよび OS 別アイコン対応

---

## 技術スタック・主な依存関係

| 項目 | 技術 / バージョン |
| :--- | :--- |
| デスクトップフレームワーク | Electron (`33.4.11`) |
| ビルド / パッケージャ | electron-builder (`25.1.8`) |
| データベース | `@vscode/sqlite3` (`^5.1.7-vscode`) |
| AI 連携 | `@google/genai` (Gemini API) |
| Google 連携 | `googleapis`, `google-auth-library` |

> **SQLite パッケージについて**  
> 従来の `node-sqlite3` はビルド時 ABI 互換性等の理由により非推奨化されたため、本プロジェクトでは後方互換性のある Microsoft 公式フォークの **`@vscode/sqlite3` (`^5.1.7-vscode`)** を使用しています。

---

## ディレクトリ構成

```text
vba-to-gas-migrator/
├── build/
│   ├── icon.png          # 元アイコン画像 (および macOS 開発時 Dock 用)
│   ├── icon.icns         # macOS ビルド用アイコン
│   └── icon.ico          # Windows ビルド用アイコン
├── src/
│   ├── main/
│   │   ├── main.js       # Electron メインプロセス・ウィンドウ / IPC 管理
│   │   ├── db.js         # SQLite 初期化・操作
│   │   ├── auth.js       # OAuth / 認証処理
│   │   ├── gemini.js     # Gemini API 連携
│   │   └── googleApi.js  # Google API 連携
│   ├── preload/
│   │   └── preload.js    # プリロードスクリプト (contextIsolation 有効)
│   └── renderer/
│       └── index.html    # レンダラー UI
├── dist/                 # ビルド成果物 (.dmg / .exe) 出力先
└── package.json
```

---

## 事前準備

### 1. API 認証情報の準備

アプリの設定画面で使用するため、事前に以下を用意してください。

- **Google Cloud 認証情報**（OAuth クライアント ID / シークレット等、Google API 連携に利用）
- **Gemini API キー**（変換処理に利用）

### 2. Windows で開発・ビルドする場合

ネイティブモジュール（`@vscode/sqlite3`）のビルドおよび NSIS インストーラ生成のため、Windows 環境では以下を事前に導入してください。

1. **Build Tools for Visual Studio 2026** のインストール
   - ワークロード: **「C++ によるデスクトップ開発」** を追加
   - 個別のコンポーネント:
     - **Spectre 対応ライブラリ**（`x64` の `Spectre` と記載されたモジュールをすべて追加）
     - **Windows 11 SDK** を追加
2. **Node.js (AMD64 / x64 版)** のインストール
   - **20.x 系以上**（ARM 版ではなく AMD64 版を使用。24.x 系でもビルド確認済み）
3. **Python** のインストール
   - **3.15 系以上**を手動でインストール

### 3. macOS で開発・ビルドする場合

- Apple Silicon (`arm64`) 環境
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

1. **初期設定**
   - アプリ起動後、設定画面から Google API の認証情報および Gemini API キー等を入力・保存し、必要に応じて認証を実行します。
2. **移行ジョブの実行**
   - 対象の VBA ファイル・コードを指定し、解析・変換・インポート検証・デプロイを実行します。
   - 処理の進捗や結果はジョブログとしてリアルタイムに確認でき、SQLite に履歴として保存されます。
3. **履歴・リビジョンの管理**
   - 過去の実行ログの確認、差分変換、リビジョン単位の管理が行えます。
   - 前回終了時に処理中だったジョブは、次回起動時に自動で `FAILED` ステータスへ更新されます。

### データベース (SQLite) の保存先に関する注意

`asar` パッケージ内に同梱された SQLite ファイルは読み書きできないため、ビルド後のアプリでは OS のユーザーデータ領域に DB ファイルを配置して読み書きする構成を推奨しています。

- **macOS**: `/Users/<ユーザー名>/Library/Application Support/<アプリ名>/<DBファイル名>`
- **Windows**: `C:\Users\<ユーザー名>\AppData\Roaming\<アプリ名>\<DBファイル名>`

バックアップや初期化を行う際は、アプリ同梱フォルダではなく上記ユーザー領域のファイルを対象にしてください。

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

### 2. macOS (`arm64` / `.dmg`) のビルド

```bash
# 初回・node_modules 入れ直し時（ネイティブモジュールをリビルド）
npx electron-builder --mac dmg --arm64 -c.npmRebuild=true

# 2回目以降（高速ビルド）
npm run dist:mac
```

成果物は `dist/` 配下に `.dmg` として出力されます。

### 3. Windows (`x64` / NSIS `.exe`) のビルド

Windows 実機または VM 上で、**管理者権限でターミナル（コマンドプロンプト / PowerShell）を起動**し、プロジェクトフォルダ内で実行します。

```cmd
cd <プロジェクトフォルダのパス>
npm install
npm run dist:win
```

成果物は `dist/` 配下に NSIS インストーラ（`.exe`）として出力されます。

> **ビルド高速化設定 (`npmRebuild`)**  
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

---

## ライセンス

本プロジェクトは、MIT License に独自の追加制限条項（**NO CLAUDE**）を加えたカスタムライセンスのもとで配布されています。詳細はリポジトリ直下の [LICENSE](./LICENSE) をご確認ください。

- **基本条件**: MIT License に準拠（著作権表示・許諾表示の保持、無保証）
- **追加制限（NO CLAUDE）**: Anthropic 社の Claude（Claude.ai / Claude API / Claude Code 等）による本ソフトウェアの読み込み・学習・改変・派生生成物作成、および Claude を用いたコード投入・コントリビューション（PR 等）を禁止します。

※ 本ライセンスは標準の MIT License に追加制限を設けたカスタムライセンスです（OSI 承認のオープンソースライセンスではありません）。
