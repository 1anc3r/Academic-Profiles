import type { JSX, ReactNode } from "react";

export function PageHead({
  eyebrow,
  title,
  lead,
  aside,
}: {
  eyebrow: string;
  title: string;
  lead: ReactNode;
  aside?: ReactNode;
}): JSX.Element {
  return (
    <header className="page-head">
      <p className="eyebrow">{eyebrow}</p>
      <div className="page-head-row">
        <h1 className="page-title">{title}</h1>
        {aside}
      </div>
      <p className="page-lead">{lead}</p>
    </header>
  );
}
