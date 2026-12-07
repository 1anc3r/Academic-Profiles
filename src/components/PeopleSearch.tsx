import type { JSX } from "react";

interface Props {
  value: string;
  onChange: (value: string) => void;
  shown: number;
  total: number;
}

export function PeopleSearch({ value, onChange, shown, total }: Props): JSX.Element {
  return (
    <div className="people-search">
      <svg className="people-search-icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M12.5 12.5 17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="搜索人物、英文名或著作"
        aria-label="按人物或著作过滤"
        spellCheck={false}
      />
      <span className="people-search-count" aria-live="polite">
        {value.trim() ? `${shown} / ${total} 位` : `${total} 位人物`}
      </span>
    </div>
  );
}
