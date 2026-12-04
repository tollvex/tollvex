import { Fragment, type ReactNode } from "react";

/**
 * Small markdown renderer for model answers: headings, bullet and numbered
 * lists, bold, italic, inline code and http(s) links. It builds React
 * elements only (no HTML injection), so model output cannot add markup.
 */

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return (
        <code key={i} className="rounded bg-raised px-1 py-0.5 font-mono text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      );
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (link)
      return (
        <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer nofollow" className="text-toll underline underline-offset-2">
          {link[1]}
        </a>
      );
    if ((part.startsWith("*") && part.endsWith("*")) || (part.startsWith("_") && part.endsWith("_")))
      if (part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

type Block = { type: "p" | "h" | "ul" | "ol"; lines: string[] };

export function Markdown({ text }: { text: string }) {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const last = blocks[blocks.length - 1];
    if (!line.trim()) {
      blocks.push({ type: "p", lines: [] });
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) blocks.push({ type: "h", lines: [h[1]] });
    else if (ul) {
      if (last?.type === "ul") last.lines.push(ul[1]);
      else blocks.push({ type: "ul", lines: [ul[1]] });
    }
    else if (ol) {
      if (last?.type === "ol") last.lines.push(ol[1]);
      else blocks.push({ type: "ol", lines: [ol[1]] });
    }
    else if (last?.type === "p" && last.lines.length) last.lines.push(line);
    else blocks.push({ type: "p", lines: [line] });
  }
  return (
    <div className="space-y-2.5">
      {blocks
        .filter((b) => b.lines.length)
        .map((b, i) => {
          if (b.type === "h") return <p key={i} className="font-semibold">{inline(b.lines[0])}</p>;
          if (b.type === "ul" || b.type === "ol") {
            const List = b.type;
            return (
              <List key={i} className={`space-y-1 pl-5 ${b.type === "ul" ? "list-disc" : "list-decimal"}`}>
                {b.lines.map((l, j) => (
                  <li key={j}>{inline(l)}</li>
                ))}
              </List>
            );
          }
          return (
            <p key={i}>
              {b.lines.map((l, j) => (
                <Fragment key={j}>
                  {j > 0 && <br />}
                  {inline(l)}
                </Fragment>
              ))}
            </p>
          );
        })}
    </div>
  );
}
