export type TailoredBullet = {
  text: string;
  evidence_ids?: string[];
  sources?: { id?: string; section?: string; text: string }[];
};

export type TailoredResume = {
  headline?: string;
  summary?: string;
  bullets?: TailoredBullet[];
};

const BULLET_RE = /^(\s*)([-*•▪·])\s+/;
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
  "工作项目经历",
];

function stripInline(value: string): string {
  return value
    .replace(/`/g, "")
    .replace(/\*\*/g, "")
    .replace(/\*/g, "")
    .replace(/_/g, "")
    .replace(/^#+\s*/, "")
    .trim();
}

function normalizeForMatch(value: string): string {
  return stripInline(value)
    .replace(BULLET_RE, "")
    .replace(/[|｜]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function isContact(line: string): boolean {
  return /@|电话|邮箱|github|linkedin|微信/i.test(line);
}

function isDateLine(line: string): boolean {
  return /^\s*\*?\d{4}[.\-/年]/.test(line);
}

function isKnownSection(line: string): boolean {
  if (BULLET_RE.test(line)) return false;
  const title = stripInline(line).replace(/[：:]\s*$/, "");
  return KNOWN_SECTIONS.some((name) => title === name || title.startsWith(name));
}

function isHeadingLine(line: string): boolean {
  return /^#{2,4}\s/.test(line.trim()) || isKnownSection(line);
}

function bigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const grams = (value: string) => {
    const set = new Set<string>();
    for (let i = 0; i < value.length - 1; i += 1) set.add(value.slice(i, i + 2));
    return set;
  };
  const left = grams(a);
  const right = grams(b);
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  for (const gram of left) {
    if (right.has(gram)) overlap += 1;
  }
  return overlap / Math.min(left.size, right.size);
}

function looksLikeTitle(line: string): boolean {
  const text = stripInline(line);
  return (
    text.length > 0 &&
    text.length <= 80 &&
    !isContact(line) &&
    !isDateLine(line) &&
    !isKnownSection(line) &&
    !BULLET_RE.test(line) &&
    /(工程师|开发|经理|设计师|架构师|全栈|前端|后端|技术|产品)/.test(text)
  );
}

function normalizePlainResume(lines: string[], headline: string): string[] {
  const out = [...lines];
  const first = out.findIndex((line) => line.trim());
  if (first < 0) return out;

  if (!out[first].trim().startsWith("# ")) {
    out[first] = `# ${out[first].trim()}`;
  }

  let titleIndex = -1;
  for (let i = first + 1; i < out.length; i += 1) {
    if (!out[i].trim()) continue;
    titleIndex = i;
    break;
  }
  if (titleIndex >= 0 && looksLikeTitle(out[titleIndex])) {
    out[titleIndex] = headline
      ? `**${headline}**`
      : `**${stripInline(out[titleIndex])}**`;
  }

  for (let i = 0; i < out.length; i += 1) {
    if (i === first || i === titleIndex) continue;
    const raw = out[i];
    const line = raw.trim();
    if (!line) continue;

    if (isKnownSection(line)) {
      out[i] = `## ${stripInline(line)}`;
      continue;
    }
    if (BULLET_RE.test(raw)) {
      out[i] = `- ${raw.replace(BULLET_RE, "").trim()}`;
      continue;
    }
    if (
      line.length <= 80 &&
      !isContact(line) &&
      !isDateLine(line) &&
      /[（(].+[）)]/.test(line) &&
      !/[。；;]/.test(line)
    ) {
      out[i] = `### ${stripInline(line)}`;
    }
  }
  return out;
}

function findMarkdownSubtitle(lines: string[]): number {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("# ")) continue;
    if (line.startsWith("**") && line.endsWith("**") && !isContact(line)) {
      return i;
    }
    if (line.startsWith("---") || isHeadingLine(line)) break;
  }
  return -1;
}

function findFirstSection(lines: string[], after: number): number {
  for (let i = after; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (/^#{2,4}\s/.test(line) || isKnownSection(line)) return i;
  }
  return -1;
}

function findHeadingForSection(lines: string[], section: string): number {
  const target = normalizeForMatch(section);
  if (!target) return -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!isHeadingLine(lines[i])) continue;
    const heading = normalizeForMatch(lines[i]);
    if (!heading) continue;
    if (heading.includes(target) || target.includes(heading)) return i;
  }
  return -1;
}

function sectionEnd(lines: string[], headingIndex: number): number {
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    if (isHeadingLine(lines[i]) || lines[i].trim() === "---") return i;
  }
  return lines.length;
}

