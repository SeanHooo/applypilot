/**
 * Client-side PDF resume extraction.
 *
 * The file never leaves the browser. We reconstruct visual lines, drop repeated
 * page headers/footers, merge wrapped bullet lines, and return readable
 * Markdown (headings, company lines, dates, bullets) instead of raw PDF text.
 */

type PdfItem = {
  str: string;
  transform?: number[];
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
};

type RawLine = {
  text: string;
  x: number;
  y: number;
  size: number;
  page: number;
  topOrBottom: boolean;
};

type BlockKind =
  | "name"
  | "title"
  | "section"
  | "subheading"
  | "company"
  | "date"
  | "contact"
  | "bullet"
  | "paragraph";

type Block = {
  kind: BlockKind;
  text: string;
  x: number;
  y: number;
  size: number;
  page: number;
};

const BULLET_GLYPH = /^[\s]*[•▪▫◦●○■□·]\s*/;
const BULLET_DASH = /^[\s]*[-–—]\s+/;
const BULLET_NUMBER = /^\s*\d{1,2}[.、)]\s+/;
const DATE_RANGE_RE = /20\d{2}[.\-/年].*(?:—|–|-|至).*20\d{2}/;

// PDFs often use Kangxi radicals / CJK radical supplements instead of the
// normal ideographs. NFKC fixes the Kangxi block; these common supplements
// need an explicit map.
const RADICAL_MAP: Record<string, string> = {
  "⺟": "母", "⺠": "民", "⺩": "王", "⺫": "目", "⺬": "示", "⺭": "示",
  "⺮": "竹", "⺰": "糸", "⺲": "网", "⺳": "网", "⺴": "网", "⺵": "网",
  "⺶": "羊", "⺷": "羊", "⺸": "羊", "⺹": "老", "⺺": "老", "⺻": "聿",
  "⺼": "月", "⺽": "臼", "⺾": "艹", "⺿": "艹", "⻀": "艹", "⻁": "虎",
  "⻂": "衤", "⻃": "西", "⻄": "西", "⻅": "见", "⻆": "角", "⻇": "角",
  "⻈": "讠", "⻉": "贝", "⻊": "足", "⻋": "车", "⻌": "辶", "⻍": "辶",
  "⻎": "辶", "⻏": "阝", "⻐": "钅", "⻑": "長", "⻒": "镸", "⻓": "长",
  "⻔": "门", "⻕": "阝", "⻖": "阝", "⻗": "雨", "⻘": "青", "⻙": "韦",
  "⻚": "页", "⻛": "风", "⻜": "飞", "⻝": "食", "⻞": "食", "⻟": "食",
  "⻠": "饣", "⻡": "首", "⻢": "马", "⻣": "骨", "⻤": "鬼", "⻥": "鱼",
  "⻦": "鸟", "⻧": "卤", "⻨": "麦", "⻩": "黄", "⻪": "黾", "⻫": "齐",
  "⻬": "齐", "⻭": "齿", "⻮": "齿", "⻯": "龙", "⻰": "龙", "⻱": "龟",
  "⻲": "龟", "⻳": "龟",
};

function normalizeText(value: string): string {
  return value
    .replace(/[\u2E80-\u2EFF\u2F00-\u2FDF\uF900-\uFAFF]/g, (char) => {
      const mapped = RADICAL_MAP[char];
      if (mapped) return mapped;
      try {
        return char.normalize("NFKC");
      } catch {
        return char;
      }
    })
    .replace(/\s*\|\s*/g, " | ");
}

function hasDateRange(text: string): boolean {
  return DATE_RANGE_RE.test(text);
}

