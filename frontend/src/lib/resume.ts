export type TailoredResume = {
  headline?: string;
  summary?: string;
  bullets?: { text: string; evidence_ids?: string[] }[];
};

/**
 * Deterministically merge the tailored summary/bullets into the user's own
 * resume. The original resume stays the source of truth for companies,
 * dates, projects, and education; nothing is model-rewritten here.
 */
export function integrateResume(original: string, tailored: TailoredResume): string {
  const base = original.replace(/\r\n/g, "\n").trim();
  if (!base) return "";

  const lines = base.split("\n");
  const headline = (tailored.headline ?? "").trim();
  const summary = (tailored.summary ?? "").trim();
  const bullets = (tailored.bullets ?? [])
    .map((bullet) => bullet.text.trim())
    .filter(Boolean);

  if (headline) {
    let subtitleIndex = -1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line || line.startsWith("# ")) continue;
      if (
        line.startsWith("**") &&
        line.endsWith("**") &&
        !line.includes("|")
      ) {
        subtitleIndex = index;
        break;
      }
      if (
        line.startsWith("---") ||
        line.startsWith("## ") ||
        line.startsWith("### ")
      ) {
        break;
      }
    }
    if (subtitleIndex >= 0) {
      lines[subtitleIndex] = `**${headline}**`;
    } else {
      const titleIndex = lines.findIndex((line) => line.trim().startsWith("# "));
      if (titleIndex >= 0) lines.splice(titleIndex + 1, 0, "", `**${headline}**`);
    }
  }

  let insertAt = lines.findIndex((line) => line.trim() === "---");
  if (insertAt >= 0) {
    insertAt += 1;
  } else {
    const sectionIndex = lines.findIndex((line) => /^#{2,4}\s/.test(line.trim()));
    insertAt = sectionIndex >= 0 ? sectionIndex : Math.min(lines.length, 6);
  }

  const block: string[] = [];
  if (summary) block.push("", summary, "");
  if (bullets.length > 0) {
    block.push("## 与岗位对齐的要点", "");
    for (const bullet of bullets) block.push(`- ${bullet}`);
    block.push("");
  }

  lines.splice(insertAt, 0, ...block);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
