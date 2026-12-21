import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import {
  site,
  personBySlug,
  loadDetails,
  getLoadedDetails,
  hydratePerson,
  type DetailsMap,
} from "./data";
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

/** 这些页面需要人物正文（details.json）；首页/关于/搜索只依赖轻量索引。 */
function needsDetails(route: Route): boolean {
  return (
    route.page === "person" ||
    route.page === "timeline" ||
    route.page === "relations" ||
    route.page === "compare"
  );
}

interface DetailsState {
  details: DetailsMap | null;
  error: string | null;
  retry: () => void;
}

/**
 * 人物正文（约 3.9 MB，独立 chunk）的加载状态：
 * - 进入需要正文的页面：立即加载，加载期间显示占位（不阻塞首页/关于/搜索）；
 * - 停留在首页/关于：不抢首屏。等用户有「要离开」的意图（鼠标移到导航/人物卡片、
 *   键盘聚焦链接）时立刻预热；没有任何操作则 1.8s 后再在空闲时预取。这样首屏渲染与
 *   可交互时间不受 4.4MB 正文解析影响，而真正点击时正文已基本就绪；
 * - 失败可重试；加载成功后模块级缓存，全站只请求/解析一次。
 */
function useDetails(route: Route): DetailsState {
  const [details, setDetails] = useState<DetailsMap | null>(() => getLoadedDetails());
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const wants = needsDetails(route);

  useEffect(() => {
    if (details) return;
    let cancelled = false;
    const start = () => {
      /* 人物正文与检索语料一起就绪后才渲染时间轴/关系网/对照：这两处会按检索词过滤人物，
         检索字段（含著作标题）来自 search.json；只加载 details 会让筛选短暂退化。 */
      Promise.all([loadDetails(), loadSearch()])
        .then(([loaded]) => {
          if (cancelled) return;
          setDetails(loaded);
          setError(null);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : String(err));
        });
    };
    if (wants) {
      start();
      return () => {
        cancelled = true;
      };
    }
    /* 预取分两种粒度：只悬停搜索按钮时只加载检索语料（约 0.5 MB）；悬停/聚焦内容链接时
       才连人物正文一起预热。keydown 先于搜索浮层挂载，顺手把检索 chunk 拉起来。 */
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let armed = true;
    let idle = 0;
    const onIntent = (event: Event) => {
      if (!armed) return;
      const target = event.target instanceof Element ? event.target : null;
      const kb = event instanceof KeyboardEvent ? event : null;
      const key = kb?.key ?? "";
      const searchIntent =
        Boolean(kb && (key === "/" || ((kb.metaKey || kb.ctrlKey) && key.toLowerCase() === "k"))) ||
        Boolean(target?.closest(".search-button"));
      if (searchIntent) {
        /* 只拉起检索语料，保留意图监听与兜底定时器：稍后悬停内容链接仍可预热正文。 */
        loadSearch().catch(() => undefined);
        return;
      }
      const link = target?.closest('a[href^="#/"]');
      if (!link) return;
      armed = false;
      disarm();
      start();
    };
    const disarm = () => {
      window.removeEventListener("pointerover", onIntent);
      window.removeEventListener("pointerdown", onIntent);
      window.removeEventListener("focusin", onIntent);
      window.removeEventListener("keydown", onIntent);
      window.removeEventListener("touchstart", onIntent);
      if (timer) window.clearTimeout(timer);
      if (idle && typeof idleWindow.cancelIdleCallback === "function") idleWindow.cancelIdleCallback(idle);
    };
    window.addEventListener("pointerover", onIntent, { passive: true });
    window.addEventListener("pointerdown", onIntent, { passive: true });
    window.addEventListener("focusin", onIntent);
    window.addEventListener("keydown", onIntent);
    window.addEventListener("touchstart", onIntent, { passive: true });
    /* 兜底：无任何操作时，1.8s 后再等空闲预取（不参与首屏测量，也不阻塞首次交互）。 */
    const timer = window.setTimeout(() => {
      if (!armed) return;
      armed = false;
      if (typeof idleWindow.requestIdleCallback === "function") {
        idle = idleWindow.requestIdleCallback(start, { timeout: 1500 });
      } else {
        start();
      }
    }, 1800);
    return () => {
      cancelled = true;
      disarm();
    };
  }, [wants, attempt, details]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { details, error, retry };
}

function RouteLoading({ error, onRetry }: { error: string | null; onRetry: () => void }): JSX.Element {
  if (error) {
    return (
      <div className="route-loading" role="alert">
        <p>人物正文加载失败：{error}</p>
        <button type="button" className="route-retry" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  return (
    <div className="route-loading" role="status" aria-live="polite" aria-busy="true">
      <span className="route-loading-dot" aria-hidden="true" />
      <p>正在展开人物档案…</p>
    </div>
  );
}

function renderRoute(route: Route, details: DetailsMap | null, error: string | null, retry: () => void): JSX.Element {
  switch (route.page) {
    case "home":
      return <HomePage />;
    case "person": {
      const index = personBySlug.get(route.slug);
      if (!index) return <NotFoundPage path={route.slug} />;
      if (!details) return <RouteLoading error={error} onRetry={retry} />;
      const person = hydratePerson(index, details);
      return person ? <PersonPage person={person} q={route.q} /> : <NotFoundPage path={route.slug} />;
    }
    case "timeline":
      return details ? <TimelinePage details={details} /> : <RouteLoading error={error} onRetry={retry} />;
    case "relations":
      return details ? <RelationsPage details={details} /> : <RouteLoading error={error} onRetry={retry} />;
    case "compare":
      return details ? <ComparePage ids={route.ids} details={details} /> : <RouteLoading error={error} onRetry={retry} />;
    case "about":
      return <AboutPage />;
    default:
      return <NotFoundPage path={route.path} />;
  }
}

export function App(): JSX.Element {
  const route = useRoute();
  const [searchOpen, setSearchOpen] = useState(false);
  const { details, error, retry } = useDetails(route);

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

  return (
    <>
      <a className="skip-link" href="#main">
        跳到正文
      </a>
      <Header route={route} onSearch={() => setSearchOpen(true)} />
      <main id="main" className="site-main">
        {renderRoute(route, details, error, retry)}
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
