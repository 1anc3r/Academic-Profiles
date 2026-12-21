import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX, KeyboardEvent } from "react";
import { site, totalWorkCount } from "../data";
import { navigate } from "../lib/router";
import { loadSearch, search, searchReady, type SearchEntry } from "../lib/search";

interface FlatResult {
  entry: SearchEntry;
  personName: string;
}

function Highlight({ text, query }: { text: string; query: string }): JSX.Element {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

export function SearchOverlay({ onClose }: { onClose: () => void }): JSX.Element {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState<boolean>(() => searchReady());
  const [loadError, setLoadError] = useState<string | null>(null);
  const groups = useMemo(() => (ready ? search(query) : []), [query, ready]);
  const flat: FlatResult[] = useMemo(
    () =>
      groups.flatMap((group) =>
        group.entries.map((entry) => ({ entry, personName: group.person.name })),
      ),
    [groups],
  );
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => setCursor(0), [query]);

  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    loadSearch()
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  function open(entry: SearchEntry | undefined): void {
    if (!entry) return;
    if (entry.target) {
      navigate(`/?group=${entry.target}`);
      onClose();
      return;
    }
    const q = entry.kind === "档案" ? "" : `?q=${encodeURIComponent(entry.label)}`;
    navigate(`/p/${entry.slug}${q}`);
    onClose();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(flat.length - 1, c + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      open(flat[cursor]?.entry);
    }
  }

  let running = -1;
  return (
    <div
      className="search-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="全站搜索"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="search-panel">
        <div className="search-field">
          <span aria-hidden="true" className="search-glyph">
            ⌕
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索中英文姓名、别名、拼音、著作、思想、流派"
            aria-label="搜索关键词"
            autoComplete="off"
          />
          <button type="button" className="search-close" onClick={onClose} aria-label="关闭搜索">
            Esc
          </button>
        </div>

        <div className="search-results" role="listbox" aria-label="搜索结果">
          {!query.trim() && (
            <div className="search-empty">
              <p className="muted small">
                共 {site.stats.persons} 位人物、{totalWorkCount} 部著作可检索。
              </p>
            </div>
          )}

          {query.trim() && !ready && !loadError && (
            <p className="search-empty" role="status">
              正在加载检索索引…
            </p>
          )}

          {query.trim() && !ready && loadError && (
            <p className="search-empty" role="alert">
              检索索引加载失败：{loadError}
            </p>
          )}

          {query.trim() && ready && groups.length === 0 && (
            <p className="search-empty">没有找到与「{query}」相关的内容。</p>
          )}

          {groups.map((group) => (
            <div className="search-group" key={group.person.slug}>
              <div className="search-group-head">
                <span className="search-person">{group.person.name}</span>
                <span className="muted small">{group.person.en}</span>
              </div>
              {group.entries.map((entry) => {
                running += 1;
                const index = running;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="option"
                    aria-selected={index === cursor}
                    className={index === cursor ? "search-row is-active" : "search-row"}
                    onMouseEnter={() => setCursor(index)}
                    onClick={() => open(entry)}
                  >
                    <span className="search-kind">{entry.kind}</span>
                    <span className="search-label">
                      <Highlight text={entry.label} query={query} />
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="search-foot">
          <span>↑ ↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
