import { useEffect, useState } from "react";
import type { JSX } from "react";
import { site, personBySlug, loadPersonDetail, loadTimelineData } from "./data";
import { useRoute, type Route } from "./lib/router";
import { loadSearch } from "./lib/search";
import { Header } from "./components/Header";
import { BottomTabs } from "./components/BottomTabs";
import { SearchOverlay } from "./components/SearchOverlay";
import { HomePage } from "./pages/Home";
import { PersonPage } from "./pages/Person";
import { TimelinePage } from "./pages/Timeline";
import { RelationsPage } from "./pages/Relations";
import { ComparePage } from "./pages/Compare";
import { AboutPage } from "./pages/About";
import { NotFoundPage } from "./pages/NotFound";

/**
 * 每个页面自己加载所需的小份数据：
 * - 首页 / 关于：只用入口内联的轻量索引，零额外请求；
 * - 人物页：只拉当前人物的 p/<slug>.json（中位约 10KB gzip）；
 * - 时间轴：拉 timeline.json（约 20KB gzip），选中某人时再拉该人正文；
 * - 关系网：索引直出，选中某人时再拉其正文（仅补充库外关联）；
 * - 对照：选择器索引直出，选定 2–3 人后并行拉取这几人的正文；
 * - 搜索：search.json（约 27KB gzip）在空闲时预热，打开搜索浮层时按需加载。
 * 不再有任何「进入页面先等 3.9MB 正文」的全局阻塞。
 */
function renderRoute(route: Route): JSX.Element {
  switch (route.page) {
    case "home":
      return <HomePage />;
    case "person": {
      const index = personBySlug.get(route.slug);
      if (!index) return <NotFoundPage path={route.slug} />;
      return <PersonPage person={index} q={route.q} />;
    }
    case "timeline":
      return <TimelinePage />;
    case "relations":
      return <RelationsPage />;
    case "compare":
      return <ComparePage ids={route.ids} />;
    case "about":
      return <AboutPage />;
    default:
      return <NotFoundPage path={route.path} />;
  }
}

/** 解析 `#/p/<slug>` 链接里的 slug，用于悬停/聚焦时预热单人正文（中位约 10KB gzip）。 */
function personSlugFromLink(link: Element): string | null {
  const raw = link.getAttribute("href") ?? "";
  const match = raw.match(/^#\/p\/([^/?]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function App(): JSX.Element {
  const route = useRoute();
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (typing) return;
      if (event.key === "/" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /* 轻量预热（全部是 KB 级，不再有 4.3MB 预取）：
     - 悬停/聚焦人物链接 → 只预热这一人的正文（中位约 10KB gzip）；移动端 touch 触发的 pointerover
       也会命中，点击跳转后直接复用同一个在途 Promise，不会重复请求；
     - 悬停「时间轴」链接 → 预热 timeline.json（约 20KB gzip）；
     - 无操作时，空闲 1.2s 后预热 search.json（约 27KB gzip），让搜索面板即开即用。
     这些预热失败都静默忽略，真正需要数据时由页面自己的加载逻辑报错并可重试。 */
  useEffect(() => {
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let idleHandle = 0;
    const onIntent = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const link = target.closest('a[href^="#/"]');
      if (!link) return;
      const slug = personSlugFromLink(link);
      if (slug && personBySlug.has(slug)) {
        loadPersonDetail(slug).catch(() => undefined);
        return;
      }
      const raw = link.getAttribute("href") ?? "";
      if (raw === "#/timeline") loadTimelineData().catch(() => undefined);
    };
    window.addEventListener("pointerover", onIntent, { passive: true });
    window.addEventListener("focusin", onIntent);
    const timer = window.setTimeout(() => {
      const warmSearch = () => loadSearch().catch(() => undefined);
      if (typeof idleWindow.requestIdleCallback === "function") {
        idleHandle = idleWindow.requestIdleCallback(warmSearch, { timeout: 1500 });
      } else {
        warmSearch();
      }
    }, 1200);
    return () => {
      window.removeEventListener("pointerover", onIntent);
      window.removeEventListener("focusin", onIntent);
      window.clearTimeout(timer);
      if (idleHandle && typeof idleWindow.cancelIdleCallback === "function") idleWindow.cancelIdleCallback(idleHandle);
    };
  }, []);

  return (
    <>
      <a className="skip-link" href="#main">
        跳到正文
      </a>
      <Header route={route} onSearch={() => setSearchOpen(true)} />
      <main id="main" className="site-main">
        {renderRoute(route)}
      </main>
      <footer className="site-footer">
        <p>
          {site.site.title} · <a href="#/about">关于本站</a>
        </p>
        <p className="footer-meta">
          <a href="https://github.com/1anc3r" target="_blank" rel="noopener">github.com/1anc3r ↗</a>
        </p>
      </footer>
      <BottomTabs route={route} />
      {searchOpen && <SearchOverlay onClose={() => setSearchOpen(false)} />}
    </>
  );
}
