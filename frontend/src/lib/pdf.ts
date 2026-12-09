/**
 * Client-side PDF text extraction. The file never leaves the browser; the
 * extracted text is reviewed by the user and then stored in the encrypted
 * resume vault like pasted Markdown.
 */
export async function extractPdfText(file: File): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const doc = await loadingTask.promise.catch((error: unknown) => {
    if ((error as Error)?.name === "PasswordException") {
      throw new Error("PDF 有密码，请先解除密码后重试。");
    }
    throw error;
  });

  try {
    if (doc.numPages > 40) {
      throw new Error("PDF 页数过多（超过 40 页），请上传简历版本。");
    }

    const pages: string[] = [];
    for (let index = 1; index <= doc.numPages; index += 1) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      const rows = new Map<number, { x: number; text: string }[]>();

      for (const item of content.items) {
        if (!("str" in item)) continue;
        const text = item.str.replace(/\s+/g, " ").trim();
        if (!text) continue;
        const x = item.transform[4];
        const y = item.transform[5];
        // Group items that sit on the same visual line.
        const key = Math.round(y / 4) * 4;
        const row = rows.get(key) ?? [];
        row.push({ x, text });
        rows.set(key, row);
      }

      const lines = [...rows.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([, items]) =>
          items
            .sort((a, b) => a.x - b.x)
            .map((item) => item.text)
            .join(" "),
        )
        .filter(Boolean);

      pages.push(lines.join("\n"));
    }

    const text = pages
      .join("\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (text.length < 40) {
      throw new Error(
        "PDF 中没有可提取的文本（可能是扫描件）。请粘贴文本或使用 OCR 后的版本。",
      );
    }
    return text;
  } finally {
    await loadingTask.destroy();
  }
}
