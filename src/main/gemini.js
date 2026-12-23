const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const auth = require('./auth');

const DEFAULT_MODEL = 'gemini-4-neon';
const API_BASE = 'https://generativelanguage.googleapis.com';

class GeminiService {
  constructor() {
    this.model = DEFAULT_MODEL;
  }

  getModel() {
    return this.model;
  }

  setModel(modelName) {
    if (modelName) this.model = modelName;
    return this.model;
  }
  extractJson(text) {
    if (!text) throw new Error('Geminiからの応答が空でした。');
    const fenced = text.match(/```json\s*([\s\S]*?)```/i);
    const raw = fenced ? fenced[1].trim() : text.trim();
    try {
      return JSON.parse(raw);
    } catch (err) {
      const start = raw.indexOf('{');
      const end = raw.lastIndexOf('}');
      if (start !== -1 && end !== -1 && end > start) {
        return JSON.parse(raw.slice(start, end + 1));
      }
      throw new Error(`JSONのパースに失敗しました: ${err.message}`);
    }
  }

  extractResponseText(data) {
    const parts = data?.candidates?.[0]?.content?.parts || [];
    return parts.filter((p) => typeof p.text === 'string').map((p) => p.text).join('\n');
  }

  async generateContent(body, accessToken) {
    const res = await fetch(`${API_BASE}/v1beta/models/${this.model}:generateContent`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini APIエラー (${res.status}): ${errText}`);
    }

    return res.json();
  }

  extractXlsmLocally(filePath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsm-'));
    try {
      execFileSync('unzip', ['-qq', '-o', filePath, '-d', tmpDir]);

      const readIfExists = (rel) => {
        const full = path.join(tmpDir, rel);
        return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
      };

      const workbookXml = readIfExists('xl/workbook.xml') || '';
      const sheetNames = [...workbookXml.matchAll(/<sheet[^>]*name="([^"]+)"/g)].map((m) => m[1]);
      const ribbonXml = readIfExists('customUI/customUI14.xml') || readIfExists('customUI/customUI.xml') || null;

      const vbaPath = path.join(tmpDir, 'xl/vbaProject.bin');
      const vbaBase64 = fs.existsSync(vbaPath) ? fs.readFileSync(vbaPath).toString('base64') : null;

      return { sheetNames, ribbonXml, vbaBase64 };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async analyzeXlsm(filePath) {
    const accessToken = await auth.getAccessToken();
    const { sheetNames, ribbonXml, vbaBase64 } = this.extractXlsmLocally(filePath);

    if (!vbaBase64) {
      return {
        file_summary: `${path.basename(filePath)}（VBAマクロなし）`,
        sheets: sheetNames.map((name) => ({ name, max_row: 0, max_column: 0, named_ranges: [], notable_formulas: [] })),
        ribbon_xml: ribbonXml,
        vba_modules: [],
        user_forms: [],
        external_dependencies: []
      };
    }

    const wrappedVbaBase64 = Buffer.from(vbaBase64, 'utf8').toString('base64');

    const prompt = `
添付のテキストファイルには、Excelの \`xl/vbaProject.bin\` をBase64エンコードした文字列が入っています。
Pythonコード実行ツールで添付ファイルを読み込み、base64.b64decode() で \`vbaProject.bin\` として保存したうえで、すべてのVBAモジュールのソースコードを抽出してください。

【抽出のヒント（高速化のため）】
- \`oletools.olevba.VBA_Parser\` が使える場合はそれを使用してください。
- もし \`oletools\` が未インストールの場合は、インストールを試みず、Python標準ライブラリ（\`struct\` / \`re\`）で MS-OVBA の圧縮コンテナ（0x01シグネチャ）を解凍してVBAソースコードを直接抽出してください（1〜2回の実行で完結させてください）。

【ローカルで既に抽出済みのブック情報】
- シート一覧: ${JSON.stringify(sheetNames)}
- リボン定義XML (customUI): ${ribbonXml ? ribbonXml : 'なし'}

抽出が完了したら、最終回答として以下のJSON構造**のみ**を \`\`\`json ... \`\`\` ブロックで出力してください（解説文は不要です）：

\`\`\`json
{
  "file_summary": "ブック全体の用途や機能の概要",
  "sheets": [
    {
      "name": "シート名",
      "max_row": 0,
      "max_column": 0,
      "named_ranges": [],
      "notable_formulas": []
    }
  ],
  "ribbon_xml": "CustomUI XML文字列（なければnull）",
  "vba_modules": [
    {
      "name": "Module1",
      "type": "Standard | Class | Sheet | ThisWorkbook | UserForm",
      "code": "VBAソースコード全文"
    }
  ],
  "user_forms": [
    {
      "name": "UserForm1",
      "controls_summary": "推測または抽出したコントロール構成",
      "code": "フォームに紐づくVBAコード"
    }
  ],
  "external_dependencies": [
    "FileSystemObject, Windows API, Outlook.Application, ActiveX などのGAS非互換要素"
  ]
}
\`\`\`
`;

    const data = await this.generateContent(
      {
        contents: [
          {
            role: 'user',
            parts: [
              { inline_data: { mime_type: 'text/plain', data: wrappedVbaBase64 } },
              { text: prompt }
            ]
          }
        ],
        tools: [{ code_execution: {} }],
        generationConfig: { temperature: 0.1 }
      },
      accessToken
    );

    const parsed = this.extractJson(this.extractResponseText(data));
    if (!parsed.ribbon_xml && ribbonXml) parsed.ribbon_xml = ribbonXml;
    return parsed;
  }

  async convertToGas(analysisJson, { userPrompt = '', previousFiles = null } = {}) {
    const accessToken = await auth.getAccessToken();
    const isRevision = Boolean(userPrompt && previousFiles);

    const systemInstructionText = `
あなたはMicrosoft Excel VBAからGoogle Apps Script（GAS）への移行を専門とするシニアエンジニアです。
Apps Script APIの projects.updateContent にそのまま送信できる完全なファイル構成をJSONで出力してください。

【移植ルール】
1. すべてのVBAロジックをモダンなGAS（V8ランタイム、ES6+）に変換する。
2. リボン（CustomUI）やボタン実行マクロは、\`Menu.gs\` 内の \`onOpen()\` で \`SpreadsheetApp.getUi().createMenu(...)\` として再現する。
3. UserFormやファイル選択処理は \`HtmlService\` 用のHTMLファイルとして再現し、モダンで見やすいCSSと \`google.script.run\` によるGAS連携を実装する。
4. 必ず \`appsscript\`（type: "JSON"）マニフェストファイルを含め、\`timeZone: "Asia/Tokyo"\`, \`runtimeVersion: "V8"\`, およびコード内で使用する適切な \`oauthScopes\` を定義する。
5. ファイルの \`name\` には拡張子（.gs / .html / .json）を**含めない**こと（Apps Script APIの仕様）。

【warnings（未対応の警告）と notes（自動変換メモ）の厳格な使い分け】
- "warnings" には、**GASで代替実装できずそのままでは動作しない処理、またはユーザーによる設定・仕様判断が必須な致命的項目のみ**を入れること（例：代替不能なWindows API、保存先GoogleドライブのフォルダID未定、外部DB/Outlook等の未接続連携など）。該当がなければ必ず空配列 [] にすること。
- **以下の項目を "warnings" に入れることは固く禁止する**：
  1) Application.ScreenUpdating / Calculation / EnableEvents / DoEvents など、GASで不要または配列一括処理で解決済みのExcel固有制御
  2) Font.Color のBGR→RGB変換など、すでに正しく変換・再現できている処理
  3) CustomUIリボンのカスタムメニュー化や、FileDialogのHtmlServiceダイアログ化など、**すでにGAS上で動作する代替実装が完了している機能**
- 上記 3) のように「動作する代替実装は完了しているが、ExcelとUI/操作手順が変わった点」や「さらにリッチにするための任意の改善提案（サイドバー化やDrive API追加など）」は、すべて "notes" 配列に記載すること。
`;

    let userContent = `以下のExcel（.xlsm）解析データをもとに、GASプロジェクト一式を生成してください。\n\n【解析データ】\n${JSON.stringify(analysisJson, null, 2)}`;

    if (isRevision) {
      userContent += `\n\n【前回の生成ファイル】\n${JSON.stringify(previousFiles, null, 2)}`;
      userContent += `\n\n【ユーザーからの追加修正指示（最優先で反映してください）】\n${userPrompt}`;
    }

    userContent += `
\n以下のJSONスキーマで厳密に出力してください：
{
  "summary": "今回の変換内容・修正内容の要約",
  "warnings": [
    {
      "location": "該当モジュールや関数名",
      "reason": "そのままでは動作せずユーザーの対処が必須な理由",
      "suggestion": "解決するための対処法",
      "suggested_prompt": "追加指示欄にそのまま使える修正プロンプト（なければ空文字）"
    }
  ],
  "notes": [
    {
      "location": "該当機能やモジュール名",
      "change": "GAS向けに自動代替・最適化した仕様の説明（すでに動作するもの）",
      "suggested_prompt": "さらにUIや機能を拡張したい場合の任意プロンプト例（不要なら空文字）"
    }
  ],
  "files": [
    {
      "name": "appsscript",
      "type": "JSON",
      "source": "{ ... }"
    },
    {
      "name": "Code",
      "type": "SERVER_JS",
      "source": "..."
    }
  ]
}
`;

    const data = await this.generateContent(
      {
        system_instruction: { parts: [{ text: systemInstructionText }] },
        contents: [{ role: 'user', parts: [{ text: userContent }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2
        }
      },
      accessToken
    );

    const result = this.extractJson(this.extractResponseText(data));
    result.warnings = Array.isArray(result.warnings) ? result.warnings : [];
    result.notes = Array.isArray(result.notes) ? result.notes : [];

    const hasManifest = Array.isArray(result.files) && result.files.some((f) => f.name === 'appsscript');
    if (!hasManifest) {
      result.files = result.files || [];
      result.files.unshift({
        name: 'appsscript',
        type: 'JSON',
        source: JSON.stringify(
          {
            timeZone: 'Asia/Tokyo',
            dependencies: {},
            exceptionLogging: 'STACKDRIVER',
            runtimeVersion: 'V8'
          },
          null,
          2
        )
      });
    }

    return result;
  }
}

module.exports = new GeminiService();
