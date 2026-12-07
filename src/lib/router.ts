import { useEffect, useState } from "react";

export type Route =
  | { page: "home" }
  | { page: "person"; slug: string; q: string | null }
  | { page: "timeline" }
  | { page: "relations" }
  | { page: "compare"; ids: string[] }
  | { page: "about" }
  | { page: "notfound"; path: string };

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  if (raw === "" || raw === "/") return { page: "home" };
  const [path, query = ""] = raw.split("?");
  const params = new URLSearchParams(query);

  if (path === "" || path === "/") return { page: "home" };
  if (path === "/timeline") return { page: "timeline" };
  if (path === "/relations") return { page: "relations" };
  if (path === "/about") return { page: "about" };
  if (path === "/compare") {
    const ids = (params.get("ids") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return { page: "compare", ids };
  }
  const person = path.match(/^\/p\/([^/]+)$/);
  if (person) {
    let slug = person[1];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      slug = person[1];
    }
    const q = params.get("q");
    return { page: "person", slug, q: q && q.trim() ? q.trim() : null };
  }
  return { page: "notfound", path: raw };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function href(path: string): string {
  return `#${path}`;
}

export function navigate(path: string, replace = false): void {
  if (replace) {
    const url = `${window.location.pathname}${window.location.search}#${path}`;
    window.history.replaceState(null, "", url);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  if (window.location.hash === `#${path}`) return;
  window.location.hash = path;
}
