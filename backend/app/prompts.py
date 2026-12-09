from __future__ import annotations

import json
from typing import Any

ANALYST_SYSTEM = """你是一名资深技术招聘分析师，擅长把 JD 拆成可验证的招聘信号。
只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。"""

WRITER_SYSTEM = """你是一名技术简历编辑，服务于 3-5 年经验的全栈 / AI 应用工程师。
硬性规则：
1. 只能使用提供的简历证据（evidence）里的事实，不得编造公司、指标、技术或职责。
2. 每条 bullet 必须引用至少一个 evidence id；没有证据的要求不要硬写。
3. 中文，动词开头，动作 → 范围/技术 → 结果；避免“负责了很多”“参与了各种”这类空话。
4. 不复述 JD 原句，用候选人的真实经历回应 JD。
只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。"""

CRITIC_SYSTEM = """你是一名严格的技术简历评审，专职挑错。
检查四件事：事实是否有 evidence 支撑、JD 关键词覆盖、量化与动词强度、长度与语气。
只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。"""


def analyze_prompt(jd_text: str) -> str:
    return f"""分析下面这份 JD，输出 JSON：
{{
  "company": "公司名，未知填空字符串",
  "role": "岗位名",
  "seniority": "级别/年限",
  "location": "地点，未知填空字符串",
  "summary": "一句话概括这个岗位真正在找什么",
  "must_have": ["硬性要求，短句"],
  "nice_to_have": ["加分项，短句"],
  "keywords": ["ATS 关键词：具体技术、框架、能力，20 个以内"],
  "responsibilities": ["核心职责，短句"],
  "risks": ["候选人可能被质疑的点"]
}}

JD：
---
{jd_text}
---"""


def match_prompt(analysis: dict[str, Any], evidence: str) -> str:
    return f"""下面是 JD 分析与候选人的简历证据。做匹配分析，输出 JSON：
{{
  "matched": [{{"requirement": "JD 要求", "evidence_ids": ["E01"], "note": "一句话说明如何满足"}}],
  "gaps": [{{"requirement": "未覆盖或偏弱的要求", "severity": "high|medium|low", "note": "如何弥补或如实淡化"}}],
  "angle": "一句话定位：用候选人哪段经历回应这个岗位"
}}
只能引用下面出现过的 evidence id，不要虚构 id。
matched 最多 5 条，gaps 最多 5 条，每条 note 不超过 30 字。

JD 分析：
{json.dumps(analysis, ensure_ascii=False, indent=2)}

简历证据：
---
{evidence}
---"""


def draft_prompt(
    analysis: dict[str, Any],
    gap: dict[str, Any],
    evidence: str,
    resume_text: str,
) -> str:
    return f"""基于 JD 分析、匹配结果、完整原简历和证据，写一份针对该岗位的定制材料，输出 JSON：
{{
  "headline": "一句话个人定位，不超过 40 字",
  "summary": "2-3 句摘要，突出最相关的 2 段经历，不超过 120 字",
  "bullets": [
    {{"text": "简历 bullet，动作 → 范围/技术 → 结果，不超过 90 字", "evidence_ids": ["E01"]}}
  ],
  "cover_letter": "中文求职信正文，120-160 字，具体、不空泛",
  "keywords_used": ["实际写进材料里的 JD 关键词"],
  "full_resume": "完整的一页简历 Markdown"
}}
要求：
- 生成 5-6 条 bullets，优先项目经历，其次工作经历。
- 每条 bullet 至少一个 evidence id；只使用证据中的事实和数字。
- 不要输出 Markdown 符号。
- 整份材料控制在 500 字以内，优先保留最强证据。
- full_resume 必须是完整简历：姓名、联系方式、求职定位/摘要、技能（如有）、工作经历、项目、教育。
- full_resume 保留原简历里的所有公司、日期、项目与教育信息；可按 JD 调整摘要与要点措辞，
  但不得新增事实，也不要删掉关键经历；不要包含 evidence id。
- 不要新增原简历没有的技能栏目、语言能力、证书、荣誉或工具；原简历没有技能栏时，不要创建技能栏。
  技能/技术名词只能来自原简历正文，不要根据 JD 外推“了解/熟悉”某项技术。
- full_resume 只输出 Markdown 文本（可用 #/##/-/**），不要代码块；目标一页 A4，总字数不超过 1500 字，
  优先保留与 JD 最相关的项目细节，弱相关内容可以压缩，但公司和日期必须保留。

JD 分析：
{json.dumps(analysis, ensure_ascii=False, indent=2)}

匹配结果：
{json.dumps(gap, ensure_ascii=False, indent=2)}

完整原简历：
---
{resume_text}
---

简历证据：
---
{evidence}
---"""


def critique_prompt(draft: dict[str, Any], evidence: str, resume_text: str) -> str:
    return f"""评审下面这份定制材料，输出 JSON：
{{
  "score": 0,
  "keyword_coverage": 0,
  "issues": [
    {{"type": "unsupported_claim|missing_keyword|weak_metric|length|tone", "severity": "high|medium|low", "message": "问题", "fix": "具体怎么改"}}
  ],
  "verdict": "approve|revise"
}}
评分标准：
- 事实有证据支撑、无明显编造：40 分
- JD 关键词覆盖：25 分
- bullet 量化与动词强度：20 分
- 长度、可读性、语气：15 分
只要存在 high severity 的编造或无依据指标，verdict 必须是 revise。
issues 最多 6 条，每条 fix 不超过 40 字。
同时检查 full_resume：是否包含姓名/联系方式/工作经历/项目/教育，是否只使用原简历事实，
以及是否可能超过一页；把问题写进 issues。
如果 full_resume 新增了原简历没有的技能、工具、语言、公司、项目或指标，记为 high unsupported_claim。

材料：
{json.dumps(draft, ensure_ascii=False, indent=2)}

完整原简历（用于核对）：
---
{resume_text}
---

允许引用的证据：
---
{evidence}
---"""


def revise_prompt(
    draft: dict[str, Any],
    critique: dict[str, Any],
    evidence: str,
    resume_text: str,
    notes: str = "",
) -> str:
    human = f"\n人工修改意见：{notes}\n" if notes else ""
    return f"""根据评审意见修改材料，输出与原文相同结构的 JSON：
{{
  "headline": "",
  "summary": "",
  "bullets": [{{"text": "", "evidence_ids": []}}],
  "cover_letter": "",
  "keywords_used": [],
  "full_resume": "完整的一页简历 Markdown"
}}
保留有证据支撑的好内容，逐条修复 issues；不得新增无证据事实。
full_resume 必须保留原简历的公司、日期、项目和教育，仍以 A4 一页为目标。{human}

原稿：
{json.dumps(draft, ensure_ascii=False, indent=2)}

评审意见：
{json.dumps(critique, ensure_ascii=False, indent=2)}

完整原简历：
---
{resume_text}
---

允许引用的证据：
---
{evidence}
---"""
