<p align="center">
  <picture>
    <source srcset="apps/web/public/logo-fullmark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="apps/web/public/logo-light-fullmark.svg" media="(prefers-color-scheme: light)">
    <img src="apps/web/public/logo-fullmark.svg" alt="Supermemory" width="400" />
  </picture>
</p>

<p align="center">
  <strong>業界頂尖的 AI 記憶與上下文引擎。</strong>
</p>

<p align="center">
  <a href="https://supermemory.ai/docs">文件</a> ·
  <a href="https://supermemory.ai/docs/quickstart">快速開始</a> ·
  <a href="https://supermemory.ai/docs/self-hosting/overview">自行架設</a> ·
  <a href="https://console.supermemory.ai">儀表板</a> ·
  <a href="https://supermemory.link/discord">Discord</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/supermemory"><img src="https://img.shields.io/npm/v/supermemory?style=flat-square&color=blue" alt="npm" /></a>
  <a href="https://pypi.org/project/supermemory/"><img src="https://img.shields.io/pypi/v/supermemory?style=flat-square&color=blue" alt="pypi" /></a>
  <a href="https://supermemory.ai/docs"><img src="https://img.shields.io/badge/docs-supermemory.ai-blue?style=flat-square" alt="docs" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>繁體中文</strong>
</p>

<p align="center">
  <strong>在各大 AI 記憶基準測試中排名第一 — <a href="https://github.com/xiaowu0162/LongMemEval">LongMemEval</a>、<a href="https://github.com/snap-research/locomo">LoCoMo</a> 與 <a href="https://github.com/Salesforce/ConvoMem">ConvoMem</a>。</strong><br/>
  <strong>Recall@15 達 95%，上下文用量減少 99.4% · 使用者輪廓約 50ms。</strong><br/>
  <a href="https://supermemory.ai/research">閱讀研究成果 →</a>
</p>

---

