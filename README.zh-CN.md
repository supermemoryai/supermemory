<p align="center">
  <picture>
    <source srcset="apps/web/public/logo-fullmark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="apps/web/public/logo-light-fullmark.svg" media="(prefers-color-scheme: light)">
    <img src="apps/web/public/logo-fullmark.svg" alt="Supermemory" width="400" />
  </picture>
</p>

<p align="center">
  <strong>面向 AI 的记忆与上下文引擎，业界领先。</strong>
</p>

<p align="center">
  <a href="https://supermemory.ai/docs">文档</a> ·
  <a href="https://supermemory.ai/docs/quickstart">快速开始</a> ·
  <a href="https://console.supermemory.ai">控制台</a> ·
  <a href="https://supermemory.link/discord">Discord</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/supermemory"><img src="https://img.shields.io/npm/v/supermemory?style=flat-square&color=blue" alt="npm" /></a>
  <a href="https://pypi.org/project/supermemory/"><img src="https://img.shields.io/pypi/v/supermemory?style=flat-square&color=blue" alt="pypi" /></a>
  <a href="https://supermemory.ai/docs"><img src="https://img.shields.io/badge/docs-supermemory.ai-blue?style=flat-square" alt="docs" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.zh-TW.md">繁體中文</a>
</p>

---

