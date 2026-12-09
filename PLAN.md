   # ApplyPilot 14 天执行计划（3h/天）

      - 制定日期：2026-12-09
      - 目标周期：2026-12-09 → 2026-12-22
      - 目标岗位：AI Agent 工程师 / AI-native 全栈工程师
      - 目标：把 ApplyPilot 做到「可公网演示 + 可写进简历 + 能撑住面试深挖」

      ## 当前基线（已完成）

      - 仓库：https://github.com/SeanHooo/applypilot
      - 技术栈：Next.js 16 / React 19 / Tailwind 4 + FastAPI / Python 3.12 / LangGraph / SQLite
      - 流程：ingest → analyze → match → draft → critique → approval(interrupt) → finalize
      - 已完成：SSE 流式、HITL 审批、证据引用、自检评分、运行历史、SSRF 防护
      - 测试：13 个后端单测；前端 lint/build；Puppeteer UI e2e
      - 评测基线（3 份 JD，deepseek-v4.1-flash，thinking 关闭）：
        - agent-engineer：覆盖 83.3%，自检 88，high 0，26.1s
        - ai-native-fullstack：覆盖 100%，自检 72，high 1，27.6s
        - frontend-platform：覆盖 100%，自检 78，high 0，29.7s
      - 未完成：CI、单页 ATS PDF 导出、公网部署与护栏、10 份 JD 评测、demo 视频

      ## Definition of Done（14 天结束时必须全部满足）

      - [ ] GitHub Actions 在 push/PR 上跑通 pytest + ruff + pnpm build，README 有 badge
      - [ ] `GET /api/runs/{id}/resume.pdf` 输出单页 A4、文字可复制、单栏、ATS 友好
      - [ ] 公网可访问的 demo（访问码 + 限流 + 每日预算上限，或匿名 demo 模式）
      - [ ] 10 份真实 JD 的回归评测：关键词覆盖 ≥70%、high issues ≤2、p95 延迟 ≤60s
      - [ ] 每次运行有 trace：节点耗时、token、失败分类；结果可对比
      - [ ] 3 分钟 demo 视频 + README 架构图/指标/失败案例
      - [ ] 简历新增 ApplyPilot 项目 bullet，带真实指标
      - [ ] 2 次模拟面试，覆盖 10 个深挖问题

      ## 每日节奏（3h）

      - 1h 算法：LeetCode 高频，按周推进
      - 30min ML/LLM：embedding、RAG 评测、Agent 失败模式、prompt injection
      - 1.5h 项目：只做一个当天交付物，做完即停

      ## 第 1 周：形成可演示闭环

      ### Day 1（12-09）CI + 仓库卫生【P0】
      - [ ] `.github/workflows/ci.yml`：backend pytest + ruff；frontend pnpm install/build
      - [ ] README 加 CI badge、当前评测表
      - [ ] 确认 `.env`、`resume.md`、DB 文件未入库
      - 验收：push 后 Actions 全绿

      ### Day 2（12-10）PDF 导出 API【P0】
      - [ ] 复用现有 A4 单页模板，新增 `backend/app/pdf.py`
      - [ ] `GET /api/runs/{id}/resume.pdf`：从 artifacts 渲染，单栏、1 页
      - [ ] 首页/结果页加「下载 PDF」按钮
      - 验收：PDF 文字可复制、页数=1、无个人信息泄漏到日志

      ### Day 3（12-11）PDF 测试与兜底【P0】
      - [ ] 测试：产物缺失、超长内容、中文断行、1 页约束
      - [ ] 失败时返回可读错误，不让流式任务挂掉
      - [ ] 更新 README/截图
      - 验收：`uv run pytest` 覆盖 PDF 路径

      ### Day 4（12-12）公网部署 + 护栏【P0】
      - [ ] 前端 Vercel 或 Cloudflare Pages；后端 Fly.io / Render / Cloudflare
      - [ ] 访问码、每 IP 限流、并发上限、每日 token 预算
      - [ ] 匿名访客走 demo 模式（固定样例/缓存结果），登录用户才走真实模型
      - 验收：公网 URL 可打开；超限时返回明确提示；token 不出现在前端

      ### Day 5（12-13）评测扩到 10 份 JD【P1】
      - [ ] 新增 7 份真实 JD 到 `backend/data/jds/` 与 `evals/golden.jsonl`
      - [ ] 阈值：覆盖 ≥70%、high ≤2、p95 ≤60s

      ### Day 6（12-14）可观测性基础【P1】
      - [ ] 每个 run 记录：节点耗时、token、模型、失败分类
      - [ ] 前端展示 trace 摘要；GET run 返回 usage/latency
      - [ ] 成本估算（按 token 或网关账单）
      - 验收：能回答「这次为什么慢/贵」

      ### Day 7（12-15）缓冲 + 简历 bullet【P0】
      - [ ] 补完前 6 天未完成项
      - [ ] 写 2–3 条带指标的项目 bullet
      - [ ] 录 3 分钟 demo 初版
      - 验收：简历、README、demo 三处口径一致

      ## 第 2 周：只做一个深度升级

      在以下三项中只选一项，不并行：

      1. **评测/可观测性深化（推荐）**：trace 对比、失败分类、回归趋势、成本归因
      2. **模板系统**：多套简历模板 + 关键词密度检查 + DOCX
      3. **多简历源**：多版本选择、按岗位自动选素材、投递 tracker

      ### Day 8（12-16）深度升级：设计
      - [ ] 写一页设计：问题、方案、指标、风险
      - [ ] 确定验收指标（例如失败分类准确率、回归检出率）

      ### Day 9（12-17）深度升级：实现
      - [ ] 完成核心路径，不追求边角
      - [ ] 加测试与回归用例

      ### Day 10（12-18）深度升级：验证
      - [ ] 用 10 份 JD 对比升级前后
      - [ ] 记录数据；不达标则回滚或缩小范围

      ### Day 11（12-19）失败模式与安全
      - [ ] 超时、模型不可用、JSON 截断、抓取失败、审批超时
      - [ ] prompt injection 用例；工具/URL 边界复核
      - [ ] 失败时给出用户可读的下一步

      ### Day 12（12-20）发布与文档
      - [ ] README 定稿：架构、指标、限制、部署
      - [ ] demo 视频终版；公网版本回归
      - [ ] 版本 tag（如 `v0.2.0`）

      ### Day 13（12-21）模拟面试 1
      - [ ] 10 个深挖问题：LangGraph、HITL、评测、延迟、成本、安全、失败恢复
      - [ ] 记录卡壳点，当天补文档/代码

      ### Day 14（12-22）模拟面试 2 + 投递
      - [ ] 第二次模拟，确认能讲清 4 个失败故事
      - [ ] 简历、GitHub、demo 链接统一
      - [ ] 开始定向投递

      ## 算法与 ML 配比

      - 算法 60%（每天 1h）：
        - 第 1 周：数组、哈希、双指针、滑动窗口、栈/队列
        - 第 2 周：链表、树、图、基础 DP
      - ML 25%（每天 30min）：embedding/retrieval、evals、context engineering、Transformer 概览、工具调用
      - Agent 工程 15%：LangGraph 文档、Anthropic《Building effective agents》、OWASP LLM Top 10

