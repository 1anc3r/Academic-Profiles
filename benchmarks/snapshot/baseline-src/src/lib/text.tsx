import type { JSX, ReactNode } from "react";
import type { Block, Inline } from "../types";

function highlighted(text: string, hl?: string): ReactNode {
  if (!hl) return text;
  const needle = hl.toLowerCase();
  const lower = text.toLowerCase();
  if (!needle || !lower.includes(needle)) return text;
  const out: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(needle);
  let key = 0;
  while (at !== -1) {
    if (at > from) out.push(text.slice(from, at));
    out.push(<mark key={`m${key++}`}>{text.slice(at, at + hl.length)}</mark>);
    from = at + hl.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

export function InlineText({ inl, hl }: { inl: Inline[]; hl?: string }): JSX.Element {
  return (
    <>
      {inl.map((seg, i) =>
        seg.bold ? (
          <strong key={i}>{highlighted(seg.text, hl)}</strong>
        ) : (
          <span key={i}>{highlighted(seg.text, hl)}</span>
        ),
      )}
    </>
  );
}

function Cell({ inl, hl }: { inl: Inline[]; hl?: string }): JSX.Element {
  return <InlineText inl={inl} hl={hl} />;
}

export function Blocks({ blocks, hl }: { blocks: Block[]; hl?: string }): JSX.Element {
  return (
    <>
      {blocks.map((block, i) => {
        switch (block.t) {
          case "p":
            return (
              <p key={i}>
                <InlineText inl={block.inl} hl={hl} />
              </p>
            );
          case "quote":
            return (
              <blockquote key={i} className="inline-quote">
                <InlineText inl={block.inl} hl={hl} />
              </blockquote>
            );
          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
              <ListTag key={i} className="prose-list">
                {block.items.map((item, j) => (
                  <li key={j}>
                    <InlineText inl={item.inl} hl={hl} />
                  </li>
                ))}
              </ListTag>
            );
          }
          case "table":
            return (
              <div key={i} className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {block.head.map((cell, j) => (
                        <th key={j} scope="col">
                          <Cell inl={cell} hl={hl} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, j) => (
                      <tr key={j}>
                        {row.map((cell, k) => (
                          <td key={k}>
                            <Cell inl={cell} hl={hl} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

export function plain(inl: Inline[] | undefined): string {
  return (inl ?? []).map((s) => s.text).join("");
}