function spaceCjkLatin(value: string): string {
  return value
    .replace(/([A-Za-z0-9+.#])([\u3400-\u4dbf\u4e00-\u9fff])/g, "$1 $2")
    .replace(/([\u3400-\u4dbf\u4e00-\u9fff])([A-Za-z0-9])/g, "$1 $2");
}
const DATE_RE = /^\*?\d{4}[.\-/年]/;
const CONTACT_RE = /@|电话|手机|邮箱|github|linkedin|微信|网站|blog/i;
const TITLE_RE = /(工程师|开发|经理|设计师|架构师|全栈|前端|后端|技术|产品|总监|负责人)/;
const COMPANY_RE = /(公司|集团|科技|互娱|工作室|实验室|研究院|银行|学校|大学)/;

const KNOWN_SECTIONS = [
  "工作经历",
  "工作经验",
  "项目经历",
  "近期项目",
  "项目经验",
  "教育经历",
  "教育背景",
  "技能",
  "专业技能",
  "个人优势",
  "自我评价",
  "求职意向",
  "个人信息",
  "联系方式",
  "工作项目经历",
  "实习经历",
  "校园经历",
  "获奖情况",
  "experience",
  "workexperience",
  "education",
  "projects",
  "skills",
  "summary",
  "profile",
  "awards",
];

function normaliseSection(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/[：:]\s*$/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function isKnownSection(text: string): boolean {
  const value = normaliseSection(text);
  return KNOWN_SECTIONS.some(
    (name) => value === name || (value.startsWith(name) && value.length <= name.length + 4),
  );
}

function isContact(text: string): boolean {
  return CONTACT_RE.test(text);
}

function isDate(text: string): boolean {
  return DATE_RE.test(text);
}

function isPageNumber(text: string): boolean {
  const value = text.trim();
  return (
    /^\d{1,3}$/.test(value) ||
    /^第\s*\d+\s*页$/.test(value) ||
    /^\d+\s*\/\s*\d+$/.test(value) ||
    /^page\s*\d+(\s*of\s*\d+)?$/i.test(value)
  );
}

function looksLikeTitle(text: string, size: number, bodySize: number): boolean {
  const value = text.trim();
  return (
    value.length > 0 &&
    value.length <= 80 &&
    !isContact(value) &&
    !isDate(value) &&
    !BULLET_GLYPH.test(value) &&
    !BULLET_DASH.test(value) &&
    (TITLE_RE.test(value) || size >= bodySize * 1.12)
  );
}

function looksLikeCompany(text: string): boolean {
  const value = text.trim();
  return (
    value.length <= 60 &&
    !/[。；;]$/.test(value) &&
    !hasDateRange(value) &&
    (/[|｜]/.test(value) || COMPANY_RE.test(value))
  );
}

function looksLikeSubheading(text: string, size: number, bodySize: number): boolean {
  const value = text.trim();
  if (value.length > 50 || isContact(value) || isDate(value)) return false;
  return (
    size >= bodySize * 1.15 ||
    (/[（(].+[）)]/.test(value) && !/[。；;]/.test(value))
  );
}

function joinText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  if (/\s$/.test(left) || /^\s/.test(right)) return `${left}${right}`;
  if (left.endsWith("-") && /^[a-z]/.test(right)) return `${left.slice(0, -1)}${right}`;
  const latinBoundary = /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right);
  return spaceCjkLatin(latinBoundary ? `${left} ${right}` : `${left}${right}`);
}

function median(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function groupItems(items: PdfItem[], page: number, pageHeight: number): RawLine[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: { y: number; items: PdfItem[] }[] = [];

  for (const item of sorted) {
    const tolerance = Math.max(1.5, (item.height || 10) * 0.4);
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.y - item.y) <= tolerance) {
      last.items.push(item);
    } else {
      groups.push({ y: item.y, items: [item] });
    }
  }

  return groups
    .map((group) => {
      const lineItems = [...group.items].sort((a, b) => a.x - b.x);
      let text = "";
      let previousEnd: number | null = null;

      for (const item of lineItems) {
        if (previousEnd !== null) {
          const gap = item.x - previousEnd;
          const charWidth = item.width / Math.max(1, item.str.trim().length);
          const threshold = Math.max(1.8, Math.min(6, charWidth * 0.8));
          if (gap > threshold && !/\s$/.test(text) && !/^\s/.test(item.str)) {
            text += " ";
          }
        }
        text += normalizeText(item.str);
        previousEnd = item.x + item.width;
      }

      const size = Math.max(...lineItems.map((item) => item.height || 10));
      return {
        text: spaceCjkLatin(text.replace(/\s+/g, " ").trim()),
        x: lineItems[0].x,
        y: group.y,
        size,
        page,
        topOrBottom:
          group.y > pageHeight * 0.92 || group.y < pageHeight * 0.08,
      } satisfies RawLine;
    })
    .filter((line) => line.text.length > 0);
}

function dropPageFurniture(lines: RawLine[]): RawLine[] {
  const pagesByText = new Map<string, Set<number>>();
  for (const line of lines) {
    if (!line.topOrBottom) continue;
    const key = normaliseSection(line.text);
    const pages = pagesByText.get(key) ?? new Set<number>();
    pages.add(line.page);
    pagesByText.set(key, pages);
  }
  const repeated = new Set(
    [...pagesByText.entries()]
      .filter(([, pages]) => pages.size >= 2)
      .map(([text]) => text),
  );

  const seen = new Set<string>();
  return lines.filter((line) => {
    if (isPageNumber(line.text)) return false;
    const key = normaliseSection(line.text);
    if (repeated.has(key)) {
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  });
}

function classifyLine(
  line: RawLine,
  index: number,
  bodySize: number,
): BlockKind {
  const text = line.text.trim();
  if (index === 0) return "name";
  if (isContact(text)) return "contact";
  if (isDate(text)) return "date";
  if (
    BULLET_GLYPH.test(text) ||
    BULLET_DASH.test(text) ||
    BULLET_NUMBER.test(text)
  ) {
    return "bullet";
  }
  if (isKnownSection(text)) return "section";
  if (index === 1 && looksLikeTitle(text, line.size, bodySize)) return "title";
  if (looksLikeCompany(text)) return "company";
  if (looksLikeSubheading(text, line.size, bodySize)) return "subheading";
  return "paragraph";
}

function stripBullet(text: string): string {
  return text.replace(BULLET_GLYPH, "").replace(BULLET_DASH, "").trim();
}

function buildBlocks(lines: RawLine[]): Block[] {
  if (lines.length === 0) return [];
  const bodySize = median(
    lines.filter((line) => line.text.length > 15).map((line) => line.size),
  );
  const leftMargin = median(
    lines.filter((line) => line.text.length > 10).map((line) => line.x),
  );
  const blocks: Block[] = [];
  let lastY = 0;
  let lastSize = bodySize;
  let lastPage = -1;

  lines.forEach((line, index) => {
    let kind = classifyLine(line, index, bodySize);
    const last = blocks[blocks.length - 1];
    const gap = last ? lastY - line.y : Number.POSITIVE_INFINITY;
    const indented = line.x >= leftMargin + 6;
    const previousEndsSentence = last ? /[。！？；.!?;]$/.test(last.text) : true;

    // Bullets are often drawn as vector shapes, so the PDF text has no glyph.
    // Recover them from indentation and sentence boundaries.
    if (
      kind === "paragraph" &&
      indented &&
      last !== undefined &&
      (last.kind === "date" ||
        last.kind === "company" ||
        last.kind === "section" ||
        last.kind === "subheading" ||
        last.kind === "paragraph" ||
        (last.kind === "bullet" && previousEndsSentence))
    ) {
      kind = "bullet";
    }

    const continuation =
      last !== undefined &&
      last.kind === "bullet" &&
      kind === "paragraph" &&
      line.page === lastPage &&
      gap <= Math.max(lastSize, line.size) * 1.7 &&
      line.x >= last.x - 4;

    if (continuation && last) {
      last.text = joinText(last.text, line.text);
      lastY = line.y;
      lastSize = line.size;
      return;
    }

    blocks.push({
      kind,
      text:
        kind === "bullet"
          ? stripBullet(line.text.replace(BULLET_NUMBER, ""))
          : line.text.trim(),
      x: line.x,
      y: line.y,
      size: line.size,
      page: line.page,
    });
    lastY = line.y;
    lastSize = line.size;
    lastPage = line.page;
  });

  return blocks;
}

function renderBlocks(blocks: Block[]): string {
  const out: string[] = [];

  for (const block of blocks) {
    switch (block.kind) {
      case "name":
        out.push(`# ${block.text}`);
        break;
      case "title":
        out.push(`**${block.text}**`);
        break;
      case "contact":
        out.push(block.text);
        break;
      case "section":
        out.push("", `## ${block.text}`, "");
        break;
      case "subheading":
        out.push("", `### ${block.text}`);
        break;
      case "company":
        out.push("", `**${block.text}**`);
        break;
      case "date":
        out.push(`*${block.text}*`);
        break;
      case "bullet":
        out.push(`- ${block.text}`);
        break;
      default:
        out.push("", block.text);
        break;
    }
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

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

    const lines: RawLine[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = (content.items as unknown as PdfItem[])
        .map((item) => ({
          str: item.str ?? "",
          x: Number(item.transform?.[4] ?? 0),
          y: Number(item.transform?.[5] ?? 0),
          width: Number(item.width ?? 0),
          height: Number(item.height ?? 0),
          fontName: String(item.fontName ?? ""),
        }))
        .filter((item) => item.str.trim().length > 0);
      lines.push(...groupItems(items, pageNumber - 1, viewport.height));
    }

    const cleaned = dropPageFurniture(lines);
    const plainLength = cleaned.map((line) => line.text).join(" ").length;
    if (plainLength < 40) {
      throw new Error(
        "PDF 中没有可提取的文本（可能是扫描件）。请粘贴文本或使用 OCR 后的版本。",
      );
    }

    return renderBlocks(buildBlocks(cleaned));
  } finally {
    await loadingTask.destroy();
  }
}

/** Reformat already-extracted / pasted text without layout information. */
export function formatResumeText(text: string): string {
  const rawLines = normalizeText(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !isPageNumber(line));
  if (rawLines.length === 0) return "";

  const out: string[] = [];
  rawLines.forEach((line, index) => {
    const spaced = spaceCjkLatin(line);
    if (isContact(spaced)) {
      out.push(spaced);
      return;
    }
    if (isDate(spaced)) {
      out.push(`*${spaced.replace(/^\*|\*$/g, "").trim()}*`);
      return;
    }
    if (BULLET_GLYPH.test(spaced) || BULLET_DASH.test(spaced) || BULLET_NUMBER.test(spaced)) {
      out.push(`- ${stripBullet(spaced.replace(BULLET_NUMBER, ""))}`);
      return;
    }
    if (isKnownSection(spaced)) {
      out.push("", `## ${spaced}`, "");
      return;
    }
    if (index === 0) {
      out.push(`# ${spaced}`);
      return;
    }
    if (index === 1 && TITLE_RE.test(spaced) && spaced.length <= 80) {
      out.push(`**${spaced}**`);
      return;
    }
    if (looksLikeCompany(spaced)) {
      out.push("", `**${spaced}**`);
      return;
    }
    out.push("", spaced);
  });

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
