import type { JSX } from "react";
import { site } from "../data";
import { href, type Route } from "../lib/router";
import { ThemeToggle } from "./ThemeToggle";

const NAV = [
  { path: "/", label: "人物", page: "home" },
  { path: "/timeline", label: "时间轴", page: "timeline" },
  { path: "/relations", label: "关系网", page: "relations" },
  { path: "/compare", label: "对照", page: "compare" },
  { path: "/about", label: "关于", page: "about" },
];

export function Header({ route, onSearch }: { route: Route; onSearch: () => void }): JSX.Element {
  const activePage = route.page === "person" ? "home" : route.page;
  return (
    <header className="site-header">
      <div className="header-inner">
        <a className="brand" href={href("/")}>
          <span className="brand-title">{site.site.title}</span>
          <span className="brand-sub">
            {site.site.titleEn}
          </span>
        </a>
        <nav className="main-nav" aria-label="主导航">
          {NAV.map((item) => (
            <a
              key={item.path}
              href={href(item.path)}
              className={activePage === item.page ? "nav-link is-active" : "nav-link"}
              aria-current={activePage === item.page ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>
          <div className="header-actions">
            <button type="button" className="search-button" onClick={onSearch} aria-label="搜索全站">
              <svg className="search-icon" viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M12.5 12.5 17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              <span className="search-button-text">搜索</span>
              <kbd>/</kbd>
            </button>
            <ThemeToggle />
          </div>
      </div>
    </header>
  );
}
