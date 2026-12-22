import { useState } from "react";
import type { CSSProperties, JSX } from "react";
import {
  externalRelationCount,
  externalRelationsOf,
  groupOf,
  personBySlug,
  relationMeta,
  relationKeys,
  relationsOf,
} from "../data";
import { href } from "../lib/router";
import type { Person, RelationKey } from "../types";

function Group({ person, kind }: { person: Person; kind: RelationKey }): JSX.Element {
  const [open, setOpen] = useState(false);
  const meta = relationMeta[kind];
  const relations = relationsOf(person.slug)[kind];
  const external = externalRelationsOf(person, kind);
  const names = relations
    .map((r) => personBySlug.get(r.slug))
    .filter((p): p is Person => Boolean(p));

  return (
    <div className={`rt-group rt-${kind} ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="rt-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{ "--rt-color": meta.color } as CSSProperties}
      >
        <span className="rt-title">{meta.short}</span>
        <span className="rt-count" title="库内关系数（唯一关联人物）">
          {relations.length}
        </span>
        {external.length > 0 && (
          <span className="rt-count rt-count-ext" title="库外人物不计入库内关系数">
            库外 {external.length}
          </span>
        )}
        <span className="rt-chevron" aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>
      {open && (
        <ul className="rt-list">
          {names.length === 0 && external.length === 0 && (
            <li className="rt-empty">档案正文未列出可识别的{meta.short}。</li>
          )}
          {names.map((other) => {
            const rel = relations.find((r) => r.slug === other.slug);
            return (
              <li key={other.slug}>
                <a href={href(`/p/${other.slug}`)} title={rel?.note}>
                  <span className="rt-name"><strong>{other.name}</strong></span>
                  <span className="rt-years">{other.yearsDisplay}</span>
                </a>
              </li>
            );
          })}
          {external.map((rel) => (
            <li key={`external-${rel.name}-${rel.en}`} className="rt-external">
              <a
                href={rel.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`${rel.en ? `${rel.name}（${rel.en}）` : rel.name}\n在必应搜索「${rel.query}」`}
              >
                <span className="rt-name">
                  <strong>{rel.name}</strong>
                  <span className="rt-badge">库外</span>
                </span>
                <span className="rt-years" aria-hidden="true">↗</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RelationTree({ person }: { person: Person }): JSX.Element {
  const group = groupOf(person);
  const grouped = relationsOf(person.slug);
  const total = relationKeys.reduce((n, key) => n + grouped[key].length, 0);
  const external = externalRelationCount(person);
  return (
    <section className="relation-tree" aria-label={`${person.name}的学术脉络树`}>
      <div className="rt-grid">
        <div className="rt-cell rt-cell-top">
          <Group person={person} kind="origins" />
        </div>
        <div className="rt-cell rt-cell-left">
          <Group person={person} kind="collaborations" />
        </div>
        <div className="rt-center">
          <span className="rt-center-kicker">学术脉络</span>
          <strong className="rt-center-name">{person.name}</strong>
          <span className="rt-center-meta">
            {person.yearsDisplay} · {group?.name ?? "未分派"} · 库内 {total} 人
            {external ? ` · 库外 ${external} 人` : ""}
          </span>
        </div>
        <div className="rt-cell rt-cell-right">
          <Group person={person} kind="competitions" />
        </div>
        <div className="rt-cell rt-cell-bottom">
          <Group person={person} kind="influences" />
        </div>
      </div>
      <p className="rt-hint">
        渊源在上、影响在下、合作在左、竞争在右；点分组可展开，「库内」人名跳到对应档案。同一对人物只画一条边，按渊源、影响、合作、竞争的顺序取其一，渊源与影响差异不大，关注渊源更有助于追溯思想传播。「库外」人物不计入关系数，点击跳转必应搜索，不画连线。
      </p>
    </section>
  );
}
