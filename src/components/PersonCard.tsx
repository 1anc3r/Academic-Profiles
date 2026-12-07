import type { JSX } from "react";
import { groupOf } from "../data";
import { href } from "../lib/router";
import type { Person } from "../types";

export function PersonCard({ person }: { person: Person }): JSX.Element {
  const group = groupOf(person);
  return (
    <a className="person-card" href={href(`/p/${person.slug}`)}>
      <div className="card-top">
        <span className="card-group" style={{ color: group?.color }}>
          <span className="chip-dot" style={{ background: group?.color }} aria-hidden="true" />
          {group?.name ?? "未分派"}
        </span>
        <span className="card-years">{person.yearsDisplay}</span>
      </div>
      <h3 className="card-name">{person.name}</h3>
      <p className="card-en">{person.en}</p>
      <p className="card-line">{person.oneLiner || person.context.slice(0, 90)}</p>
      <div className="card-foot">
        <span>{person.works.length} 部著作</span>
        <span aria-hidden="true">·</span>
        <span>{person.relationCount} 条关系</span>
      </div>
    </a>
  );
}
