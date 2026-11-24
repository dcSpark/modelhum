import { useMemo } from "react";
import privacy from "../../legal/privacy-policy.md" with { type: "text" };
import terms from "../../legal/terms-of-service.md" with { type: "text" };
import { Sheet, useModel } from "./ui.tsx";
import "./legal.css";

/** The documents that Settings links to. Their text is in legal/, built into the app. */
export const LEGAL = { terms, privacy } as const;
export type LegalDocument = keyof typeof LEGAL;

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "note"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/**
 * The Markdown that the documents in legal/ use: headings, paragraphs, a quoted note, lists and
 * tables. Any other syntax shows as it is written.
 */
export function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null;
  for (const line of markdown.split("\n")) {
    const text = line.trim();
    const heading = /^(#{1,6})\s+(.*)$/.exec(text);
    const item = /^(?:[-*]|(\d+)[.)])\s+(.*)$/.exec(text);
    if (text === "") {
      open = null;
    } else if (heading) {
      blocks.push({ kind: "heading", level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, text: heading[2]! });
      open = null;
    } else if (text.startsWith("|")) {
      const row = cells(text);
      if (open?.kind !== "table") blocks.push((open = { kind: "table", head: row, rows: [] }));
      else if (!row.every((cell) => /^:?-+:?$/.test(cell))) open.rows.push(row);
    } else if (item) {
      const ordered = item[1] !== undefined;
      if (open?.kind !== "list" || open.ordered !== ordered) blocks.push((open = { kind: "list", ordered, items: [] }));
      open.items.push(item[2]!);
    } else if (text.startsWith(">")) {
      const quoted = text.replace(/^>\s?/, "");
      if (open?.kind === "note") open.text += ` ${quoted}`;
      else blocks.push((open = { kind: "note", text: quoted }));
    } else if (open?.kind === "list") {
      open.items[open.items.length - 1] += ` ${text}`;
    } else if (open?.kind === "paragraph") {
      open.text += ` ${text}`;
    } else {
      blocks.push((open = { kind: "paragraph", text }));
    }
  }
  return blocks;
}

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/;

function Inline({ text }: { text: string }) {
  const { model } = useModel();
  return (
    <>
      {text.split(INLINE).map((part, i) => {
        if (i % 2 === 0) return part;
        if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
        if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
        const [, label = part, url = ""] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part) ?? [];
        if (!/^(https?:|mailto:)/.test(url)) return label;
        return (
          <a
            key={i}
            href={url}
            onClick={(event) => {
              event.preventDefault();
              void model.backend.open(url);
            }}
          >
            {label}
          </a>
        );
      })}
    </>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "heading":
      if (block.level === 1) return <h2 className="display"><Inline text={block.text} /></h2>;
      if (block.level === 2) return <h3><Inline text={block.text} /></h3>;
      return <h4><Inline text={block.text} /></h4>;
    case "paragraph":
      return <p><Inline text={block.text} /></p>;
    case "note":
      return <p className="note"><Inline text={block.text} /></p>;
    case "list": {
      const items = block.items.map((item, i) => <li key={i}><Inline text={item} /></li>);
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case "table":
      return (
        <table>
          <thead>
            <tr>{block.head.map((cell, i) => <th key={i}><Inline text={cell} /></th>)}</tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, i) => <td key={i}><Inline text={cell} /></td>)}</tr>
            ))}
          </tbody>
        </table>
      );
  }
}

export function LegalSheet({ which, close }: { which: LegalDocument; close: () => void }) {
  const blocks = useMemo(() => blocksOf(LEGAL[which]), [which]);
  return (
    <Sheet
      width={640}
      className="legal"
      close={close}
      buttons={
        <button type="button" className="button quiet" onClick={close}>
          Done
        </button>
      }
    >
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </Sheet>
  );
}
