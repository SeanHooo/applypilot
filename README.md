# ApplyPilot

把一份 JD 变成**有证据支撑**的定制简历要点与求职信，并在导出前把草稿交给人审批。

一个可运行的 AI Agent 全栈项目：Next.js 界面 + FastAPI 流式 API + LangGraph 状态图 + SQLite checkpoint + 回归评测。

![ApplyPilot 首页](docs/home.png)

## 为什么值得做

大多数「AI 改简历」工具的问题是：**编造**。ApplyPilot 的设计约束是：

- 只从你的简历素材里检索证据，每条 bullet 必须带 evidence id；
- 独立的自检节点给草稿打分，指出无依据表述与缺失关键词；
- 用 LangGraph `interrupt` 停在工作流中间，由人审批 / 要求重写；
- 用 golden JD 做回归评测，不靠“看起来不错”。

## 架构

```text
Next.js (App Router, Tailwind)
   │  /api/backend/*  (server-side stream proxy)
   ▼
FastAPI  ── SSE ──▶ 浏览器
   │
   └─ LangGraph StateGraph + AsyncSqliteSaver
        ingest ─▶ analyze ─▶ match ─▶ draft ─▶ critique
                                                  │
                                        ┌─────────┴─────────┐
                                        ▼                   ▼
                                     revise ◀── approval (interrupt)
                                                    │
                                                 finalize
```

| 节点 | 做什么 | 产出 |
|---|---|---|
| `ingest` | 读取 JD 文本，或抓取 URL（带 SSRF 防护） | 归一化 JD |
| `analyze` | 拆出硬性要求、加分项、ATS 关键词、风险 | 结构化 JD |
| `match` | 简历切块 + 关键词检索，生成覆盖 / 差距分析 | evidence + gap |
| `draft` | 只基于 evidence 写 headline、摘要、bullets、求职信 | 草稿 |
| `critique` | 事实性、关键词覆盖、量化、长度评分 | issues + score |
| `revise` | 按评审或人工意见重写 | 新草稿 |
| `approval` | `interrupt()` 暂停，等待人的决定 | approve / revise |
| `finalize` | 组装 Markdown 产物并持久化 | artifacts |

## 技术栈

- **前端**：Next.js 16（App Router）、React 19、TypeScript、Tailwind CSS 4
- **后端**：Python 3.12、FastAPI、SSE、uv
- **Agent**：LangGraph（StateGraph、interrupt、checkpointer）
- **存储**：SQLite（runs 表 + LangGraph checkpoint）
- **模型**：任意 Anthropic 兼容网关；默认 `deepseek-v4.1-flash`
- **评测**：golden JD + 关键词覆盖 / 高风险问题 / 延迟阈值

## 快速开始

### 1. 配置模型（二选一）

**前端填写（推荐）**：启动后在页面右上角打开「模型设置」，填写 Base URL / API Key / Model。
Key 只随本次请求发送，不落库、不写日志；勾选「记住」才会写入本机 localStorage。

**后端默认值（可选）**：

```bash
cd backend
cp .env.example .env
# 编辑 .env，填入 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN
```

如果 shell 里已经有 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_AUTH_TOKEN`（Claude Code 的号池配置），可以跳过 `.env`。
配置了后端默认值后，前端 Key 留空即可使用；评测脚本也需要后端默认值。

把简历 Markdown 放到 `backend/data/resume.md`（默认路径，已加入 `.gitignore`）。

### 2. 启动后端

```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000
```

或者从仓库根目录直接启动（推荐，避免 CWD 问题）：

```bash
./scripts/dev.sh backend
```

> `uv run uvicorn app.main:app ...` 必须在 `backend/` 目录下执行。在仓库根目录直接运行会报
> `Failed to spawn: uvicorn`，因为根目录没有后端项目对应的 uv 环境。

### 3. 启动前端

```bash
cd frontend
pnpm install
pnpm dev
```

或者从仓库根目录：`./scripts/dev.sh frontend`。

打开 <http://localhost:3000>，点一个样例 JD，再点「开始生成」，约 30 秒后会停在审批卡片。

也可以：

```bash
make backend-install backend-dev   # 终端 1
make frontend-install frontend-dev # 终端 2
```

### 4. Docker

```bash
export ANTHROPIC_AUTH_TOKEN=...   # 可选；也可以启动后在页面里填写
export ANTHROPIC_BASE_URL=https://api.khala.online   # 可选
docker compose up --build
```

`backend/data` 以 volume 挂载，简历与 SQLite 数据留在宿主机。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/meta` | 当前模型、简历路径 |
| `GET` | `/api/samples` | 内置样例 JD |
| `POST` | `/api/llm/test` | 用当前 Base URL / Key / Model 发一次最小请求，测试连通性 |
| `POST` | `/api/runs/stream` | 创建 run，SSE 返回节点事件，直到 `awaiting_approval` |
| `POST` | `/api/runs/{id}/approve` | `{decision: "approve"\|"revise", notes}`，恢复 checkpoint |
| `GET` | `/api/runs/{id}` | run 状态、审批载荷、产物 |
| `GET` | `/api/runs` | 最近运行 |

SSE 事件：`run_started`、`node`、`awaiting_approval`、`done`、`error`。

## 截图