Supermemory 是为 AI 设计的记忆与上下文层。在 **[LongMemEval](https://github.com/xiaowu0162/LongMemEval)、[LoCoMo](https://github.com/snap-research/locomo) 和 [ConvoMem](https://github.com/Salesforce/ConvoMem)** 这三大 AI 记忆基准上均位列第一。

我们是一个研究团队，围绕这个引擎打造插件和工具生态。

你的 AI 在对话之间会把一切忘干净，Supermemory 就是来解决这个问题的。

它会自动从对话中学习，提取事实、构建用户画像、处理知识更新与冲突、淘汰过期信息，并在合适的时机交付合适的上下文。完整 RAG、连接器、文件处理——整个上下文栈，一套系统全部搞定。

| | |
|---|---|
| 🧠 **记忆** | 从对话中提取事实，处理时间变化、冲突，以及自动遗忘。 |
| 👤 **用户画像** | 自动维护的用户上下文——稳定事实 + 近期动态。一次调用，约 50ms。 |
| 🔍 **混合检索** | 一次查询同时跑 RAG 和记忆。知识库文档与个性化上下文一起返回。 |
| 🔌 **连接器** | Google Drive · Gmail · Notion · OneDrive · GitHub——实时 webhook 自动同步。 |
| 📄 **多模态抽取** | PDF、图片（OCR）、视频（转写）、代码（按 AST 切分）。上传即用。 |

这一切都收敛在我们统一的记忆结构和本体里。

<img width="1414" height="937" alt="image" src="https://github.com/user-attachments/assets/8863b6d9-c043-4c75-b200-4f1759e7edaf" />


---

## 怎么用 Supermemory

<table>
<tr>
<td width="50%" valign="top">

<h3>🧑‍💻 我只是 AI 工具的用户</h3>

通过插件或 MCP 服务器，让 Claude Code、Cursor、Codex 和 OpenCode **在每次对话之间保持持久记忆**。

你的 AI 会记住你的偏好、项目、历史讨论——而且越用越聪明。

**[→ 跳到用户安装指南](#给你的-ai-装上记忆)**

</td>
<td width="50%" valign="top">

<h3>🔧 我在做 AI 产品</h3>

通过**一套 API**，就能给你的 agent 和应用加上记忆、RAG、用户画像和连接器。

无需配置向量数据库，无需搭 embedding 流水线，无需操心切分策略。

**[→ 跳到开发者快速开始](#用-supermemory-api-构建)**

</td>
</tr>
</table>

---

## 给你的 AI 装上记忆

插件和 MCP 服务器可以为任何兼容的 AI 助手提供持久记忆。装一次，AI 从此记住你。

### Supermemory 插件

Supermemory 已经为 Claude Code、Cursor、Codex、OpenCode、OpenClaw、Hermes 提供了开箱即用的插件。

<img width="844" height="484" alt="image" src="https://github.com/user-attachments/assets/ecb879a2-8652-495d-9228-f305a97ba603" />

这些插件本质上是 supermemory API 的实现，全部开源：

- Claude Code 插件：https://github.com/supermemoryai/claude-supermemory
- Cursor 插件：https://github.com/supermemoryai/cursor-supermemory
- Codex 插件：https://github.com/supermemoryai/codex-supermemory
- OpenClaw 插件：https://github.com/supermemoryai/openclaw-supermemory
- OpenCode 插件：https://github.com/supermemoryai/opencode-supermemory
- Hermes agent（Supermemory 作为记忆 provider）：https://github.com/NousResearch/hermes-agent

### MCP

服务地址：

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

更多 MCP 细节见：https://supermemory.ai/docs/supermemory-mcp/mcp

### AI 接入后能用到什么

| 工具 | 作用 |
|---|---|
| `memory` | 保存或删除信息。每当你说出值得记住的内容，AI 会自动调用。 |
| `recall` | 按查询条件检索记忆。返回相关记忆 + 用户画像摘要。 |
| `context` | 在对话开始时把你完整的画像（偏好、近期活动）注入会话。Cursor 和 Claude Code 里输入 `/context` 即可。 |

### 工作机制

装好之后，Supermemory 在后台运行：

1. **正常和你的 AI 对话。** 聊聊偏好、提提项目、讨论一下问题。
2. **Supermemory 自动提取并存下关键信息。** 事实、偏好、项目上下文——杂音不留。
3. **下一次对话，AI 已经认识你了。** 它知道你在做什么、你喜欢怎么处理、你之前聊过什么。

记忆按 **project（容器标签）** 隔离，便于把工作和生活分开，也可以按客户、仓库或任何其它维度组织。

### 已支持的客户端

**Claude Desktop** · **Cursor** · **Windsurf** · **VS Code** · **Claude Code** · **OpenCode** · **OpenClaw** · **Hermes**

MCP 服务器开源——[查看源码](https://supermemory.ai/docs/supermemory-mcp/mcp)。

### 手动配置

把下面这段加到你的 MCP 客户端配置里：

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

## 用 Supermemory API 构建

如果你在做 AI agent 或应用，Supermemory 用一套 API 给你完整的上下文栈——记忆、RAG、用户画像、连接器、文件处理，全包。

### 安装

```bash
npm install supermemory    # 或者：pip install supermemory
```

### 快速开始

每个调用的第一个参数都是 **namespace**：每个终端用户一个（`user_123`）。第一次写入某个 namespace 时会自动创建它。

```typescript
import Supermemory from "supermemory";

const client = new Supermemory(); // 读取 SUPERMEMORY_API_KEY

// 存一段对话；复用同一个 id 会追加到同一个文档
await client.add("user_123", {
  content: "User loves TypeScript and prefers functional patterns",
  id: "conv_1",
});

// 该用户持续维护的画像
const { profile } = await client.profile("user_123");

// 与当前消息相关的记忆和文档片段
const { results } = await client.search("user_123", {
  query: "What programming style does the user prefer?",
});

// profile.static  → ["Loves TypeScript", "Prefers functional patterns"]
// profile.dynamic → ["Working on API integration"]
// results         → 按相似度排序的相关记忆和片段
```

```python
from supermemory import Supermemory

client = Supermemory()  # 读取 SUPERMEMORY_API_KEY

client.add("user_123", content="User loves TypeScript and prefers functional patterns", id="conv_1")

profile = client.profile("user_123")
response = client.search("user_123", query="programming style")

print(profile.profile.static)   # 长期事实
print(profile.profile.dynamic)  # 近期上下文
print(response.results)         # 排好序的记忆和片段
```

Supermemory 会自动抽取记忆、构建用户画像、返回相关上下文。不用搭 embedding 流水线，不用配向量库，不用操心切分。

**聊天 agent 的循环。** 每一轮：先拉取画像，回复前用用户的消息检索，回复后把这一轮写回去。三步用同一个 namespace。

### 框架集成

主流 AI 框架都有开箱即用的封装，来自 `@supermemory/tools`：

```typescript
// Vercel AI SDK
import { withSupermemory } from "@supermemory/tools/ai-sdk";
const model = withSupermemory(openai("gpt-4o"), { namespace: "user_123", id: "conv_1" });

// Mastra
import { withSupermemory } from "@supermemory/tools/mastra";
const agent = new Agent(withSupermemory(config, { namespace: "user_123", id: "conv_1", mode: "full" }));
```

**Vercel AI SDK** · **LangChain** · **LangGraph** · **OpenAI Agents SDK** · **Mastra** · **Agno** · **Claude Memory Tool** · **n8n**

### 检索模式

```typescript
// 混合检索（默认）——一次查询同时跑 RAG 和记忆
const hybrid = await client.search("user_123", {
  query: "how do I deploy?",
  searchMode: "hybrid",
});
// 返回部署文档（RAG）+ 该用户的部署偏好（记忆）

// 只查记忆
const facts = await client.search("user_123", {
  query: "user preferences",
  searchMode: "memories",
});
```

### 用户画像

传统记忆方案依赖检索——你得先知道要问什么。Supermemory 会自动为每个用户维护一份画像：

```typescript
const { profile } = await client.profile("user_123");

// profile.static  → ["Senior engineer at Acme", "Prefers dark mode", "Uses Vim"]
// profile.dynamic → ["Working on auth migration", "Debugging rate limits"]
```

一次调用，约 50ms。把它塞到 system prompt 里，你的 agent 立刻就知道自己在和谁聊。

### 连接器

把外部数据自动同步进知识库：

**Google Drive** · **Gmail** · **Notion** · **OneDrive** · **GitHub** · **网页爬取**

实时 webhook。文档自动处理、切分、入索引。

### API 一览

| 方法 | 路由 | 作用 |
|---|---|---|
| `client.add(namespace, { content, id? })` | `POST /ns/{namespace}/document` | 存储内容——文本、对话、URL、HTML |
| `client.profile(namespace)` | `POST /ns/{namespace}/profile` | 该用户持续维护的画像 |
| `client.search(namespace, { query })` | `POST /ns/{namespace}/search` | 跨记忆和片段的混合检索（`searchMode`） |
| `client.documents.uploadFile(namespace, { file })` | `POST /ns/{namespace}/document/file` | 上传 PDF、图片、视频、代码 |
| `client.list(namespace, "documents")` | `POST /ns/{namespace}/list/documents` | 列出和筛选文档 |
| `client.memories.forget(namespace, { ids })` | `DELETE /ns/{namespace}/memories` | 遗忘指定的记忆 |

不要再使用旧版 `/v3`、`/v4` 路由和 `containerTag`：它们将在 2026 年 12 月 31 日下线。升级现有代码请运行 `npx supermemory@latest migrate`。

完整 API 文档 → [supermemory.ai/docs](https://supermemory.ai/docs)

---

## 基准测试

在各大 AI 记忆基准上，Supermemory 都处于业界顶尖水平：

| 基准 | 衡量内容 | 结果 |
|---|---|---|
| **[LongMemEval](https://github.com/xiaowu0162/LongMemEval)** | 跨会话的长期记忆能力，包含知识更新 | **81.6%——第 1** |
| **[LoCoMo](https://github.com/snap-research/locomo)** | 超长对话中的事实回忆（单跳、多跳、时序、对抗） | **第 1** |
| **[ConvoMem](https://github.com/Salesforce/ConvoMem)** | 个性化与偏好学习 | **第 1** |

我们还做了 **[MemoryBench](https://supermemory.ai/docs/memorybench/overview)**——一个开源框架，用于对记忆服务做标准化、可复现的基准评测。Supermemory、Mem0、Zep 等可以直接放在一起对比：

```bash
bun run src/index.ts run -p supermemory -b longmemeval -j gpt-4o -r my-run
```

### 给自己的记忆方案跑基准

我们提供了一个 Agent skill，方便公司把自己的上下文/记忆方案拿来和 supermemory 对比。

```
npx skills add supermemoryai/memorybench
```

跑完上面这条命令，再执行 `/benchmark-context`，Supermemory 会自动帮你跑完整个流程。

---

## 记忆是怎么跑起来的

```
你的应用 / AI 工具
        ↓
   Supermemory
        │
        ├── 记忆引擎     提取事实、跟踪更新、解决冲突、
        │                自动遗忘过期信息
        ├── 用户画像     基于引擎构建的静态事实 + 动态上下文，始终保持最新
        ├── 混合检索     一次查询同时跑 RAG 和记忆
        ├── 连接器       从 Google Drive、Gmail、Notion、GitHub 等实时同步
        └── 文件处理     PDF、图片、视频、代码 → 可检索的分块
```

**记忆不等于 RAG。** RAG 是检索文档片段——无状态，对所有人返回相同结果。记忆是**长期跟踪和提取关于用户的事实**。它知道「我刚搬到 SF」会覆盖「我住在 NYC」。Supermemory 默认把两者一起跑，所以每次查询都能同时拿到知识库检索结果和个性化上下文。更多细节见：https://supermemory.ai/docs/concepts/memory-vs-rag

**自动遗忘。** Supermemory 知道哪些记忆已经无关紧要。临时事实（「我明天有考试」）会在日期过后失效，冲突会自动消解，杂音不会沉淀成永久记忆。

---

## 链接

- 📖 [文档](https://supermemory.ai/docs)
- 🚀 [快速开始](https://supermemory.ai/docs/quickstart)
- 🧪 [MemoryBench](https://supermemory.ai/docs/memorybench/overview)
- 🔌 [集成](https://supermemory.ai/docs/integrations)
- 💬 [Discord](https://supermemory.link/discord)
- 𝕏 [Twitter](https://twitter.com/supermemory)

---

<p align="center">
  <strong>是时候给你的 AI 一份记忆了。</strong>
</p>
