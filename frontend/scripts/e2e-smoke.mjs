/**
 * UI smoke test: sample JD -> agent run -> approval -> exported artifacts.
 * Requires the Next dev server and FastAPI backend to be running.
 * Uses the locally installed Google Chrome via puppeteer-core.
 */
import puppeteer from "puppeteer-core";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const APP_URL = process.env.APP_URL ?? "http://localhost:3000/";
const TEST_KEY = process.env.APPLYPILOT_TEST_API_KEY ?? "";
const TEST_BASE =
  process.env.APPLYPILOT_TEST_BASE_URL ?? "https://api.khala.online";
const TEST_MODEL =
  process.env.APPLYPILOT_TEST_MODEL ?? "deepseek-v4.1-flash";
const RESUME_URL = new URL("../../backend/data/resume.md", import.meta.url);
const PDF_FIXTURE = fileURLToPath(
  new URL("./fixtures/sample-resume.pdf", import.meta.url),
);
const DOWNLOAD_DIR = "/tmp/applypilot-downloads";
rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
mkdirSync(DOWNLOAD_DIR, { recursive: true });
let RESUME_TEXT = "";
try {
  RESUME_TEXT = readFileSync(RESUME_URL, "utf8");
} catch {
  // handled below with a clear error
}
if (!RESUME_TEXT.trim()) {
  throw new Error("backend/data/resume.md is required for the e2e smoke test");
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox"],
  defaultViewport: { width: 1440, height: 1100, deviceScaleFactor: 1 },
});