| 首页 | 模型设置 |
|---|---|
| ![首页](docs/home.png) | ![模型设置](docs/settings.png) |

| 审批 | 产出 |
|---|---|
| ![审批](docs/approval.png) | ![产出](docs/result.png) |

## 评测

```bash
cd backend
uv run python evals/run_eval.py
```

对 `evals/golden.jsonl` 里的 3 份 JD 跑完整流程，自动审批，输出：

- 关键词覆盖率（只统计简历里真实存在、可被引用的词）
- 自检给出的高风险问题数
- 端到端耗时
- 结果写入 `evals/results.json`，低于阈值时进程退出码非 0

阈值是有意宽松的脚手架基线：覆盖 ≥ 50%、high issues ≤ 3、单次 ≤ 240s。接入 CI 后应把阈值收紧。

最近一次结果（2026-12-08，`deepseek-v4.1-flash`，thinking 关闭）：

| case | 关键词覆盖 | 自检分 | high issues | 耗时 |
|---|---:|---:|---:|---:|
| agent-engineer | 83.3% | 88 | 0 | 26.1s |
| ai-native-fullstack | 100% | 72 | 1 | 27.6s |
| frontend-platform | 100% | 78 | 0 | 29.7s |

## 测试

```bash
cd backend && uv run pytest        # 检索、stub 存储、JSON 解析、SSRF 防护
cd frontend && pnpm build          # TypeScript + 生产构建
cd frontend && pnpm e2e            # 需要前后端都在运行；用本机 Chrome 跑完整 UI
```

## 目录

```text
applypilot/
├── backend/
│   ├── app/
│   │   ├── graph.py        # LangGraph 图、interrupt、产物组装
│   │   ├── llm.py          # Anthropic 兼容网关客户端 + JSON/工具循环
│   │   ├── retrieval.py    # 简历切块与关键词检索
│   │   ├── prompts.py      # 分析 / 写作 / 评审提示词
│   │   ├── store.py        # runs 表
│   │   └── main.py         # FastAPI + SSE
│   ├── data/               # resume.md（gitignored）+ 样例 JD
│   ├── evals/              # golden set + runner
│   └── tests/
├── frontend/
│   ├── src/app/page.tsx    # 单页工作台
│   ├── src/app/api/backend/[...path]/route.ts  # 流式反向代理
│   └── scripts/e2e-smoke.mjs
├── docs/                   # 截图
├── DECISIONS.md
└── docker-compose.yml
```

## 安全与隐私

- **BYOK**：前端填写的 Key 只随请求发送，不写 runs 表、不写 LangGraph checkpoint、不写日志；错误信息会做脱敏。
- **本地记住是可选**：仅当勾选「记住」时写入浏览器 localStorage；公共电脑不要勾选。
- **Base URL 防护**：只允许 https 公网地址；私有 / 回环 / 保留地址会被拒绝。本地网关调试需显式设置 `APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS=true`。
- **JD 抓取防护**：同样拒绝内网地址，并限制响应 2MB。
- **部署建议**：必须使用 HTTPS；反向代理不要记录请求体；公开部署建议加访问码、限流和预算上限，或只允许访客自带 Key。
- 简历、SQLite 数据库和 `.env` 都在 `.gitignore` 中。

| 变量 | 默认 | 说明 |
|---|---|---|
| `APPLYPILOT_AUTO_REVISE` | `false` | 自检后是否自动重写一次 |
| `APPLYPILOT_DISABLE_THINKING` | `true` | 关闭 reasoning block，降低延迟 |
| `APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS` | `false` | 是否允许 http://localhost 等本地模型网关 |

## 已知限制 / 下一步

- 只支持一份简历源；多版本简历选择是下一步。
- 检索是关键词 + 字符 bigram，没有 embedding；对长尾同义词弱。
- 没有鉴权与多租户；SQLite 单实例。公开部署时服务器默认 Key 会被所有访客使用。
- 产物是「定制要点 + 求职信」Markdown，尚未导出完整 ATS 单页 PDF / DOCX。
- JD URL 抓取有 SSRF 黑名单，但没有域名白名单；对动态渲染页面无效。
- 号池模型的可用性和延迟会变化；`APPLYPILOT_DISABLE_THINKING=true` 显著降低延迟。
- 默认关闭自动修订（`APPLYPILOT_AUTO_REVISE=false`）；人工点「让 Agent 修改」时再重写。

## 面试可以怎么讲

- **为什么用 LangGraph**：需要状态、条件边、可恢复的 HITL，而不是一个 while 循环。
- **HITL 怎么实现**：`interrupt()` 保存 checkpoint，`Command(resume=...)` 从断点继续；同一 thread_id。
- **怎么防编造**：证据先检索再写作，每条 bullet 带 evidence id，critic 独立评分。
- **怎么评测**：golden JD、关键词覆盖、高风险问题、延迟；回归失败直接非 0 退出。
- **怎么控成本/延迟**：关闭 thinking、限制输出长度、默认跳过自动修订、按节点拆分调用。
- **BYOK 的边界**：Key 只在请求内使用，不落库；Base URL 做 SSRF 校验；本地记住是显式 opt-in。
- **失败模式**：JSON 截断自动重试、模型不可用、URL 抓取失败、非交互审批超时。

更完整的技术取舍见 [DECISIONS.md](DECISIONS.md)。
