import type { CSSProperties, JSX } from "react";
import type { Group, Period, Person } from "../types";

interface FilterBarProps {
  people: Person[];
  groups: Group[];
  periods: Period[];
  group: string | null;
  period: string | null;
  onGroup: (id: string | null) => void;
  onPeriod: (id: string | null) => void;
  periodCounts?: Map<string, number>;
  groupCounts?: Map<string, number>;
}

function chipStyle(color: string): CSSProperties {
  return { "--chip": color } as CSSProperties;
}

export function FilterBar({
  people,
  groups,
  periods,
  group,
  period,
  onGroup,
  onPeriod,
  periodCounts,
  groupCounts,
}: FilterBarProps): JSX.Element {
  const countGroup = (id: string): number =>
    groupCounts?.get(id) ?? people.filter((p) => p.group === id).length;
  const countPeriod = (id: string): number =>
    periodCounts?.get(id) ?? people.filter((p) => p.periodId === id).length;

  return (
    <div className="filterbar" role="group" aria-label="筛选人物">
      <div className="filter-row">
        <span className="filter-label">流派</span>
        <button
          type="button"
          className={!group ? "chip chip-all is-active" : "chip chip-all"}
          onClick={() => onGroup(null)}
          aria-pressed={!group}
        >
          全部
        </button>
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            className={group === g.id ? "chip is-active" : "chip"}
            style={chipStyle(g.color)}
            onClick={() => onGroup(group === g.id ? null : g.id)}
            aria-pressed={group === g.id}
          >
            <span className="chip-dot" aria-hidden="true" />
            {g.name}
            <span className="chip-count">{countGroup(g.id)}</span>
          </button>
        ))}
      </div>
      <div className="filter-row">
        <span className="filter-label">时期</span>
        <button
          type="button"
          className={!period ? "chip chip-all is-active" : "chip chip-all"}
          onClick={() => onPeriod(null)}
          aria-pressed={!period}
        >
          全部
        </button>
        {periods.map((p) => (
          <button
            key={p.id}
            type="button"
            className={period === p.id ? "chip is-active" : "chip"}
            style={chipStyle(p.color)}
            onClick={() => onPeriod(period === p.id ? null : p.id)}
            aria-pressed={period === p.id}
          >
            {p.name}
            <span className="chip-count">{countPeriod(p.id)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
