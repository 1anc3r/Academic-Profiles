import { useEffect, useState } from "react";
import type { JSX } from "react";

type Theme = "light" | "dark";
const KEY = "ap-theme";

function initialTheme(): Theme {
  const stored = localStorage.getItem(KEY);
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function ThemeToggle(): JSX.Element {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function toggle(): void {
    const next: Theme = theme === "light" ? "dark" : "light";
    localStorage.setItem(KEY, next);
    setTheme(next);
  }

  const next: Theme = theme === "light" ? "dark" : "light";
  return (
    <button
      type="button"
      className="icon-button"
      onClick={toggle}
      aria-label={next === "dark" ? "切换到深色模式" : "切换到浅色模式"}
      title={next === "dark" ? "切换到深色模式" : "切换到浅色模式"}
    >
      <span aria-hidden="true">{theme === "light" ? "☾" : "☀"}</span>
    </button>
  );
}
