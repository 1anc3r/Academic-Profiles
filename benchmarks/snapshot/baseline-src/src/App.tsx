import { useEffect, useState } from "react";
import type { JSX } from "react";
import { site, personBySlug } from "./data";
import { useRoute, type Route } from "./lib/router";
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

function renderRoute(route: Route): JSX.Element {
  switch (route.page) {
    case "home":
      return <HomePage />;
    case "person": {
      const person = personBySlug.get(route.slug);
      return person ? <PersonPage person={person} q={route.q} /> : <NotFoundPage path={route.slug} />;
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
