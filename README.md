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
- **PDF**：pdf.js（浏览器本地解析，自托管 worker）
- **后端**：Python 3.12、FastAPI、SSE、uv
- **Agent**：LangGraph（StateGraph、interrupt、checkpointer）
- **存储**：SQLite（runs 表 + LangGraph checkpoint）
- **模型**：任意 Anthropic 兼容网关；默认 `deepseek-v4.1-flash`
- **评测**：golden JD + 关键词覆盖 / 高风险问题 / 延迟阈值

## 快速开始

### 1. 启动后端

```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000
```

或从仓库根目录：`./scripts/dev.sh backend`。

> `uv run uvicorn app.main:app ...` 必须在 `backend/` 下执行；在仓库根目录直接运行会报
> `Failed to spawn: uvicorn`，因为根目录没有后端项目对应的 uv 环境。

### 2. 启动前端

```bash
cd frontend
pnpm install
pnpm dev
```

或 `./scripts/dev.sh frontend`。打开 <http://localhost:3000>。

### 3. 首次配置模型（只需一次）

页面右上角「模型设置」：

- 填写 Base URL、API Key、Model，点「保存」；
- 浏览器用 Web Crypto 生成**不可导出**的 AES-GCM 密钥，把配置加密后写入 IndexedDB；
- 刷新、重启后自动解密，**不需要再次输入**；
- 后端不保存任何模型配置，不依赖 `.env` 或项目文件；生产用户不需要接触服务器文件；
- 配置只存在当前浏览器/设备；清除站点数据或换浏览器需要重新填写；
- 公共电脑可取消「保存到本机安全存储」，仅本次会话使用。

### 4. 添加本机简历（只需一次）

页面左侧「本机简历」→ 添加 / 编辑：

- 粘贴 Markdown，或导入 `.md` / `.txt` / `.pdf`；
- PDF 由 pdf.js 在浏览器本地解析：按版面重建标题、公司、日期和 bullet，合并折行，去掉重复页眉页脚与页码，并修正 PDF 常见的汉字兼容字形；
- 解析后可点「重新格式化」，把旧提取或粘贴的文本整理成 Markdown；
- 扫描件（没有文本层）仍需先 OCR，解析器会明确提示；
- 与模型 Key 一样用 Web Crypto 加密存入 IndexedDB；
- 刷新、重启后自动解密，不需要再次输入；
- 运行时后端只接收你本次请求里的简历做切块检索，**不会读取服务器简历文件**；
- 相关片段会发送给你配置的模型 API；运行状态会保留被选中的证据片段，用于审批 / 修订。

保存后选一个样例 JD →「开始生成」，约 30 秒后停在审批卡片。

CLI / 评测仍可把简历放到 `backend/data/resume.md`（gitignored），Web 路径不需要它。

### 5. Docker

```bash
docker compose up --build
```

打开页面后在「模型设置」里填写即可；Docker 不需要模型相关的环境变量。

### 6. CLI / 评测（可选）

评测脚本只在命令行读取号池变量，不读取项目文件，也不影响 Web 用户：

```bash
cd backend
ANTHROPIC_BASE_URL=... ANTHROPIC_AUTH_TOKEN=... uv run python evals/run_eval.py
```

