const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function inlineMarkdown(value: string): string {
  return escapeHtml(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,;:!?])/g, "$1<em>$2</em>")
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,;:!?])/g, "$1<em>$2</em>");
}

/**
 * Small, safe Markdown renderer for the generated artifacts. Everything is
 * HTML-escaped first; only our own tags are emitted, so LLM output cannot
 * inject scripts into the print document.
 */
export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line === "---" || line === "***") {
      closeList();
      html.push("<hr>");
    } else if (line.startsWith("#### ")) {
      closeList();
      html.push(`<h4>${inlineMarkdown(line.slice(5))}</h4>`);
    } else if (line.startsWith("### ")) {
      closeList();
      html.push(`<h3>${inlineMarkdown(line.slice(4))}</h3>`);
    } else if (line.startsWith("## ")) {
      closeList();
      html.push(`<h2>${inlineMarkdown(line.slice(3))}</h2>`);
    } else if (line.startsWith("# ")) {
      closeList();
      html.push(`<h1>${inlineMarkdown(line.slice(2))}</h1>`);
    } else if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${inlineMarkdown(line.slice(2))}</li>`);
    } else {
      closeList();
      html.push(`<p>${inlineMarkdown(line)}</p>`);
    }
  }
  closeList();
  return html.join("\n");
}

const PRINT_CSS = `
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #1f2328;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC",
      "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
    font-size: 10.5pt;
    line-height: 1.55;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  h1 { margin: 0 0 4px; font-size: 20pt; line-height: 1.2; letter-spacing: .5px; }
  h2 {
    margin: 16px 0 8px;
    padding-bottom: 3px;
    border-bottom: 1px solid #e5e7eb;
    color: #0e5c5c;
    font-size: 11pt;
  }
  h3 { margin: 12px 0 4px; font-size: 10.5pt; }
  h4 { margin: 9px 0 3px; font-size: 10pt; break-after: avoid; }
  hr { border: 0; border-top: 1px solid #e5e7eb; margin: 10px 0; }
  p { margin: 6px 0; }
  ul { margin: 6px 0; padding-left: 1.2em; }
  li { margin: 3px 0; }
  strong { color: #111827; }
  em { color: #9ca3af; font-size: 8.5pt; font-style: normal; }
  code {
    padding: 0 3px;
    border-radius: 3px;
    background: #f3f4f6;
    font-family: "SF Mono", Menlo, Consolas, monospace;
    font-size: 9pt;
  }
  a { color: inherit; text-decoration: none; }
`;

export function buildPrintDocument(title: string, markdown: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>${markdownToHtml(markdown)}</body>
</html>`;
}

/** Open the browser print dialog (Save as PDF) without leaving the page. */
export function printMarkdown(title: string, markdown: string): void {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
  document.body.appendChild(iframe);
  const win = iframe.contentWindow;
  if (!win) {
    iframe.remove();
    return;
  }
  const doc = win.document;
  doc.open();
  doc.write(buildPrintDocument(title, markdown));
  doc.close();

  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      /* print can be blocked by the browser; the user can retry */
    }
    window.setTimeout(() => iframe.remove(), 1500);
  }, 250);
}

export function downloadText(
  filename: string,
  content: string,
  mime = "text/markdown;charset=utf-8",
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}


const RESUME_CSS = `
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    width: 210mm;
    min-height: 297mm;
    padding: 14mm 15mm;
    color: #1f2328;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC",
      "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
    font-size: calc(10pt * var(--fit, 1));
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  h1 {
    margin: 0 0 calc(2pt * var(--fit, 1));
    font-size: calc(19pt * var(--fit, 1));
    line-height: 1.2;
    letter-spacing: .4px;
  }
  h2 {
    margin: calc(8pt * var(--fit, 1)) 0 calc(3pt * var(--fit, 1));
    padding-bottom: 2px;
    border-bottom: 1px solid #e5e7eb;
    color: #0e5c5c;
    font-size: calc(10.5pt * var(--fit, 1));
    break-after: avoid;
  }
  h3 {
    margin: calc(5pt * var(--fit, 1)) 0 calc(2pt * var(--fit, 1));
    font-size: calc(10pt * var(--fit, 1));
    break-after: avoid;
  }
  h4 {
    margin: calc(4pt * var(--fit, 1)) 0 calc(1pt * var(--fit, 1));
    font-size: calc(9.5pt * var(--fit, 1));
    break-after: avoid;
  }
  hr { border: 0; border-top: 1px solid #e5e7eb; margin: calc(5pt * var(--fit, 1)) 0; }
  p { margin: calc(3pt * var(--fit, 1)) 0; }
  ul { margin: calc(2pt * var(--fit, 1)) 0; padding-left: 1.1em; }
  li { margin: calc(1.5pt * var(--fit, 1)) 0; break-inside: avoid; }
  strong { color: #111827; }
  em { color: #9ca3af; font-size: calc(8pt * var(--fit, 1)); font-style: normal; }
  code {
    padding: 0 2px;
    border-radius: 2px;
    background: #f3f4f6;
    font-family: "SF Mono", Menlo, Consolas, monospace;
    font-size: calc(8.5pt * var(--fit, 1));
  }
  a { color: inherit; text-decoration: none; }
`;

function buildResumeDocument(title: string, markdown: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>${RESUME_CSS}</style>
</head>
<body>${markdownToHtml(markdown)}</body>
</html>`;
}

/**
 * Print a full resume, shrinking typography until it fits one A4 page.
 * The print dialog lets the user save the result as a text PDF.
 */
export function printResumeOnePage(title: string, markdown: string): void {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;opacity:0;pointer-events:none;";
  document.body.appendChild(iframe);
  const win = iframe.contentWindow;
  if (!win) {
    iframe.remove();
    return;
  }
  const doc = win.document;
  doc.open();
  doc.write(buildResumeDocument(title, markdown));
  doc.close();

  const pageHeightPx = (297 * 96) / 25.4;
  const fit = async () => {
    try {
      await doc.fonts?.ready;
    } catch {
      /* fonts API is optional */
    }
    let scale = 1;
    for (let i = 0; i < 10; i += 1) {
      doc.documentElement.style.setProperty("--fit", String(scale));
      await new Promise((resolve) => window.setTimeout(resolve, 40));
      if (doc.body.scrollHeight <= pageHeightPx + 1) break;
      scale = Math.max(0.72, scale - 0.04);
      if (scale === 0.72) break;
    }
    try {
      win.focus();
      win.print();
    } catch {
      /* print can be blocked by the browser; the user can retry */
    }
    window.setTimeout(() => iframe.remove(), 1500);
  };
  void fit();
}
