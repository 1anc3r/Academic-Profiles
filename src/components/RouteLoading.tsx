import type { JSX } from "react";

/**
 * 页面级加载/失败占位：只用于「某一页自身的数据」尚未到位时（单人正文中位约 10KB gzip、
 * 时间轴图表数据约 20KB gzip、对照表 2–3 人正文）。不再用于整包 3.9MB 正文。
 */
export function RouteLoading({
  error,
  onRetry,
  message = "正在展开人物档案…",
}: {
  error: string | null;
  onRetry: () => void;
  message?: string;
}): JSX.Element {
  if (error) {
    return (
      <div className="route-loading" role="alert">
        <p>内容加载失败：{error}</p>
        <button type="button" className="route-retry" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  return (
    <div className="route-loading" role="status" aria-live="polite" aria-busy="true">
      <span className="route-loading-dot" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
