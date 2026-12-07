import type { JSX } from "react";

export function NotFoundPage({ path }: { path: string }): JSX.Element {
  return (
    <div className="notfound-page">
      <p className="eyebrow">404</p>
      <h1 className="page-title">没有这个页面</h1>
      <p className="page-lead">
        路径 <code>{path || "/"}</code> 不在站内。可以回到首页浏览人物，或打开时间轴与关系图。
      </p>
      <p>
        <a className="btn btn-solid" href="#/">
          返回首页
        </a>
      </p>
    </div>
  );
}
