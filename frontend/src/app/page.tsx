"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { downloadText, printMarkdown, printResumeOnePage } from "@/lib/export";
import { extractPdfText, formatResumeText } from "@/lib/pdf";
import { integrateResume } from "@/lib/resume";
import {
  clearCredentials,
  clearResume,
  loadCredentials,
  loadResume,
  migrateLegacyCredentials,
  saveCredentials,
  saveResume,
} from "@/lib/secure-store";

type DraftBullet = {
  text: string;
  evidence_ids: string[];
  sources?: { id?: string; section?: string; text: string }[];
};
type Draft = {
  headline: string;
  summary: string;
  bullets: DraftBullet[];
  cover_letter: string;
  keywords_used: string[];
  full_resume?: string;
};
type CritiqueIssue = {
  type: string;
  severity: string;
  message: string;
  fix: string;
};
type Critique = {
  score: number;
  keyword_coverage: number;
  issues: CritiqueIssue[];
  verdict: string;
};
type Approval = {
  draft: Draft;
  critique: Critique;
  gap?: unknown;
  revision_count: number;
};
type Artifacts = {
  tailored_resume: string;
  full_resume?: string; // older runs
  headline?: string;
  summary?: string;
  bullets?: DraftBullet[];
  cover_letter: string;
  gap_analysis: string;
  critique: string;
  analysis?: { role?: string; company?: string; keywords?: string[] };
  revision_count: number;
  generated_at: string;
};
type Usage = { input_tokens: number; output_tokens: number };
type RunRecord = {
  id: string;
  created_at: string;
  status: string;
  model: string;
  jd_text: string;
  jd_url: string;
  approval?: Approval;
  artifacts?: Artifacts;
  usage?: Usage;
  error?: string;
};
type Sample = { name: string; text: string };
type Meta = {
  model: string;
  base_url: string;
  server_llm_configured: boolean;
  server_defaults: { base_url: string; model: string };
};

type StoredLLM = { base_url: string; api_key: string; model: string };

type StepStatus = "pending" | "running" | "done" | "error";
type Phase = "idle" | "running" | "awaiting" | "done" | "error";

const PIPELINE = [
  { key: "ingest", label: "读取 JD", hint: "文本或链接" },
  { key: "analyze", label: "拆解岗位", hint: "要求 / 关键词" },
  { key: "match", label: "匹配素材", hint: "证据检索" },
  { key: "draft", label: "生成材料", hint: "简历要点 + 求职信" },
  { key: "critique", label: "自检评分", hint: "事实 / 关键词 / 量化" },
  { key: "revise", label: "修订", hint: "按反馈重写" },
  { key: "approval", label: "人工审批", hint: "你来做最终决定" },
  { key: "finalize", label: "导出", hint: "保存产物" },
];

const SAMPLE_LABELS: Record<string, string> = {
  "agent-engineer": "AI Agent 工程师",
  "ai-native-fullstack": "AI Native 全栈",
  "frontend-platform": "资深前端",
};

const TABS = [
  { key: "full", label: "完整简历" },
  { key: "resume", label: "定制要点" },
  { key: "cover", label: "求职信" },
  { key: "gap", label: "Gap 分析" },
  { key: "critique", label: "评审报告" },
];

function initialSteps(): Record<string, StepStatus> {
  return Object.fromEntries(PIPELINE.map((step) => [step.key, "pending"]));
}

