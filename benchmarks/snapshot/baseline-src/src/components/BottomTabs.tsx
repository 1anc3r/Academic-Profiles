import type { JSX } from "react";
import { href, type Route } from "../lib/router";

const TABS = [
  { path: "/", label: "人物", page: "home" },
  { path: "/timeline", label: "时间轴", page: "timeline" },
  { path: "/relations", label: "关系网", page: "relations" },
  { path: "/compare", label: "对照", page: "compare" },
  { path: "/about", label: "关于", page: "about" },
];

export function BottomTabs({ route }: { route: Route }): JSX.Element {
  const activePage = route.page === "person" ? "home" : route.page;
  return (
    <nav className="bottom-tabs" aria-label="移动端主导航">
      {TABS.map((tab) => (
        <a
          key={tab.path}
          href={href(tab.path)}
          className={activePage === tab.page ? "bottom-tab is-active" : "bottom-tab"}
          aria-current={activePage === tab.page ? "page" : undefined}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  );
}
