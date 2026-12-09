# ApplyPilot 技术决策

记录为什么这样搭，以及在什么条件下应该推翻。

## 1. 用 LangGraph，而不是自己写 while 循环

**决定**：`StateGraph` + 条件边 + `interrupt` + checkpointer。

**原因**：
- 流程需要暂停在一个节点等人工审批，并在几秒/几天后从断点恢复；
- 每一步的状态要能持久化、可回放、可调试；
- 条件边让“自检不通过 → 重写”和“人工要求修改 → 重写”共享同一条路径。

**替代方案**：手写 async 状态机 + 自己的 session 表。可控，但中断恢复、状态快照、流式事件都要自己实现，且很难在面试中讲清楚边界。

**何时重估**：流程简化为 2 个固定步骤时，LangGraph 是过度设计。

## 2. HITL 用 `interrupt()`，而不是前端弹窗后重新跑一遍

**决定**：`approval` 节点里 `interrupt(payload)`，前端通过 SSE 收到 `awaiting_approval`，审批后用 `Command(resume=...)` 恢复同一 `thread_id`。

**原因**：重跑会重复消耗模型调用，而且无法保证两次结果一致；checkpoint 让“审批”只是恢复，不是重做。

**代价**：checkpointer 必须可靠；当前用 SQLite 文件，单机可用。

## 3. SQLite 作为 checkpoint 与 runs 存储

**决定**：`AsyncSqliteSaver` 存图状态，另用一张 `runs` 表存列表与产物。

**原因**：本地项目零依赖启动，演示和面试都方便；WAL 足够支撑单人使用。

**何时重估**：多实例部署、并发写、需要审计时，迁移到 Postgres（LangGraph 有 Postgres checkpointer）。

## 4. 关键词检索，而不是 embedding / 向量库

**决定**：把简历按标题与 bullet 切块，用 JD 关键词做短语匹配 + 字符 bigram / 三元组重叠排序。

**原因**：
- 零额外基础设施，结果可解释、可复现；
- 对中文技术名词与英文框架名（TypeScript、Fastify、SQLite）效果足够；
- 评测时能明确知道“为什么这块被选中”。

**代价**：同义词（“冷启动” vs “首屏性能”）召回弱。

**下一步**：增加 embedding 召回 + 关键词召回混合，并用评测集比较 recall@k，而不是直接替换。

## 5. 主流程用结构化 JSON，而不是让模型自由调用工具

**决定**：每个节点要求返回固定 JSON；`LLM.tool_loop` 保留原生 tool_use 能力，但主图不依赖它。

**原因**：
- 号池网关对 `tool_choice` 的强制模式支持不稳定；自动模式可用，但会让流程分支不可预测；
- 结构化输出更容易校验、截断重试、写进评测；
- 面试中可以把“工具调用”讲清楚，同时展示对确定性的取舍。

**已验证**：`deepseek-v4.1-flash` 支持 Anthropic 风格的 `tool_use`（自动选择），保留在 `llm.py` 供研究类步骤使用。

## 6. SSE + Next.js 服务端代理

**决定**：浏览器只请求同源的 `/api/backend/*`，Next route handler 转发到 FastAPI，并原样透传 `text/event-stream`。

**原因**：避免 CORS；部署时前端只需一个 `BACKEND_URL`；流式响应不被缓冲。

**代价**：多一跳；代理必须设置 `cache-control: no-cache, no-transform` 与 `x-accel-buffering: no`。

## 7. 适配 Anthropic 兼容网关的坑

- `anthropic>=2.18` 的 `messages.create()` 不再接受顶层 `temperature`，通过 `extra_body` 透传；
- 号池模型默认输出 thinking block，显著增加延迟；结构化任务关闭 thinking 后，单次从 ~114s 降到 ~10s 量级；
- 模型名必须与账号组匹配；当前账号组只有 `deepseek-v4.1-flash` 可用，其他型号返回 404。

这些都在 `Settings` 里做成开关，而不是硬编码。

## 8. 默认关闭自动修订

**决定**：`APPLYPILOT_AUTO_REVISE=false`。自检后直接进入人工审批；人可以选择“让 Agent 修改”。

**原因**：自动修订会多一次完整的写作调用，把一次运行从 ~30s 拉长到 ~3–5 分钟；而人工审批本来就能提供更具体的修改意见。

**代价**：没有人工时，低分草稿不会被自动修复。评测脚本通过自动审批仍能覆盖完整路径。

## 9. 评测指标

**决定**：3 份 golden JD；指标为关键词覆盖、high severity issues、端到端耗时；失败时退出码非 0。

**为什么不用 LLM-as-judge 作为唯一指标**：critic 本身就在流程里，再用同类模型打分容易同源偏差。关键词覆盖是可复现的硬指标；critic 只作为辅助信号。

**为什么关键词只取简历里存在的词**：避免评测奖励“把 JD 原词硬塞进简历”的编造行为。

**下一步**：加入人工标注的“可接受/不可接受”样本，计算 precision；接入 CI。

## 10. 产物范围

**决定**：输出定制 headline、摘要、5–6 条 bullet、求职信、gap 分析与评审报告（Markdown）。

**不做的**：不自动重排整份一页简历、不生成 PDF/DOCX。

**原因**：先验证“证据约束 + 自检 + 审批”这条链路；模板渲染和 ATS 排版是独立问题，容易把项目拖成排版工程。