## 明确不做（防范围膨胀）

- 多 Agent 群聊、微调、复杂权限、爬虫平台、移动端 App
- 花哨视觉改版；除 PDF 模板外不做设计系统
- 第 2 周不并行做三个深度升级

## 风险与对策

- 号池 token 公开暴露 → 访问码 + 限流 + 预算；匿名访客走 demo
- 模型可用性/延迟波动 → 默认关闭 thinking；保留降级模型配置
- 评测奖励编造 → 关键词只取简历真实存在的词；人工抽查
- 个人内容公开 → `.env`、`resume.md`、DB 已 gitignore；截图如需脱敏
- 时间被算法挤占 → 每天项目固定 1.5h，先交付再优化

## 面试问题清单

1. 为什么用 LangGraph 而不是 while 循环？
2. interrupt + checkpoint 如何恢复？thread_id 的作用？
3. 如何防止模型编造？evidence id 怎么约束？
4. 如何评测？为什么不用 LLM-as-judge 作为唯一指标？
5. 如何把一次运行从 3 分钟压到 30 秒？
6. 并发、限流、预算怎么设计？
7. prompt injection / SSRF 的边界在哪里？
8. 模型不可用/JSON 截断如何降级？
9. 这个项目最大的技术债是什么？下一步怎么还？
10. 如果用户量 ×100，哪里先坏？

## 常用命令

```bash
# 启动
./scripts/dev.sh backend
./scripts/dev.sh frontend

# 测试
cd backend && uv run pytest
cd frontend && pnpm lint && pnpm build
cd frontend && pnpm e2e

# 评测
cd backend && uv run python evals/run_eval.py

进度记录方式

- 每天结束勾选本文件对应项
- 在 commit message 里写 plan: day N <交付物>
- 每周日更新「当前基线」与指标表
