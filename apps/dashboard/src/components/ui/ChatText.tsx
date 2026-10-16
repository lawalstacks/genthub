import { Fragment, type ReactNode } from "react";

/**
 * Chat text rendering — the small subset of markdown a conversation
 * actually uses: **bold**, *italic*, `code`, fenced code blocks, and
 * "- " bullets, with real line breaks. Deliberately built from React
 * elements only (no innerHTML), so model output can never inject markup.
 */

/** Inline pass: **bold**, *italic*, `code` — in that priority order. */
function renderInline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g;
  let cursor = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) out.push(text.slice(cursor, match.index));
    const token = match[0];
    const k = `${key}-${index++}`;
    if (token.startsWith("**")) {
      out.push(
        <strong key={k} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`")) {
      out.push(
        <code key={k} className="rounded bg-kumo-fill px-1 py-0.5 font-mono text-[11px]">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      out.push(
        <em key={k} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

export function ChatText({ text }: { text: string }): ReactNode {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let paragraph: string[] = [];
  let bullets: string[] = [];
  let ordered: string[] = [];

  const flushParagraph = (k: string) => {
    if (paragraph.length === 0) return;
    blocks.push(
      <p key={k}>
        {paragraph.map((line, j) => (
          <Fragment key={j}>
            {j > 0 ? <br /> : null}
            {renderInline(line, `${k}-${j}`)}
          </Fragment>
        ))}
      </p>,
    );
    paragraph = [];
  };
  const flushBullets = (k: string) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={k} className="list-disc space-y-0.5 pl-4">
        {bullets.map((item, j) => (
          <li key={j}>{renderInline(item, `${k}-${j}`)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  const flushOrdered = (k: string) => {
    if (ordered.length === 0) return;
    blocks.push(
      <ol key={k} className="list-decimal space-y-0.5 pl-4">
        {ordered.map((item, j) => (
          <li key={j}>{renderInline(item, `${k}-${j}`)}</li>
        ))}
      </ol>,
    );
    ordered = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Fenced code block: gather until the closing fence (or end of text).
    if (line.startsWith("```")) {
      flushParagraph(`p${i}`);
      flushBullets(`u${i}`);
      flushOrdered(`o${i}`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        body.push(lines[i]);
        i++;
      }
      i++; // step past the closing fence (or stop at end)
      blocks.push(
        <pre
          key={`c${i}`}
          className="overflow-x-auto rounded-md border border-kumo-hairline bg-kumo-fill/60 p-2 font-mono text-[11px] leading-relaxed"
        >
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph(`p${i}`);
      flushOrdered(`o${i}`);
      bullets.push(bullet[1]);
      i++;
      continue;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      flushParagraph(`p${i}`);
      flushBullets(`u${i}`);
      ordered.push(numbered[1]);
      i++;
      continue;
    }
    if (line.trim() === "") {
      flushParagraph(`p${i}`);
      flushBullets(`u${i}`);
      flushOrdered(`o${i}`);
      i++;
      continue;
    }
    paragraph.push(line);
    i++;
  }
  flushParagraph("p-end");
  flushBullets("u-end");
  flushOrdered("o-end");

  return <div className="space-y-1">{blocks}</div>;
}