try {
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log("CONSOLE ERROR:", msg.text());
  });
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err.message));

  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const settingsOpened = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      /模型设置|服务器默认 Key|我的 Key|配置模型/.test(item.textContent ?? ""),
    );
    button?.click();
    return Boolean(button);
  });
  console.log("settings opened:", settingsOpened);
  await page.waitForFunction(
    () => document.body.innerText.includes("API Base URL"),
    { timeout: 10_000, polling: 200 },
  );
  await page.screenshot({ path: "/tmp/applypilot-settings.png", fullPage: false });

  if (TEST_KEY) {
    for (const [selector, value] of [
      ["#llm-base", TEST_BASE],
      ["#llm-key", TEST_KEY],
      ["#llm-model", TEST_MODEL],
    ]) {
      await page.$eval(
        selector,
        (element, nextValue) => {
          const prototype =
            element instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(
            prototype,
            "value",
          )?.set;
          setter?.call(element, nextValue);
          element.dispatchEvent(new Event("input", { bubbles: true }));
        },
        value,
      );
    }
    await page.evaluate(() => {
      const button = document.querySelector(
        'form button[type="submit"]',
      );
      button?.click();
    });
    await page.waitForFunction(
      () => !document.body.innerText.includes("API Base URL"),
      { timeout: 15_000, polling: 200 },
    );
    console.log("credentials saved to vault: true");

    await page.reload({ waitUntil: "domcontentloaded" });
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const headerHasVault = await page.evaluate(() =>
      document.body.innerText.includes("本机已加密保存"),
    );
    console.log("vault survives reload:", headerHasVault);

    await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find((item) =>
        /本机已加密保存|本次会话 Key|服务器默认 Key|配置模型/.test(
          item.textContent ?? "",
        ),
      );
      button?.click();
    });
    await page.waitForFunction(
      () => Boolean(document.querySelector("#llm-key")),
      { timeout: 10_000, polling: 200 },
    );
    const keyLength = await page.evaluate(
      () => document.querySelector("#llm-key")?.value?.length ?? 0,
    );
    console.log("decrypted key length matches:", keyLength === TEST_KEY.length);
  }

  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "取消",
    );
    button?.click();
  });
  await new Promise((resolve) => setTimeout(resolve, 300));

  const resumeOpened = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      /添加本机简历|本机简历已加载|本次会话简历/.test(item.textContent ?? ""),
    );
    button?.click();
    return Boolean(button);
  });
  console.log("resume modal opened:", resumeOpened);
  await page.waitForFunction(
    () => Boolean(document.querySelector("#resume-text")),
    { timeout: 10_000, polling: 200 },
  );
  await page.screenshot({ path: "/tmp/applypilot-resume.png", fullPage: false });

  const pdfInput = await page.$('input[type="file"]');
  if (!pdfInput) throw new Error("resume file input not found");
  await pdfInput.uploadFile(PDF_FIXTURE);
  await page.waitForFunction(
    () =>
      (document.querySelector("#resume-text")?.value ?? "").includes(
        "PDF Test Resume",
      ),
    { timeout: 30_000, polling: 300 },
  );
  console.log("pdf parsed in browser: true");

  await page.$eval(
    "#resume-text",
    (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    RESUME_TEXT,
  );
  await page.evaluate(() => {
    document
      .querySelector("#resume-text")
      ?.closest("form")
      ?.querySelector('button[type="submit"]')
      ?.click();
  });
  await page.waitForFunction(() => !document.querySelector("#resume-text"), {
    timeout: 15_000,
    polling: 200,
  });
  console.log("resume saved to vault: true");

  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise((resolve) => setTimeout(resolve, 1800));
  const resumeHeader = await page.evaluate(() =>
    document.body.innerText.includes("本机简历已加载"),
  );
  console.log("resume survives reload:", resumeHeader);
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((item) => /本机简历已加载|本次会话简历|添加本机简历/.test(item.textContent ?? ""))
      ?.click();
  });
  await page.waitForFunction(
    () => Boolean(document.querySelector("#resume-text")),
    { timeout: 10_000, polling: 200 },
  );
  const resumeLength = await page.evaluate(
    () => document.querySelector("#resume-text")?.value?.length ?? 0,
  );
  console.log(
    "decrypted resume length matches:",
    resumeLength === RESUME_TEXT.trim().length,
  );
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent?.trim() === "取消")
      ?.click();
  });
  await new Promise((resolve) => setTimeout(resolve, 300));

  const picked = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("AI Agent 工程师"),
    );
    button?.click();
    return Boolean(button);
  });
  console.log("sample picked:", picked);

  const started = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("开始生成"),
    );
    button?.click();
    return Boolean(button);
  });
  console.log("started:", started);

  await page.waitForFunction(
    () => document.body.innerText.includes("等待你的审批"),
    { timeout: 240_000, polling: 1000 },
  );
  console.log("approval reached");
  await page.screenshot({ path: "/tmp/applypilot-approval.png", fullPage: true });

  const approved = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("通过并导出"),
    );
    button?.click();
    return Boolean(button);
  });
  console.log("approved:", approved);

  await page.waitForFunction(
    () =>
      document.body.innerText.includes("完整简历") &&
      document.body.innerText.includes("复制"),
    { timeout: 120_000, polling: 1000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 1200));
  console.log("result reached");
  await page.screenshot({ path: "/tmp/applypilot-result.png", fullPage: true });

  const cdp = await page.createCDPSession();
  await cdp.send("Page.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: DOWNLOAD_DIR,
  });

  const waitForDownload = async (suffix) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const files = readdirSync(DOWNLOAD_DIR).filter((file) =>
        file.endsWith(suffix),
      );
      if (files.length > 0) return join(DOWNLOAD_DIR, files[0]);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`download ${suffix} did not appear`);
  };

  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent?.trim() === "下载 .md")
      ?.click();
  });
  const latest = await (
    await fetch("http://127.0.0.1:8000/api/runs?limit=1")
  ).json();
  const summary = latest?.runs?.[0]?.artifacts?.summary ?? "";
  const markdownPath = await waitForDownload(".md");
  const markdown = readFileSync(markdownPath, "utf8");
  console.log(
    "full resume export:",
    markdown.includes("工作经历") &&
      markdown.includes("教育") &&
      (summary ? markdown.includes(summary.slice(0, 12)) : true) &&
      !markdown.includes("与岗位对齐的要点"),
    "| bytes:",
    markdown.length,
  );

  rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent?.trim() === "完整包 .md")
      ?.click();
  });
  const packagePath = await waitForDownload(".md");
  const packageText = readFileSync(packagePath, "utf8");
  console.log(
    "package export:",
    packageText.includes("## 完整简历") &&
      packageText.includes("## 求职信") &&
      packageText.includes("## Gap 分析"),
  );
} finally {
  await browser.close();
}