CLI / 评测从 `backend/data/resume.md` 读取简历（默认路径，gitignored）；Web 用户不需要这个文件。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/meta` | 当前模型与服务端默认值（不含密钥） |
| `GET` | `/api/samples` | 内置样例 JD |
| `POST` | `/api/llm/test` | 用当前 Base URL / Key / Model 发一次最小请求，测试连通性 |
| `POST` | `/api/runs/stream` | 创建 run；body 含 `jd_text`/`resume_text`/`llm`，SSE 返回节点事件直到 `awaiting_approval` |
| `POST` | `/api/runs/{id}/approve` | `{decision: "approve"\|"revise", notes}`，恢复 checkpoint |
| `GET` | `/api/runs/{id}` | run 状态、审批载荷、产物 |
| `GET` | `/api/runs` | 最近运行 |

SSE 事件：`run_started`、`node`、`awaiting_approval`、`done`、`error`。

## 截图

| 首页 | 模型设置 | 本机简历 |
|---|---|---|
| ![首页](docs/home.png) | ![模型设置](docs/settings.png) | ![本机简历](docs/resume.png) |

| 审批 | 产出 |
|---|---|
| ![审批](docs/approval.png) | ![产出](docs/result.png) |

## 导出

产出区提供：

| 操作 | 结果 |
|---|---|
| 复制 | 当前标签内容 |
| 下载 .md | 当前标签（完整简历 / 定制要点 / 求职信 / 分析报告） |
| 打印 / 存为 PDF | 打开浏览器打印对话框；在「完整简历」标签会先自动缩小字号适配一页 A4 |
| 完整包 .md | 完整简历 + 定制要点 + 求职信 + Gap 分析 + 评审报告 |

完整简历由浏览器把**原简历 + 定制摘要/要点**做确定性整合：按 evidence 出处替换原简历对应 bullet，
只把能安全定位的要点放回原简历；其余要点保留在「定制要点」标签，不强行插入。公司、日期、项目与教育保持原样，
不重写原经历。打印结果是文本型 PDF，适合 ATS；内容过多时会自动缩小字号适配一页。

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

最近一次结果（2026-12-09，`deepseek-v4.1-flash`，thinking 关闭）：

| case | 关键词覆盖 | 自检分 | high issues | 耗时 |
|---|---:|---:|---:|---:|
| agent-engineer | 100% | 76 | 1 | 24.8s |
| ai-native-fullstack | 100% | 78 | 0 | 26.3s |
| frontend-platform | 100% | 78 | 1 | 27.4s |

## 测试

```bash
cd backend && uv run pytest        # 检索、stub 存储、JSON 解析、SSRF 防护
cd frontend && pnpm build          # TypeScript + 生产构建
cd frontend && pnpm e2e            # 需要前后端都在运行；测 PDF 解析、vault 持久化与完整简历导出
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
│   ├── data/               # 样例 JD；可选本地 resume.md（CLI/评测，gitignored）
│   ├── evals/              # golden set + runner
│   └── tests/
├── frontend/
│   ├── src/app/page.tsx    # 单页工作台
│   ├── src/app/api/backend/[...path]/route.ts  # 流式反向代理
│   ├── src/lib/secure-store.ts  # Web Crypto + IndexedDB 加密保管
│   ├── src/lib/pdf.ts           # pdf.js 本地抽取 PDF 文本
│   └── scripts/e2e-smoke.mjs
├── docs/                   # 截图
├── DECISIONS.md
└── docker-compose.yml
```

## 安全与隐私

- **本机加密保管**：AES-GCM 加密，密钥由浏览器生成且不可导出；密文与密钥都在 IndexedDB，明文只在内存中出现。
- **服务端不存储密钥**：Key 随本次请求发送，不写 runs 表、不写 LangGraph checkpoint、不写日志；错误信息会脱敏。
- **简历也是本机保管**：简历加密存在同一浏览器 vault；运行时随请求发送，服务端不再读取 `backend/data/resume.md`。被选中的证据片段会进入运行状态（用于审批/修订），并作为 `sources` 随产物保存，供浏览器把 bullet 放回原简历；完整简历本身不存服务端。
- **PDF 在浏览器本地解析**：pdf.js worker 由项目自托管，CSP 只允许同源 worker；PDF 文件不上传，提取出的文本由用户检查后再保存。解析会重建标题/公司/日期/bullet、合并折行并修正兼容字形；扫描件仍需 OCR。
- **不是零风险**：同源 XSS 仍可让浏览器代为解密；页面通过 CSP 限制外部脚本，部署必须使用 HTTPS、避免引入第三方脚本。
- **清除入口**：模型设置里有「清除本机保存」；清除站点数据也会一并删除。
- **Base URL 防护**：只允许 https 公网地址；私有 / 回环 / 保留地址会被拒绝。本地网关调试需显式设置 `APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS=true`。
- **JD 抓取防护**：同样拒绝内网地址，并限制响应 2MB。
- **部署建议**：HTTPS；反向代理不要记录请求体；公开部署建议加访问码、限流和预算上限。
- 仓库不包含模型配置或简历；本地 SQLite 数据库在 `.gitignore` 中。

服务端行为开关（通过 shell 环境变量设置，不是模型配置，Web 用户无需接触）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `APPLYPILOT_AUTO_REVISE` | `false` | 自检后是否自动重写一次 |
| `APPLYPILOT_DISABLE_THINKING` | `true` | 关闭 reasoning block，降低延迟 |
| `APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS` | `false` | 是否允许 http://localhost 等本地模型网关 |

## 已知限制 / 下一步

- 每个浏览器一份本机简历；多版本 / 跨设备简历选择是下一步。
- 扫描件 / 纯图片 PDF 无法提取文本，需要先 OCR；复杂多栏版式可能丢失部分阅读顺序，保存前需要人工检查。
- 检索是关键词 + 字符 bigram，没有 embedding；对长尾同义词弱。
- 没有鉴权与多租户；SQLite 单实例。
- 加密保管按浏览器/设备生效，不支持跨设备同步；清除站点数据会丢失配置与简历。跨设备需要账号体系 + 服务端加密 vault。
- 运行 checkpoint 可能保留被选中的证据片段（审批/修订需要），完整简历不进入 checkpoint。
- 完整简历只整合能定位到原条目的定制要点；其余见「定制要点」。内容过长时打印会自动缩小字号（样例约 0.88），暂无 DOCX 导出。
- JD URL 抓取有 SSRF 黑名单，但没有域名白名单；对动态渲染页面无效。
- 号池模型的可用性和延迟会变化；`APPLYPILOT_DISABLE_THINKING=true` 显著降低延迟。
- 默认关闭自动修订（`APPLYPILOT_AUTO_REVISE=false`）；人工点「让 Agent 修改」时再重写。

## 面试可以怎么讲

- **为什么用 LangGraph**：需要状态、条件边、可恢复的 HITL，而不是一个 while 循环。
- **HITL 怎么实现**：`interrupt()` 保存 checkpoint，`Command(resume=...)` 从断点继续；同一 thread_id。
- **怎么防编造**：证据先检索再写作，每条 bullet 带 evidence id，critic 独立评分。
- **怎么评测**：golden JD、关键词覆盖、高风险问题、延迟；回归失败直接非 0 退出。
- **怎么控成本/延迟**：关闭 thinking、限制输出长度、默认跳过自动修订、按节点拆分调用。
- **BYOK 的边界**：Key 加密存在浏览器，服务端只在请求内使用、不落库；Base URL 做 SSRF 校验；跨设备需要账号体系。
- **失败模式**：JSON 截断自动重试、模型不可用、URL 抓取失败、非交互审批超时。

更完整的技术取舍见 [DECISIONS.md](DECISIONS.md)。