function findSpecificSection(
  lines: string[],
  bulletText: string,
  sourceSections: string[],
): number {
  for (const section of sourceSections) {
    if (!section || isKnownSection(section)) continue;
    const heading = findHeadingForSection(lines, section);
    if (heading >= 0 && !isKnownSection(lines[heading])) return heading;
  }

  const target = normalizeForMatch(bulletText);
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!isHeadingLine(lines[i]) || isKnownSection(lines[i])) continue;
    const title = normalizeForMatch(lines[i]);
    if (!title) continue;
    const score = bigramSimilarity(target, title);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return bestScore >= 0.35 ? best : -1;
}

/**
 * Deterministically merge the tailored summary/bullets into the user's own
 * resume. The original resume is the source of truth; tailored bullets replace
 * the original bullet they cite, and unmatched bullets are appended to their
 * source section. Nothing is model-rewritten here.
 */
export function integrateResume(original: string, tailored: TailoredResume): string {
  const base = original.replace(/\r\n/g, "\n").trim();
  if (!base) return "";

  const isMarkdown = base
    .split("\n")
    .some((line) => /^#{1,4}\s/.test(line.trim()));
  let lines = base.split("\n");

  const headline = (tailored.headline ?? "").trim();
  const summary = (tailored.summary ?? "").trim();
  const bullets = (tailored.bullets ?? [])
    .map((bullet) => ({
      text: bullet.text.trim(),
      sources: (bullet.sources ?? []).filter((source) => source.text?.trim()),
    }))
    .filter((bullet) => bullet.text);

  if (!isMarkdown) {
    lines = normalizePlainResume(lines, headline);
  }

  if (headline) {
    const subtitle = isMarkdown ? findMarkdownSubtitle(lines) : -1;
    if (subtitle >= 0) {
      lines[subtitle] = `**${headline}**`;
    } else if (!isMarkdown) {
      // normalizePlainResume already replaced a title when it found one.
      const first = lines.findIndex((line) => line.trim().startsWith("# "));
      if (first >= 0) {
        const next = lines[first + 1]?.trim() ?? "";
        if (!next.startsWith("**")) lines.splice(first + 1, 0, "", `**${headline}**`);
      }
    } else {
      const first = lines.findIndex((line) => line.trim().startsWith("# "));
      if (first >= 0) lines.splice(first + 1, 0, "", `**${headline}**`);
    }
  }

  if (summary) {
    const firstSection = findFirstSection(lines, 1);
    if (firstSection >= 0) {
      lines.splice(firstSection, 0, "", summary, "");
    } else {
      const first = lines.findIndex((line) => line.trim());
      const insertAt = Math.min(lines.length, Math.max(0, first) + 4);
      lines.splice(insertAt, 0, "", summary, "");
    }
  }

  const usedLines = new Set<number>();

  for (const bullet of bullets) {
    const sources = bullet.sources.length
      ? bullet.sources
      : [{ text: bullet.text, section: "" }];

    const sourceSections = [
      ...new Set(sources.map((source) => source.section ?? "").filter(Boolean)),
    ];
    const canReplace = sourceSections.length <= 1;

    let bestLine = -1;
    let bestScore = 0;
    if (canReplace) {
      for (let i = 0; i < lines.length; i += 1) {
        if (usedLines.has(i) || !BULLET_RE.test(lines[i])) continue;
        const lineText = normalizeForMatch(lines[i]);
        if (lineText.length < 8) continue;
        for (const source of sources) {
          const sourceText = normalizeForMatch(source.text);
          if (sourceText.length < 8) continue;
          const score = bigramSimilarity(sourceText, lineText);
          if (score > bestScore) {
            bestScore = score;
            bestLine = i;
          }
        }
      }
    }

    if (bestLine >= 0 && bestScore >= 0.55) {
      const indent = lines[bestLine].match(/^\s*/)?.[0] ?? "";
      lines[bestLine] = `${indent}- ${bullet.text}`;
      usedLines.add(bestLine);
      continue;
    }

    const heading = findSpecificSection(lines, bullet.text, sourceSections);
    if (heading >= 0) {
      const end = sectionEnd(lines, heading);
      let insertAt = end;
      while (insertAt > heading + 1 && !lines[insertAt - 1].trim()) insertAt -= 1;
      const alreadyThere = lines
        .slice(heading + 1, end)
        .some((line) => normalizeForMatch(line) === normalizeForMatch(bullet.text));
      if (!alreadyThere) {
        lines.splice(insertAt, 0, `- ${bullet.text}`);
      }
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(BULLET_RE);
    if (match) lines[i] = `${match[1]}- ${lines[i].replace(BULLET_RE, "").trim()}`;
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