**下一步**：接一个 HTML 模板（已有单页简历模板），用同一份 evidence 约束生成完整简历并导出 PDF。

## 11. 安全边界

- **SSRF**：JD URL 只允许 http/https，解析 DNS 后拒绝私有/回环/保留地址，响应限制 2MB。
- **工具执行**：模型不能调用任意函数或 shell；主流程的工具是确定性的 Python 检索。
- **Prompt injection**：JD 是不可信输入；它只能影响“分析/写作”文本，不能改变工具权限。产物仍需人审批。
- **隐私**：`backend/data/resume.md` 在 `.gitignore` 中；数据库与 checkpoint 文件也不提交。
- **密钥**：不写入仓库或任何项目配置文件；Web 路径使用浏览器加密保管。CLI/评测可在 shell 里临时注入环境变量。
- **BYOK**：前端加密保存 Key；后端只在本次请求使用，不落库、不写日志，错误信息脱敏。
- **浏览器保管**：Web Crypto AES-GCM + 不可导出 CryptoKey，密文存 IndexedDB；CSP 限制外部脚本。
- **简历**：与凭据同一 vault；通过请求传给后端，服务端不读简历文件；完整简历不进入 checkpoint。
- **Base URL**：用户可改网关地址，因此对 Base URL 做 SSRF 校验（仅 https 公网；本地网关需显式开启）。

## 12. 前端选择

- Next.js 16 App Router + React 19：与目标岗位的“AI-native 全栈”叙事一致，也能直接部署到 Vercel/Cloudflare。
- Tailwind 4：快速做出接近产品的界面，不引入组件库。
- 单页工作台：左侧输入与轨迹，右侧审批与产物；不引入路由，减少演示路径。

**何时重估**：需要历史对比、多人协作时，再加路由与鉴权。


## 13. 模型配置只存在浏览器（加密 vault）

**决定**：首次填写后，前端用 Web Crypto 生成**不可导出**的 AES-GCM 密钥，把 `base_url` / `api_key` / `model` 加密写入 IndexedDB；刷新或重启后自动解密。服务端不保存模型配置，不依赖 `.env` 或项目文件；Run / Approve 请求携带配置，后端只在本次请求内构造 LLM。

**原因**：
- 公开部署不能把号池 Key 写进服务器配置，否则任何访客都能消耗额度；
- 需求是“只输一次、长期使用”，同时生产用户无法接触服务器文件；
- 服务端加密 vault 需要一个独立的主密钥（env/KMS），在没有账号体系时复杂度高；浏览器 vault 不需要服务端 secret。

**安全属性**：
- 静态时只存在密文；CryptoKey 不可导出，JS 无法直接读取原始密钥字节；
- 明文只在需要发请求时短暂出现在内存；
- 后端不落库、不写日志，错误信息脱敏；
- CSP 限制外部脚本，降低 XSS 面；部署必须 HTTPS。

**代价 / 限制**：
- 同源 XSS 仍可调用 Web Crypto 代为解密，这是浏览器 vault 的边界；
- 按浏览器/设备保存；清除站点数据或换浏览器会丢失；跨设备需要账号体系；
- 不支持服务端集中吊销；只能在本机清除。

**何时重估**：引入账号体系后，改为服务端 KMS 加密的 per-user vault，支持跨设备、吊销与预算控制；浏览器 vault 可作为离线/匿名模式保留。


## 14. 简历由用户携带，服务端不读简历文件

**决定**：`POST /api/runs/stream` 必须携带 `resume_text`；LangGraph 通过 `config.configurable.resume_text` 把它传给 `match` 节点，而不是放进 `AgentState`。后端启动不再要求 `backend/data/resume.md`，也不读取它；该文件只供 CLI / 评测使用。

**原因**：
- 生产用户无法接触服务器文件，每个用户需要自己的简历；
- 与模型 Key 使用同一套浏览器加密 vault，只填一次；
- 简历不进入 checkpointer，减少服务端留存；完整简历不写 runs 表、不写日志。

**代价**：
- 每次 run 请求体携带简历（当前上限 200KB）；
- 被选中的 evidence 片段会进入状态与 checkpoint（审批 / 修订需要），因此不是“零留存”；
- 浏览器/设备绑定，跨设备需要账号体系；
- 后端仍是单机 SQLite，多用户隔离尚未实现。

**何时重估**：引入账号与多简历版本后，增加服务端 per-user 加密简历库、选择器和过期清理；届时可把 `resume_text` 改为引用 ID。


## 15. PDF 在浏览器本地解析

**决定**：使用 `pdfjs-dist` 在浏览器里抽取文本，worker 由项目从 `node_modules` 复制到 `public/` 自托管；PDF 文件不上传，解析结果进入用户可编辑的文本框，再由用户确认后加密保存。

**原因**：
- 与“简历只属于用户浏览器”的边界一致，服务端不接触原始 PDF；
- 避免服务端上传、存储与清理 PDF 的复杂度；
- 用 CSP 限制 worker 来源，减少外部脚本面。

**代价**：
- 前端多一个约 1.2MB 的 worker 依赖；
- 扫描件 / 图片型 PDF 没有文本层，解析会失败，必须提示 OCR；
- 复杂多栏排版会丢失部分阅读顺序，用户需要在保存前检查。

**何时重估**：如果产品必须支持扫描件，可增加浏览器端 WASM OCR，或显式引入服务端解析；后者需要先定义上传、留存与删除策略。