Supermemory 是 AI 的記憶與上下文層。在 AI 記憶的三大基準測試 **[LongMemEval](https://github.com/xiaowu0162/LongMemEval)、[LoCoMo](https://github.com/snap-research/locomo) 與 [ConvoMem](https://github.com/Salesforce/ConvoMem)** 中**排名第一**。

我們是一個研究實驗室，打造這套引擎以及圍繞它的外掛與工具。

你的 AI 在不同對話之間會忘記所有事情。Supermemory 解決了這個問題。

它會自動從對話中學習、擷取事實、建立使用者輪廓、處理知識更新與矛盾、遺忘過期資訊，並在正確的時機提供正確的上下文。完整的 RAG、連接器、檔案處理 — 整套上下文技術堆疊，一個系統搞定。

| | |
|---|---|
| 🧠 **記憶** | 從對話中擷取事實。處理隨時間發生的變化、矛盾，以及自動遺忘。 |
| 👤 **使用者輪廓** | 自動維護的使用者上下文 — 穩定的事實 + 近期活動。一次呼叫，約 50ms。 |
| 🔍 **混合搜尋** | 一次查詢同時使用 RAG + 記憶。知識庫文件與個人化上下文一併取得。 |
| 🔌 **連接器** | Google Drive · Gmail · Notion · OneDrive · GitHub — 透過即時 webhook 自動同步。 |
| 📄 **多模態擷取器** | PDF、圖片（OCR）、影片（語音轉錄）、程式碼（AST 感知分塊）。上傳即可使用。 |

以上功能全都建構在我們單一的記憶結構與本體（ontology）之上。

<img width="1414" height="937" alt="image" src="https://github.com/user-attachments/assets/8863b6d9-c043-4c75-b200-4f1759e7edaf" />


---

## 使用 Supermemory

<table>
<tr>
<td width="50%" valign="top">

<h3>🧑‍💻 我使用 AI 工具</h3>

透過外掛或 MCP 伺服器，讓 Claude Code、Muse Code、Cursor、Codex 和 OpenCode 擁有**跨越每一次對話的持久記憶**。

你的 AI 會記住你的偏好、專案、過去的討論 — 而且會隨時間變得更聰明。

**[→ 前往使用者設定](#讓你的-ai-擁有記憶)**

</td>
<td width="50%" valign="top">

<h3>🔧 我正在打造 AI 產品</h3>

只要**一套 API**，就能為你的 agent 和應用程式加入記憶、RAG、使用者輪廓與連接器。

不必設定向量資料庫。不必建置嵌入（embedding）流程。不必煩惱分塊策略。

**[→ 前往開發者快速開始](#使用-supermemory-api-開發)**

</td>
</tr>
<tr>
<td colspan="2" valign="top">

<h3>🖥️ 我想自己架設執行</h3>

業界頂尖的記憶功能，就在你的電腦上。**單一執行檔。零設定。** 可搭配任何模型 — 或用 Ollama 完全離線執行。

```bash
curl -fsSL https://supermemory.ai/install | bash
```

**[→ 前往 Supermemory 本機版](#supermemory-本機版--自己架設執行)**

</td>
</tr>
</table>

---

## 讓你的 AI 擁有記憶

外掛與 MCP 伺服器可讓任何相容的 AI 助理擁有持久記憶。安裝一次，你的 AI 就會記得你。

### Supermemory 外掛

Supermemory 內建提供 Claude Code、Muse Code、Cursor、Codex、OpenCode、OpenClaw 和 Hermes 的外掛。

<img width="844" height="484" alt="image" src="https://github.com/user-attachments/assets/ecb879a2-8652-495d-9228-f305a97ba603" />

這些外掛都是以 supermemory API 實作而成，而且全部開源！

你可以在這裡找到它們：

- Claude Code 外掛：https://github.com/supermemoryai/claude-supermemory
- Muse Code 外掛：https://github.com/supermemoryai/muse-supermemory
- Cursor 外掛：https://github.com/supermemoryai/cursor-supermemory
- Codex 外掛：https://github.com/supermemoryai/codex-supermemory
- OpenClaw 外掛：https://github.com/supermemoryai/openclaw-supermemory
- OpenCode 外掛：https://github.com/supermemoryai/opencode-supermemory
- Hermes agent（Supermemory 記憶供應器）：https://github.com/NousResearch/hermes-agent

### MCP

伺服器 URL：

```text
https://mcp.supermemory.ai/mcp
```

```json
{
  "mcpServers": {
    "supermemory": {
      "url": "https://mcp.supermemory.ai/mcp"
    }
  }
}
```

更多關於我們 MCP 的說明請見 - https://supermemory.ai/docs/supermemory-mcp/mcp

### 你的 AI 能獲得什麼

| 工具 | 功能 |
|---|---|
| `memory` | 儲存或遺忘資訊。當你分享值得記住的內容時，你的 AI 會自動呼叫它。 |
| `recall` | 依查詢搜尋記憶。回傳相關記憶 + 你的使用者輪廓摘要。 |
| `context` | 在對話開始時，將你的完整輪廓（偏好、近期活動）注入對話中。在 Cursor 和 Claude Code 中，直接輸入 `/context` 即可。 |

### 運作方式

安裝完成後，Supermemory 會在背景執行：

1. **你照常與 AI 對話。** 分享偏好、提及專案、討論問題。
2. **Supermemory 擷取並儲存重要的內容。** 事實、偏好、專案上下文 — 而非雜訊。
3. **下一次對話時，你的 AI 已經認識你了。** 它記得你正在做什麼、你喜歡怎麼做事、你之前討論過什麼。

記憶以**專案**（container tags，容器標籤）劃分範圍，讓你可以區隔工作與個人上下文，或依客戶、repo 或任何其他方式整理。

### 支援的用戶端

**Claude Desktop** · **Cursor** · **Windsurf** · **VS Code** · **Claude Code** · **OpenCode** · **OpenClaw** · **Hermes**

MCP 伺服器是開源的 — [查看原始碼](https://supermemory.ai/docs/supermemory-mcp/mcp)。

### 手動設定

將以下內容加入你的 MCP 用戶端設定：

```json
{
  "mcpServers": {
    "supermemory": {
      "url": "https://mcp.supermemory.ai/mcp"
    }
  }
}
```

---

## 使用 Supermemory API 開發

如果你正在打造 AI agent 或應用程式，Supermemory 透過一套 API 提供完整的上下文技術堆疊 — 記憶、RAG、使用者輪廓、連接器與檔案處理。

### 安裝

```bash
npm install supermemory    # 或：pip install supermemory
```

### 快速開始

每次呼叫的第一個參數都是 **namespace**（命名空間）：每位終端使用者一個（`user_123`）。第一次寫入某個 namespace 時就會建立它。

```typescript
import Supermemory from "supermemory";

const client = new Supermemory(); // 讀取 SUPERMEMORY_API_KEY

// 儲存一段對話；重複使用相同 id 即可附加到同一份文件
await client.add("user_123", {
  content: "User loves TypeScript and prefers functional patterns",
  id: "conv_1",
});

// 為這位使用者持續維護的輪廓
const { profile } = await client.profile("user_123");

// 與目前訊息相關的記憶和文件區塊
const { results } = await client.search("user_123", {
  query: "What programming style does the user prefer?",
});

// profile.static  → ["Loves TypeScript", "Prefers functional patterns"]
// profile.dynamic → ["Working on API integration"]
// results         → 依相似度排序的相關記憶和區塊
```

```python
from supermemory import Supermemory

client = Supermemory()  # 讀取 SUPERMEMORY_API_KEY

client.add("user_123", content="User loves TypeScript and prefers functional patterns", id="conv_1")

profile = client.profile("user_123")
response = client.search("user_123", query="programming style")

print(profile.profile.static)   # 長期事實
print(profile.profile.dynamic)  # 近期上下文
print(response.results)         # 排序後的記憶和區塊
```

Supermemory 會自動擷取記憶、建立使用者輪廓，並回傳相關上下文。不必建置嵌入流程、不必設定向量資料庫、不必煩惱分塊策略。

**聊天 agent 的循環。** 每一輪：取得使用者輪廓、回覆前用使用者的訊息進行搜尋，回覆後再將這一輪對話加入。三個步驟都使用同一個 namespace。

### 框架整合

來自 `@supermemory/tools`、適用於各大 AI 框架的即插即用包裝器：

```typescript
// Vercel AI SDK
import { withSupermemory } from "@supermemory/tools/ai-sdk";
const model = withSupermemory(openai("gpt-4o"), { namespace: "user_123", id: "conv_1" });

// Mastra
import { withSupermemory } from "@supermemory/tools/mastra";
const agent = new Agent(withSupermemory(config, { namespace: "user_123", id: "conv_1", mode: "full" }));
```

**Vercel AI SDK** · **LangChain** · **LangGraph** · **OpenAI Agents SDK** · **Mastra** · **Agno** · **Claude Memory Tool** · **n8n**

### 搜尋模式

```typescript
// 混合（預設）— 一次查詢同時使用 RAG + 記憶
const hybrid = await client.search("user_123", {
  query: "how do I deploy?",
  searchMode: "hybrid",
});
// 回傳部署文件（RAG）+ 使用者的部署偏好（記憶）

// 僅搜尋記憶
const facts = await client.search("user_123", {
  query: "user preferences",
  searchMode: "memories",
});
```

### 使用者輪廓

傳統的記憶方案仰賴搜尋 — 你得先知道要問什麼。Supermemory 會自動為每位使用者維護一份輪廓：

```typescript
const { profile } = await client.profile("user_123");

// profile.static  → ["Senior engineer at Acme", "Prefers dark mode", "Uses Vim"]
// profile.dynamic → ["Working on auth migration", "Debugging rate limits"]
```

一次呼叫。約 50ms。注入你的系統提示詞，你的 agent 立刻知道自己在跟誰對話。

### 連接器

將外部資料自動同步到你的知識庫：

**Google Drive** · **Gmail** · **Notion** · **OneDrive** · **GitHub** · **網路爬蟲**

即時 webhook。文件會自動處理、分塊，並可供搜尋。

### API 一覽

| 方法 | 路由 | 用途 |
|---|---|---|
| `client.add(namespace, { content, id? })` | `POST /ns/{namespace}/document` | 儲存內容 — 文字、對話、URL、HTML |
| `client.profile(namespace)` | `POST /ns/{namespace}/profile` | 持續維護的使用者輪廓 |
| `client.search(namespace, { query })` | `POST /ns/{namespace}/search` | 跨記憶與區塊的混合搜尋（`searchMode`） |
| `client.documents.uploadFile(namespace, { file })` | `POST /ns/{namespace}/document/file` | 上傳 PDF、圖片、影片、程式碼 |
| `client.list(namespace, "documents")` | `POST /ns/{namespace}/list/documents` | 列出並篩選文件 |
| `client.memories.forget(namespace, { ids })` | `DELETE /ns/{namespace}/memories` | 遺忘指定的記憶 |

請勿使用舊版的 `/v3` 和 `/v4` 路由或 `containerTag`：它們將於 2026 年 12 月 31 日停止服務。若要升級既有程式碼，請執行 `npx supermemory@latest migrate`。

完整 API 參考 → [supermemory.ai/docs](https://supermemory.ai/docs)

---

## Supermemory 本機版 — 自己架設執行

業界頂尖的記憶功能，就在你的電腦上。單一執行檔。零設定。

```bash
curl -fsSL https://supermemory.ai/install | bash
# 或
npx supermemory local
```

```bash
supermemory-server
```

首次啟動時會設定內嵌的 Supermemory 圖引擎、本機嵌入模型和你的憑證，接著印出一組 API 金鑰。完整的 Memory API — 文件、記憶、使用者輪廓、混合搜尋 — 都在 `http://localhost:6767` 上執行。

```typescript
const client = new Supermemory({
  apiKey: "sm_...",
  baseUrl: "http://localhost:6767", // 只需要改這一行
});
```

- **可搭配任何模型** — OpenAI、Anthropic、Gemini、Groq，或任何 OpenAI 相容端點。首次啟動時會有互動式精靈引導你完成設定。
- **嵌入（Embeddings）** — 預設使用本機的 `Xenova/bge-base-en-v1.5`（不需 API 金鑰）；也可選用 OpenAI、Gemini 或 Ollama。供應商堆疊與雲端版相同。
- **想要的話，文字記憶可離線運作** — 指向 Ollama（`gpt-oss:20b` 效果很好）、以 `SUPERMEMORY_DISABLE_TELEMETRY=1` 停用遙測，並在首次下載嵌入模型後使用本機文字或檔案作為輸入。擷取 URL 內容則會使用託管的讀取服務。
- **你的資料，一個目錄** — 所有內容都存放在 `~/.supermemory`，方便備份或搬移。
- **與平台相同的 API** — 在本機做原型，只要更改 `baseUrl` 就能在託管平台上線。

### 使用 Docker 執行

預先建置的映像檔支援 Linux amd64 和 arm64。你不需要建置或 clone 伺服器原始碼。

若是全新安裝，請在空目錄中執行以下指令，並設定你自己的 LLM 供應商金鑰：

```bash
release_url=https://github.com/supermemoryai/supermemory/releases
curl -fL "$release_url/download/server-v0.0.9/compose.yaml" -o compose.yaml
export OPENAI_API_KEY=your_openai_api_key_here
export SUPERMEMORY_VERSION=0.0.9
docker compose up -d --wait --wait-timeout 180
```

API 會監聽 `http://localhost:6767`。資料與憑證會保存在 `supermemory_supermemory-data` volume 中。使用 `docker compose exec supermemory cat /data/api-key` 取得你的本機 API 金鑰；即使是在 localhost，請求也必須附上它。

持久化的供應商設定、備份與升級方式，請閱讀 [Docker 安裝與升級說明](apps/docs/self-hosting/docker.mdx)。升級時請保留既有的 volume 和金鑰；**請勿執行 `docker compose down -v`**。

請閱讀[自行架設文件](https://supermemory.ai/docs/self-hosting/overview) — [快速開始](https://supermemory.ai/docs/self-hosting/quickstart)、[設定](https://supermemory.ai/docs/self-hosting/configuration)、[嵌入](https://supermemory.ai/docs/self-hosting/embeddings)，以及[本機版與 Enterprise 版比較](https://supermemory.ai/docs/self-hosting/local-vs-enterprise)。

---

## 基準測試

Supermemory 在各大 AI 記憶基準測試上都達到業界頂尖水準：

| 基準測試 | 評測內容 | 結果 |
|---|---|---|
| **[LongMemEval](https://github.com/xiaowu0162/LongMemEval)** | 跨工作階段的長期記憶，包含知識更新 | **第一名** |
| **[LoCoMo](https://github.com/snap-research/locomo)** | 長篇對話中的事實回憶（單跳、多跳、時序、對抗性） | **第一名** |
| **[ConvoMem](https://github.com/Salesforce/ConvoMem)** | 個人化與偏好學習 | **第一名** |

在 LongMemEval 上，supermemory 達到 **95% Recall@15，同時只增加約 720 個 token 的上下文 — 上下文用量減少 99.4%**（@10 時為 99.6%，@5 時為 99.8%）。各類別的召回率：知識更新 99%、助理內容回憶 100%、使用者內容回憶 97%、多工作階段 93%、時序推理 91%、偏好 90%。

我們還打造了 **Supermemory Filesystem（SMFS）**，在包含 110 道題目的 xAFS 基準測試中，**在 Claude 上使用的 token 少 3.0 倍**（24M 對 72M），**在 Codex 上少 1.75 倍**。完整報告請見我們的[研究頁面](https://supermemory.ai/research)。

我們也打造了 **[MemoryBench](https://supermemory.ai/docs/memorybench/overview)** — 一套開源框架，可對各家記憶服務供應商進行標準化、可重現的基準測試。直接比較 Supermemory、Mem0、Zep 等服務：

```bash
bun run src/index.ts run -p supermemory -b longmemeval -j gpt-4o -r my-run
```

### 為你自己的記憶方案做基準測試

我們提供一個 Agent skill，讓企業能將自家的上下文與記憶方案與 supermemory 進行基準比較。

```
npx skills add supermemoryai/memorybench
```

只要執行上面的指令，再輸入 `/benchmark-context` - Supermemory 就會自動幫你完成工作！

---

## 記憶的底層運作方式

```
你的應用程式 / AI 工具
        ↓
   Supermemory
        │
        ├── 記憶引擎     擷取事實、追蹤更新、解決矛盾、
        │                自動遺忘過期資訊
        ├── 使用者輪廓   由引擎建立的靜態事實 + 動態上下文，隨時保持最新
        ├── 混合搜尋     一次查詢同時使用 RAG + 記憶
        ├── 連接器       從 Google Drive、Gmail、Notion、GitHub 等即時同步
        └── 檔案處理     PDF、圖片、影片、程式碼 → 可搜尋的區塊
```

**記憶不是 RAG。** RAG 檢索的是文件區塊 — 無狀態，每個人得到的結果都一樣。記憶則是隨時間擷取並追蹤*關於使用者的事實*。它理解「我剛搬到 SF」會取代「我住在 NYC」。Supermemory 預設同時執行兩者，因此每次查詢都能同時取得知識庫檢索結果*和*個人化上下文。詳情請見 - https://supermemory.ai/docs/concepts/memory-vs-rag

**自動遺忘。** Supermemory 知道記憶何時變得不再相關。暫時性的事實（「我明天有考試」）在日期過後就會失效。矛盾會自動解決。雜訊永遠不會變成永久記憶。

---

## 連結

- 📖 [文件](https://supermemory.ai/docs)
- 🚀 [快速開始](https://supermemory.ai/docs/quickstart)
- 🖥️ [自行架設（Supermemory 本機版）](https://supermemory.ai/docs/self-hosting/overview)
- 🧪 [MemoryBench](https://supermemory.ai/docs/memorybench/overview)
- 🔌 [整合](https://supermemory.ai/docs/integrations)
- 💬 [Discord](https://supermemory.link/discord)
- 𝕏 [Twitter](https://twitter.com/supermemory)

---

<p align="center">
  <strong>讓你的 AI 擁有記憶。是時候了。</strong>
</p>