function timeAgo(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "";
  const diff = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function statusTone(status: string): string {
  switch (status) {
    case "completed":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "awaiting_approval":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "failed":
      return "bg-rose-50 text-rose-700 border-rose-200";
    default:
      return "bg-sky-50 text-sky-700 border-sky-200";
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "已完成";
    case "awaiting_approval":
      return "待审批";
    case "failed":
      return "失败";
    default:
      return "运行中";
  }
}

export default function Home() {
  const [jd, setJd] = useState("");
  const [jdUrl, setJdUrl] = useState("");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [activeSample, setActiveSample] = useState<string | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [llmBase, setLlmBase] = useState("");
  const [llmKey, setLlmKey] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [vaultSaved, setVaultSaved] = useState(false);
  const [resumeText, setResumeText] = useState("");
  const [resumeLoaded, setResumeLoaded] = useState(false);
  const [resumeSaved, setResumeSaved] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [steps, setSteps] = useState<Record<string, StepStatus>>(initialSteps);
  const [runId, setRunId] = useState<string | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [artifacts, setArtifacts] = useState<Artifacts | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState("");
  const [tab, setTab] = useState("full");
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const runIdRef = useRef<string | null>(null);
  const streamRef = useRef<AbortController | null>(null);

  const busy = phase === "running";

  const refreshRuns = useCallback(async () => {
    try {
      const response = await fetch("/api/backend/runs?limit=8", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as { runs: RunRecord[] };
      setRuns(data.runs ?? []);
    } catch {
      /* history is best-effort */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const legacy = await migrateLegacyCredentials();
        const credentials = legacy ?? (await loadCredentials());
        if (!cancelled && credentials) {
          setLlmBase(credentials.base_url || "");
          setLlmKey(credentials.api_key);
          setLlmModel(credentials.model || "");
          setVaultSaved(true);
        }
        const savedResume = await loadResume();
        if (!cancelled && savedResume) {
          setResumeText(savedResume);
          setResumeLoaded(true);
          setResumeSaved(true);
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    fetch("/api/backend/meta", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: Meta) => {
        setMeta(data);
        setLlmBase((current) => current || data.server_defaults.base_url);
        setLlmModel((current) => current || data.server_defaults.model);
      })
      .catch(() => undefined);
    fetch("/api/backend/samples", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { samples: Sample[] }) => setSamples(data.samples ?? []))
      .catch(() => undefined);
    const timer = window.setTimeout(() => void refreshRuns(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshRuns]);

  const markNode = useCallback((node: string) => {
    setSteps((previous) => {
      const next = { ...previous, [node]: "done" as StepStatus };
      const index = PIPELINE.findIndex((step) => step.key === node);
      const following = PIPELINE[index + 1];
      if (following && following.key !== "revise") {
        next[following.key] = "running";
      }
      return next;
    });
  }, []);

  const handleEvent = useCallback(
    (event: string, data: Record<string, unknown>) => {
      if (event === "run_started") {
        const id = String(data.run_id ?? "");
        runIdRef.current = id;
        setRunId(id);
        setPhase("running");
        setSteps({ ...initialSteps(), ingest: "running" });
      } else if (event === "node") {
        const node = String(data.node ?? "");
        if (node) markNode(node);
        if (node === "revise") setApproval(null);
      } else if (event === "awaiting_approval") {
        runIdRef.current = String(data.run_id ?? runIdRef.current ?? "");
        setRunId(runIdRef.current);
        setApproval({
          draft: data.draft as Draft,
          critique: data.critique as Critique,
          gap: data.gap,
          revision_count: Number(data.revision_count ?? 0),
        });
        setPhase("awaiting");
        setSteps((previous) => ({ ...previous, approval: "running" }));
        refreshRuns();
      } else if (event === "done") {
        setArtifacts(data.artifacts as Artifacts);
        setUsage((data.usage as Usage) ?? null);
        setApproval(null);
        setPhase("done");
        setSteps((previous) => ({ ...previous, approval: "done", finalize: "done" }));
        refreshRuns();
      } else if (event === "error") {
        setError(String(data.message ?? "运行失败"));
        setPhase("error");
        refreshRuns();
      }
    },
    [markNode, refreshRuns],
  );

  const consume = useCallback(
    async (path: string, body: unknown) => {
      streamRef.current?.abort();
      const controller = new AbortController();
      streamRef.current = controller;
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || `HTTP ${response.status}`);
      }
      if (!response.body) throw new Error("浏览器不支持流式响应");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let event = "message";
          const dataLines: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length) {
            try {
              handleEvent(event, JSON.parse(dataLines.join("\n")));
            } catch {
              /* ignore malformed frame */
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    },
    [handleEvent],
  );

  function llmPayload() {
    return {
      base_url: llmBase.trim(),
      api_key: llmKey.trim(),
      model: llmModel.trim(),
    };
  }

  function applyResume(text: string, saved: boolean) {
    const cleaned = text.trim();
    setResumeText(cleaned);
    setResumeLoaded(Boolean(cleaned));
    setResumeSaved(saved && Boolean(cleaned));
  }

  async function clearLocalResume() {
    await clearResume();
    setResumeText("");
    setResumeLoaded(false);
    setResumeSaved(false);
  }

  function applySettings(values: StoredLLM, saved: boolean) {
    setLlmBase(values.base_url.trim());
    setLlmKey(values.api_key.trim());
    setLlmModel(values.model.trim());
    setVaultSaved(saved);
  }

  async function startRun() {
    if (!jd.trim() && !jdUrl.trim()) {
      setError("请粘贴 JD 文本，或填写一个 JD 链接。");
      return;
    }
    if (!resumeText.trim()) {
      setError("请先添加本机简历（加密保存在浏览器，不写入服务器文件）。");
      setResumeOpen(true);
      return;
    }
    setError("");
    setApproval(null);
    setArtifacts(null);
    setUsage(null);
    setNotes("");
    setTab("full");
    setPhase("running");
    setSteps({ ...initialSteps(), ingest: "running" });
    try {
      await consume("/api/backend/runs/stream", {
        jd_text: jd,
        jd_url: jdUrl,
        resume_text: resumeText,
        llm: llmPayload(),
      });
    } catch (caught) {
      if ((caught as Error).name !== "AbortError") {
        const message = (caught as Error).message;
        setError(message);
        setPhase("error");
        if (message.includes("API Key") || message.includes("Base URL")) {
          setSettingsOpen(true);
        }
      }
    }
    refreshRuns();
  }

  async function decide(decision: "approve" | "revise") {
    const id = runIdRef.current;
    if (!id) return;
    setError("");
    setPhase("running");
    setSteps((previous) => ({
      ...previous,
      approval: "done",
      finalize: decision === "approve" ? "running" : "pending",
      revise: decision === "revise" ? "running" : previous.revise,
    }));
    try {
      await consume(`/api/backend/runs/${id}/approve`, {
        decision,
        notes,
        llm: llmPayload(),
      });
      setNotes("");
    } catch (caught) {
      if ((caught as Error).name !== "AbortError") {
        const message = (caught as Error).message;
        setError(message);
        setPhase("error");
        if (message.includes("API Key") || message.includes("Base URL")) {
          setSettingsOpen(true);
        }
      }
    }
    refreshRuns();
  }

  async function openRun(id: string) {
    streamRef.current?.abort();
    try {
      const response = await fetch(`/api/backend/runs/${id}`, { cache: "no-store" });
      if (!response.ok) return;
      const run = (await response.json()) as RunRecord;
      runIdRef.current = run.id;
      setRunId(run.id);
      setJd(run.jd_text ?? "");
      setJdUrl(run.jd_url ?? "");
      setActiveSample(null);
      setApproval(run.approval ?? null);
      setArtifacts(run.artifacts ?? null);
      setUsage(run.usage ?? null);
      setError(run.error ?? "");
      if (run.status === "awaiting_approval") {
        setPhase("awaiting");
        setSteps({ ...initialSteps(), approval: "running" });
      } else if (run.status === "completed") {
        setPhase("done");
        setSteps(Object.fromEntries(PIPELINE.map((step) => [step.key, "done"])));
      } else if (run.status === "failed") {
        setPhase("error");
      } else {
        setPhase("idle");
      }
    } catch {
      /* ignore */
    }
  }

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard can be unavailable */
    }
  }

  function chooseSample(sample: Sample) {
    setJd(sample.text);
    setActiveSample(sample.name);
    setJdUrl("");
    setError("");
  }

  const fullResume = artifacts
    ? integrateResume(resumeText, {
        headline: artifacts.headline,
        summary: artifacts.summary,
        bullets: artifacts.bullets,
      }) ||
      artifacts.full_resume ||
      artifacts.tailored_resume ||
      ""
    : "";

  const approvalFullResume = approval
    ? integrateResume(resumeText, {
        headline: approval.draft.headline,
        summary: approval.draft.summary,
        bullets: approval.draft.bullets,
      }) ||
      approval.draft.full_resume ||
      ""
    : "";

  const activeText = tab === "full" ? fullResume
    : tab === "resume" ? artifacts?.tailored_resume
    : tab === "cover" ? artifacts?.cover_letter
    : tab === "gap" ? artifacts?.gap_analysis
    : artifacts?.critique;

  const tabLabel = TABS.find((item) => item.key === tab)?.label ?? "artifact";

  function exportBase() {
    return `applypilot-${runId ?? "draft"}`;
  }

  function downloadActive() {
    if (!activeText) return;
    downloadText(`${exportBase()}-${tab}.md`, activeText);
  }

  function printActive() {
    if (!activeText) return;
    if (tab === "full") {
      printResumeOnePage("ApplyPilot · 完整简历", activeText);
    } else {
      printMarkdown(`ApplyPilot · ${tabLabel}`, activeText);
    }
  }

  function downloadPackage() {
    if (!artifacts) return;
    const packageMd = [
      "# ApplyPilot 申请包",
      "",
      `> 生成时间：${
        artifacts.generated_at
          ? new Date(artifacts.generated_at).toLocaleString("zh-CN")
          : ""
      }`,
      "",
      "## 完整简历",
      fullResume,
      "",
      "## 定制简历要点",
      artifacts.tailored_resume,
      "",
      "## 求职信",
      artifacts.cover_letter,
      "",
      "## Gap 分析",
      artifacts.gap_analysis,
      "",
      "## 评审报告",
      artifacts.critique,
    ].join("\n");
    downloadText(`${exportBase()}-package.md`, packageMd);
  }

  return (
    <div className="min-h-screen bg-[#f4f5f7] text-slate-900">
      <div className="mx-auto flex min-h-screen max-w-[1500px] flex-col px-4 py-5 sm:px-6 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-[#0e5c5c] text-white shadow-sm">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M21 3 3 10.5l6.2 2.3L21 3Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="m9.2 12.8 9.3-7.9-5.4 11.6-1 4.5-2.9-8.2Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight">ApplyPilot</h1>
                <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-500">
                  human-in-the-loop
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                把一份 JD 变成有证据支撑的简历要点与求职信
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 font-mono text-slate-600">
              {llmModel || meta?.server_defaults.model || meta?.model || "loading model"}
            </span>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition ${
                llmKey
                  ? "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                  : meta?.server_llm_configured
                    ? "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                    : "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100"
              }`}
            >
              <GearIcon />
              {vaultSaved
                ? "本机已加密保存"
                : llmKey
                  ? "本次会话 Key"
                  : meta?.server_llm_configured
                    ? "服务器默认 Key"
                    : "配置模型"}
            </button>
            <button
              type="button"
              onClick={() => setResumeOpen(true)}
              title="加密保存在本机；运行时会把相关片段发送给你配置的模型 API"
              className={`rounded-full border px-2.5 py-1 font-medium transition ${
                resumeSaved
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  : resumeLoaded
                    ? "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                    : "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100"
              }`}
            >
              {resumeSaved
                ? "本机简历已加载"
                : resumeLoaded
                  ? "本次会话简历"
                  : "添加本机简历"}
            </button>
          </div>
        </header>

        {meta && !meta.server_llm_configured && !llmKey ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] text-amber-800">
            <span>当前没有可用的模型 Key，填写后才能运行 Agent。</span>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-[11px] font-medium text-white transition hover:bg-amber-950"
            >
              打开模型设置
            </button>
          </div>
        ) : null}

        <div className="mt-5 grid flex-1 gap-5 lg:grid-cols-[370px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-4">
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">目标 JD</h2>
                <span className="text-[11px] text-slate-400">Step 1</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {samples.map((sample) => (
                  <button
                    key={sample.name}
                    type="button"
                    onClick={() => chooseSample(sample)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
                      activeSample === sample.name
                        ? "border-[#0e5c5c] bg-[#0e5c5c] text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                    }`}
                  >
                    {SAMPLE_LABELS[sample.name] ?? sample.name}
                  </button>
                ))}
              </div>
              <label className="mt-3 block text-[11px] font-medium text-slate-500" htmlFor="jd">
                JD 文本
              </label>
              <textarea
                id="jd"
                value={jd}
                onChange={(event) => {
                  setJd(event.target.value);
                  setActiveSample(null);
                }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void startRun();
                  }
                }}
                placeholder="粘贴岗位描述，或点上方样例快速体验…"
                className="mt-1.5 h-56 w-full resize-y rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[13px] leading-6 text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
              />
              <label className="mt-2 block text-[11px] font-medium text-slate-500" htmlFor="jd-url">
                JD 链接（可选，无文本时抓取）
              </label>
              <input
                id="jd-url"
                value={jdUrl}
                onChange={(event) => setJdUrl(event.target.value)}
                placeholder="https://..."
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:ring-2 focus:ring-[#0e5c5c]/10"
              />
              {error ? (
                <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] leading-5 text-rose-700">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                onClick={() => void startRun()}
                disabled={busy}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-[#0e5c5c] px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-[#0b4c4c] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <>
                    <Spinner />
                    Agent 运行中…
                  </>
                ) : (
                  <>
                    开始生成
                    <span className="text-white/60">⌘↵</span>
                  </>
                )}
              </button>
              <p className="mt-2 text-center text-[10px] text-slate-400">
                简历来源：
                {resumeSaved
                  ? "本机加密保存"
                  : resumeLoaded
                    ? "本次会话"
                    : "尚未添加"}
              </p>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">本机简历</h2>
                <button
                  type="button"
                  onClick={() => setResumeOpen(true)}
                  className="text-[11px] text-slate-400 transition hover:text-slate-700"
                >
                  {resumeText ? "编辑" : "添加"}
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-5 text-slate-500">
                {resumeSaved
                  ? `已加密保存在本机 · ${resumeText.length.toLocaleString()} 字`
                  : resumeLoaded
                    ? `仅本次会话 · ${resumeText.length.toLocaleString()} 字`
                    : "粘贴或导入 Markdown / PDF；只在运行时发送相关片段，不写入服务器文件。"}
              </p>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">运行轨迹</h2>
                <PhaseBadge phase={phase} />
              </div>
              <ol className="mt-3 space-y-0">
                {PIPELINE.filter((step) => step.key !== "revise" || steps.revise !== "pending").map(
                  (step) => {
                    const status = steps[step.key] ?? "pending";
                    return (
                      <li key={step.key} className="relative flex gap-3 pb-3 last:pb-0">
                        <span className="relative flex w-4 justify-center">
                          {step.key !== "finalize" ? (
                            <span className="absolute top-4 h-full w-px bg-slate-200" />
                          ) : null}
                          <StepDot status={status} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={`text-[12px] font-medium ${
                                status === "pending" ? "text-slate-400" : "text-slate-800"
                              }`}
                            >
                              {step.label}
                            </span>
                            <span className="text-[10px] text-slate-400">{step.hint}</span>
                          </div>
                        </div>
                      </li>
                    );
                  },
                )}
              </ol>
              {usage ? (
                <div className="mt-3 flex gap-1.5 border-t border-slate-100 pt-3 text-[10px] text-slate-500">
                  <span className="rounded bg-slate-50 px-1.5 py-0.5">
                    in {usage.input_tokens.toLocaleString()}
                  </span>
                  <span className="rounded bg-slate-50 px-1.5 py-0.5">
                    out {usage.output_tokens.toLocaleString()}
                  </span>
                  <span className="rounded bg-slate-50 px-1.5 py-0.5">
                    {artifacts?.revision_count ?? 0} 次修订
                  </span>
                </div>
              ) : null}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">最近运行</h2>
                <button
                  type="button"
                  onClick={() => void refreshRuns()}
                  className="text-[11px] text-slate-400 transition hover:text-slate-700"
                >
                  刷新
                </button>
              </div>
              <div className="mt-2 divide-y divide-slate-100">
                {runs.length === 0 ? (
                  <p className="py-3 text-[11px] text-slate-400">还没有运行记录。</p>
                ) : (
                  runs.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => void openRun(run.id)}
                      className={`flex w-full items-center justify-between gap-2 py-2 text-left transition hover:opacity-70 ${
                        run.id === runId ? "opacity-100" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[12px] font-medium text-slate-700">
                          {run.artifacts?.analysis?.role || deriveTitle(run.jd_text)}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          {timeAgo(run.created_at)} · {run.id}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${statusTone(
                          run.status,
                        )}`}
                      >
                        {statusLabel(run.status)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </section>
          </aside>

          <section className="flex min-w-0 flex-col gap-4">
            {phase === "awaiting" && approval ? (
              <ApprovalCard
                approval={approval}
                fullResume={approvalFullResume}
                notes={notes}
                onNotes={setNotes}
                onApprove={() => void decide("approve")}
                onRevise={() => void decide("revise")}
                busy={busy}
              />
            ) : null}

            {artifacts ? (
              <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                  <div>
                    <h2 className="text-sm font-semibold">产出</h2>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {artifacts.generated_at
                        ? new Date(artifacts.generated_at).toLocaleString("zh-CN")
                        : ""}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    {TABS.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setTab(item.key)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                          tab === item.key
                            ? "bg-slate-900 text-white"
                            : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="px-5 py-5">
                  <div className="mb-4 flex flex-wrap items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copy(activeText ?? "", tab)}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
                    >
                      {copied === tab ? "已复制" : "复制"}
                    </button>
                    <button
                      type="button"
                      onClick={downloadActive}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
                    >
                      下载 .md
                    </button>
                    <button
                      type="button"
                      onClick={printActive}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
                    >
                      打印 / 存为 PDF
                    </button>
                    <button
                      type="button"
                      onClick={downloadPackage}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
                    >
                      完整包 .md
                    </button>
                  </div>
                  <p className="-mt-2 mb-3 text-right text-[10px] text-slate-400">
                    完整简历 = 原简历 + 可定位到原条目的定制要点；其余要点保留在「定制要点」。打印时自动适配一页 A4。PDF 通过浏览器打印保存，文本可选中。
                  </p>
                  <Markdown>{activeText ?? ""}</Markdown>
                </div>
              </section>
            ) : phase === "awaiting" ? null : (
              <EmptyState phase={phase} />
            )}
          </section>
        </div>
      </div>

      {resumeOpen ? (
        <ResumeModal
          initialText={resumeText}
          initialSaved={resumeSaved}
          onClose={() => setResumeOpen(false)}
          onSave={(text, saved) => {
            applyResume(text, saved);
            setResumeOpen(false);
          }}
          onClear={() => void clearLocalResume()}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsModal
          initialBase={llmBase}
          initialKey={llmKey}
          initialModel={llmModel}
          initialSaved={vaultSaved}
          serverConfigured={Boolean(meta?.server_llm_configured)}
          onClose={() => setSettingsOpen(false)}
          onSave={(values, saved) => {
            applySettings(values, saved);
            setSettingsOpen(false);
          }}
          onClear={() => setVaultSaved(false)}
        />
      ) : null}
    </div>
  );
}

function deriveTitle(jd: string): string {
  const first = jd.split("\n").find((line) => line.trim().length > 0) ?? "未命名 JD";
  return first.replace(/^#+\s*/, "").slice(0, 40);
}

function StepDot({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <span className="relative z-10 mt-1 grid h-4 w-4 place-items-center rounded-full bg-[#0e5c5c] text-white">
        <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.5 6.2 5 8.5l4.5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className="relative z-10 mt-1 grid h-4 w-4 place-items-center rounded-full border-2 border-[#0e5c5c] bg-white">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#0e5c5c]" />
      </span>
    );
  }
  if (status === "error") {
    return <span className="relative z-10 mt-1 h-4 w-4 rounded-full border-2 border-rose-400 bg-rose-50" />;
  }
  return <span className="relative z-10 mt-1 h-4 w-4 rounded-full border border-slate-300 bg-white" />;
}

function PhaseBadge({ phase }: { phase: Phase }) {
  const map: Record<Phase, { label: string; className: string }> = {
    idle: { label: "待开始", className: "bg-slate-50 text-slate-500 border-slate-200" },
    running: { label: "运行中", className: "bg-sky-50 text-sky-700 border-sky-200" },
    awaiting: { label: "待审批", className: "bg-amber-50 text-amber-700 border-amber-200" },
    done: { label: "已完成", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
    error: { label: "失败", className: "bg-rose-50 text-rose-700 border-rose-200" },
  };
  const item = map[phase];
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${item.className}`}>
      {item.label}
    </span>
  );
}

function Spinner() {
  return (
    <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function SeverityPill({ severity }: { severity: string }) {
  const tone =
    severity === "high"
      ? "bg-rose-50 text-rose-700 border-rose-200"
      : severity === "low"
        ? "bg-slate-50 text-slate-500 border-slate-200"
        : "bg-amber-50 text-amber-700 border-amber-200";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide ${tone}`}>
      {severity}
    </span>
  );
}

function ApprovalCard({
  approval,
  fullResume,
  notes,
  onNotes,
  onApprove,
  onRevise,
  busy,
}: {
  approval: Approval;
  fullResume: string;
  notes: string;
  onNotes: (value: string) => void;
  onApprove: () => void;
  onRevise: () => void;
  busy: boolean;
}) {
  const { critique, draft } = approval;
  const issues = critique.issues.slice(0, 3);
  return (
    <section className="overflow-hidden rounded-xl border border-amber-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-100 bg-amber-50/70 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="grid h-6 w-6 place-items-center rounded-full bg-amber-400/20 text-amber-700">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 8v5m0 3h.01M10.3 3.9 2.5 17.4A1.8 1.8 0 0 0 4 20h16a1.8 1.8 0 0 0 1.5-2.6L13.7 3.9a1.95 1.95 0 0 0-3.4 0Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <h2 className="text-sm font-semibold text-amber-900">等待你的审批</h2>
          <span className="text-[11px] text-amber-700/70">
            自检 {critique.score}/100 · 关键词覆盖 {critique.keyword_coverage}%
          </span>
        </div>
        <span className="rounded-full border border-amber-200 bg-white px-2 py-0.5 text-[10px] text-amber-700">
          {approval.revision_count} 次修订
        </span>
      </div>
      <div className="grid gap-4 p-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">草稿预览</h3>
          <p className="mt-2 text-[13px] font-medium text-slate-900">{draft.headline || "（无标题）"}</p>
          <p className="mt-1 text-[12px] leading-5 text-slate-600">{draft.summary}</p>
          <ul className="mt-2 space-y-1.5">
            {draft.bullets.slice(0, 3).map((bullet, index) => (
              <li key={index} className="flex gap-2 text-[12px] leading-5 text-slate-700">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#0e5c5c]" />
                <span>{bullet.text}</span>
              </li>
            ))}
          </ul>
          {draft.bullets.length > 3 ? (
            <p className="mt-2 text-[11px] text-slate-400">还有 {draft.bullets.length - 3} 条，通过后可查看完整版。</p>
          ) : null}
        </div>
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">自检问题</h3>
          <div className="mt-2 space-y-2">
            {issues.length === 0 ? (
              <p className="text-[12px] text-slate-500">没有发现明显问题，可以直接通过。</p>
            ) : (
              issues.map((issue, index) => (
                <div key={index} className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <SeverityPill severity={issue.severity} />
                    <span className="text-[10px] text-slate-400">{issue.type}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-slate-700">{issue.message}</p>
                  <p className="mt-1 text-[10px] leading-4 text-slate-500">修复：{issue.fix}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
      {fullResume ? (
        <details className="mx-4 mb-3 rounded-lg border border-slate-200 bg-slate-50/60">
          <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-slate-600">
            查看完整简历预览（原简历 + 定制要点，导出时适配一页 A4）
          </summary>
          <div className="max-h-80 overflow-y-auto border-t border-slate-200 bg-white px-4 py-3">
            <Markdown>{fullResume}</Markdown>
          </div>
        </details>
      ) : null}
      <div className="border-t border-slate-100 p-4">
        <label htmlFor="notes" className="text-[11px] font-medium text-slate-500">
          修改意见（可选，让 Agent 按你的要求重写）
        </label>
        <textarea
          id="notes"
          value={notes}
          onChange={(event) => onNotes(event.target.value)}
          placeholder="例如：更突出 Agent 编排与评测经验，删掉与岗位无关的广告接入…"
          className="mt-1.5 h-16 w-full resize-y rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-[12px] leading-5 outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
        />
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onRevise}
            disabled={busy}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[12px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
          >
            让 Agent 修改
          </button>
          <button
            type="button"
            onClick={onApprove}
            disabled={busy}
            className="rounded-lg bg-[#0e5c5c] px-3.5 py-2 text-[12px] font-medium text-white shadow-sm transition hover:bg-[#0b4c4c] disabled:opacity-50"
          >
            通过并导出
          </button>
        </div>
      </div>
    </section>
  );
}

function GearIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.12.4.4.74.77.95.27.16.58.24.9.24H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.81Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ResumeModal({
  initialText,
  initialSaved,
  onClose,
  onSave,
  onClear,
}: {
  initialText: string;
  initialSaved: boolean;
  onClose: () => void;
  onSave: (text: string, saved: boolean) => void;
  onClear: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [saved, setSaved] = useState(initialSaved);
  const [saveToVault, setSaveToVault] = useState(true);
  const [saving, setSaving] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (file.size > (isPdf ? 10_000_000 : 200_000)) {
      setError(
        isPdf
          ? "PDF 超过 10MB，请上传精简后的简历版本。"
          : "文本文件超过 200KB，请精简后再导入。",
      );
      return;
    }

    if (isPdf) setParsing(true);
    setError("");
    setNotice("");
    try {
      const content = isPdf ? await extractPdfText(file) : await file.text();
      if (content.length > 200_000) {
        throw new Error("提取出的文本超过 200,000 字，请精简后再导入。");
      }
      setText(content);
      setSaved(false);
      setNotice(
        isPdf
          ? `已从 PDF 提取 ${content.length.toLocaleString()} 字，请检查排版后保存。`
          : "",
      );
    } catch (caught) {
      setError(`读取文件失败：${(caught as Error).message}`);
    } finally {
      setParsing(false);
    }
  }

  async function handleSave() {
    if (!text.trim()) {
      setError("简历不能为空。");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (saveToVault) {
        await saveResume(text);
      } else {
        await clearResume();
      }
      onSave(text, saveToVault);
    } catch (caught) {
      setError(`保存到本机失败：${(caught as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    try {
      await clearResume();
      setText("");
      setSaved(false);
      setSaveToVault(false);
      onClear();
      setError("");
      setNotice("已清除本机保存。");
    } catch (caught) {
      setError(`清除失败：${(caught as Error).message}`);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="resume-modal-title"
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="resume-modal-title" className="text-sm font-semibold">
              本机简历
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              加密保存在浏览器；运行时不写入服务器文件。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
        >
          <div>
            <label htmlFor="resume-text" className="text-[11px] font-medium text-slate-500">
              简历内容（Markdown / 纯文本）
            </label>
            <textarea
              id="resume-text"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setSaved(false);
                setError("");
                setNotice("");
              }}
              placeholder={"# 姓名\n**岗位 · 年限**\n\n## 工作经历\n- ..."}
              spellCheck={false}
              className="mt-1 h-64 w-full resize-y rounded-lg border border-slate-200 bg-slate-50/60 p-3 font-mono text-[12px] leading-5 text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400">
              {text.length.toLocaleString()} 字 · 最大 200KB
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const formatted = formatResumeText(text);
                  if (!formatted) {
                    setError("没有可整理的内容。");
                    return;
                  }
                  setText(formatted);
                  setSaved(false);
                  setError("");
                  setNotice("已按标题、日期和要点重新整理格式，请检查。");
                }}
                disabled={!text.trim() || parsing}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              >
                重新格式化
              </button>
              <label
                className={`cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-medium text-slate-600 transition hover:bg-slate-50 ${
                  parsing ? "pointer-events-none opacity-60" : ""
                }`}
              >
                {parsing ? "解析中…" : "导入 .md / .txt / .pdf"}
                <input
                  type="file"
                  accept=".md,.txt,.pdf,text/markdown,text/plain,application/pdf"
                  className="hidden"
                  onChange={(event) => void handleFile(event)}
                />
              </label>
            </div>
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(event) => setSaveToVault(event.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[#0e5c5c]"
            />
            <span className="text-[11px] leading-4 text-slate-600">
              保存到本机安全存储（加密）
              <span className="block text-[10px] text-slate-400">
                与模型 Key 使用同一个浏览器 vault；公共电脑可取消，仅本次会话使用。
              </span>
            </span>
          </label>

          {saved ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-100 bg-emerald-50/60 px-3 py-2 text-[10px] text-emerald-700">
              <span>已加密保存在本机</span>
              <button
                type="button"
                onClick={() => void handleClear()}
                className="rounded border border-emerald-200 bg-white px-2 py-0.5 text-[10px] font-medium text-emerald-700 transition hover:bg-emerald-50"
              >
                清除
              </button>
            </div>
          ) : null}

          <p className="text-[10px] leading-4 text-slate-400">
            PDF 在浏览器本地解析，不会上传文件；扫描件需要先 OCR。运行时后端只接收提取后的文本，
            并检索与 JD 相关的片段发送给你配置的模型 API，不会写入服务器简历文件。
          </p>

          {notice ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] leading-4 text-emerald-700">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-4 text-rose-700">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || parsing}
              className="rounded-lg bg-[#0e5c5c] px-3 py-1.5 text-[11px] font-medium text-white shadow-sm transition hover:bg-[#0b4c4c] disabled:opacity-50"
            >
              {saving ? "保存中…" : parsing ? "解析中…" : "保存"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SettingsModal({
  initialBase,
  initialKey,
  initialModel,
  initialSaved,
  serverConfigured,
  onClose,
  onSave,
  onClear,
}: {
  initialBase: string;
  initialKey: string;
  initialModel: string;
  initialSaved: boolean;
  serverConfigured: boolean;
  onClose: () => void;
  onSave: (values: StoredLLM, saved: boolean) => void;
  onClear: () => void;
}) {
  const [base, setBase] = useState(initialBase);
  const [apiKey, setApiKey] = useState(initialKey);
  const [model, setModel] = useState(initialModel);
  const [saved, setSaved] = useState(initialSaved);
  const [saveToVault, setSaveToVault] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [error, setError] = useState("");

  function validate(): boolean {
    if (!base.trim() || !model.trim()) {
      setError("Base URL 和模型名称不能为空。");
      return false;
    }
    if (!apiKey.trim() && !serverConfigured) {
      setError("服务器没有默认 Key，请填写 API Key。");
      return false;
    }
    setError("");
    return true;
  }

  async function handleSave() {
    if (!validate()) return;
    setSaving(true);
    setError("");
    const values: StoredLLM = {
      base_url: base.trim(),
      api_key: apiKey.trim(),
      model: model.trim(),
    };
    try {
      if (saveToVault) {
        await saveCredentials(values);
      } else {
        await clearCredentials();
      }
      onSave(values, saveToVault);
    } catch (caught) {
      setError(`保存到本机失败：${(caught as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    try {
      await clearCredentials();
      setSaved(false);
      setSaveToVault(false);
      onClear();
      setTestResult({
        ok: true,
        message: "已清除本机保存；当前会话仍可用，刷新后需重新输入。",
      });
    } catch (caught) {
      setError(`清除失败：${(caught as Error).message}`);
    }
  }

  async function handleTest() {
    if (!validate()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const response = await fetch("/api/backend/llm/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          base_url: base.trim(),
          api_key: apiKey.trim(),
          model: model.trim(),
        }),
      });
      const data = (await response.json()) as {
        detail?: string;
        model?: string;
        latency_ms?: number;
      };
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      setTestResult({
        ok: true,
        message: `连接成功 · ${data.model} · ${data.latency_ms}ms`,
      });
    } catch (caught) {
      setTestResult({ ok: false, message: (caught as Error).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="llm-settings-title"
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="llm-settings-title" className="text-sm font-semibold">
              模型设置
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Key 只用于你的请求；后端不落库、不写日志。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="space-y-3 px-5 py-4"
        >
          <div>
            <label htmlFor="llm-base" className="text-[11px] font-medium text-slate-500">
              API Base URL
            </label>
            <input
              id="llm-base"
              value={base}
              onChange={(event) => {
                setBase(event.target.value);
                setTestResult(null);
              }}
              placeholder="https://api.khala.online"
              autoComplete="off"
              spellCheck={false}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-[12px] outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
            />
          </div>
          <div>
            <label htmlFor="llm-key" className="text-[11px] font-medium text-slate-500">
              API Key
            </label>
            <div className="relative mt-1">
              <input
                id="llm-key"
                type={showKey ? "text" : "password"}
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setTestResult(null);
                }}
                placeholder={serverConfigured ? "留空则使用服务器默认 Key" : "sk-..."}
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 pr-14 font-mono text-[12px] outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
              >
                {showKey ? "隐藏" : "显示"}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="llm-model" className="text-[11px] font-medium text-slate-500">
              Model
            </label>
            <input
              id="llm-model"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                setTestResult(null);
              }}
              placeholder="deepseek-v4.1-flash"
              autoComplete="off"
              spellCheck={false}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 font-mono text-[12px] outline-none transition placeholder:text-slate-400 focus:border-[#0e5c5c] focus:bg-white focus:ring-2 focus:ring-[#0e5c5c]/10"
            />
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(event) => setSaveToVault(event.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[#0e5c5c]"
            />
            <span className="text-[11px] leading-4 text-slate-600">
              保存到本机安全存储（加密）
              <span className="block text-[10px] text-slate-400">
                用浏览器生成的不可导出密钥加密；清除站点数据会丢失。公共电脑请勿保存。
              </span>
            </span>
          </label>

          {saved ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-100 bg-emerald-50/60 px-3 py-2 text-[10px] text-emerald-700">
              <span>已加密保存在本机</span>
              <button
                type="button"
                onClick={() => void handleClear()}
                className="rounded border border-emerald-200 bg-white px-2 py-0.5 text-[10px] font-medium text-emerald-700 transition hover:bg-emerald-50"
              >
                清除
              </button>
            </div>
          ) : null}

          <p className="text-[10px] leading-4 text-slate-400">
            {serverConfigured
              ? "服务器已配置默认 Key；这里的 Key 会覆盖它。"
              : "不需要配置后端的 .env：填写一次并保存到本机即可长期使用。"}
            留空时使用服务器默认配置。
          </p>

          {testResult ? (
            <p
              className={`rounded-lg border px-3 py-2 text-[11px] leading-4 ${
                testResult.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-rose-200 bg-rose-50 text-rose-700"
              }`}
            >
              {testResult.message}
            </p>
          ) : null}
          {error ? (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] leading-4 text-rose-700">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={testing}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              {testing ? <Spinner /> : null}
              测试连接
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[#0e5c5c] px-3 py-1.5 text-[11px] font-medium text-white shadow-sm transition hover:bg-[#0b4c4c] disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EmptyState({ phase }: { phase: Phase }) {
  return (
    <section className="flex min-h-[520px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/60 px-6 py-12 text-center">
      <div className="grid h-14 w-14 place-items-center rounded-2xl border border-slate-200 bg-white text-[#0e5c5c] shadow-sm">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9L20 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13Z" stroke="currentColor" strokeWidth="1.5" />
          <path d="M14 4v6h6M8 14h8M8 17h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
      <h2 className="mt-4 text-base font-semibold tracking-tight">
        {phase === "running" ? "Agent 正在工作…" : "从一份 JD 开始"}
      </h2>
      <p className="mt-1.5 max-w-sm text-[12px] leading-5 text-slate-500">
        左侧粘贴 JD，Agent 会检索你的简历素材、分析差距、生成定制要点，并在导出前把草稿交给你审批。
      </p>
      <div className="mt-6 grid w-full max-w-md gap-2 sm:grid-cols-3">
        {[
          ["检索", "只引用简历里的事实"],
          ["自检", "评分并指出无依据表述"],
          ["审批", "你决定最终版本"],
        ].map(([title, body]) => (
          <div key={title} className="rounded-lg border border-slate-200 bg-white p-3 text-left">
            <p className="text-[11px] font-semibold text-slate-800">{title}</p>
            <p className="mt-1 text-[10px] leading-4 text-slate-500">{body}</p>
          </div>
        ))}
      </div>
      {phase === "running" ? (
        <div className="mt-6 flex items-center gap-2 text-[11px] text-sky-600">
          <Spinner />
          正在调用模型并流式返回中间状态
        </div>
      ) : null}
    </section>
  );
}

function Markdown({ children }: { children: string }) {
  return (
    <div className="max-w-3xl text-[13px] leading-6 text-slate-700">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mb-2 text-xl font-semibold tracking-tight text-slate-900">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mb-2 mt-5 border-b border-slate-100 pb-1.5 text-[13px] font-semibold uppercase tracking-wide text-[#0e5c5c] first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mb-1 mt-4 text-[13px] font-semibold text-slate-900">{children}</h3>
          ),
          p: ({ children }) => <p className="my-2">{children}</p>,
          ul: ({ children }) => <ul className="my-2 space-y-1.5 pl-0">{children}</ul>,
          li: ({ children }) => (
            <li className="relative pl-4 before:absolute before:left-0 before:top-2.5 before:h-1 before:w-1 before:rounded-full before:bg-[#0e5c5c]">
              {children}
            </li>
          ),
          strong: ({ children }) => <strong className="font-semibold text-slate-900">{children}</strong>,
          em: ({ children }) => <em className="text-[11px] not-italic text-slate-400">{children}</em>,
          code: ({ children }) => (
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-700">
              {children}
            </code>
          ),
          a: ({ href, children }) => (
            <a href={href} className="text-[#0e5c5c] underline underline-offset-2" target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
          hr: () => <hr className="my-4 border-slate-100" />,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
