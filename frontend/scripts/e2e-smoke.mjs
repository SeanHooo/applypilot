/**
 * UI smoke test: sample JD -> agent run -> approval -> exported artifacts.
 * Requires the Next dev server and FastAPI backend to be running.
 * Uses the locally installed Google Chrome via puppeteer-core.
 */
import puppeteer from "puppeteer-core";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const URL = process.env.APP_URL ?? "http://localhost:3000/";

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

  await page.goto(URL, { waitUntil: "domcontentloaded" });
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
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "取消",
    );
    button?.click();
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
      document.body.innerText.includes("定制简历") &&
      document.body.innerText.includes("复制"),
    { timeout: 120_000, polling: 1000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 1200));
  console.log("result reached");
  await page.screenshot({ path: "/tmp/applypilot-result.png", fullPage: true });
} finally {
  await browser.close();
}
