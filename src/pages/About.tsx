import type { JSX } from "react";
import { site } from "../data";

export function AboutPage(): JSX.Element {
  return (
    <div className="about-page">
      <header className="page-head">
        <p className="eyebrow">{site.site.disciplineEn} · ABOUT</p>
        <h1 className="page-title">关于</h1>
        <p className="page-lead">
          {site.site.title}是一个只读的静态知识网站：
          将 <strong>{site.site.discipline}</strong> {site.stats.persons} 位学术人物的生平、著作与关系，编成一张可以检索、可以对照、可以沿时间轴与关系网浏览的知识地图。
        </p>
      </header>

      <section className="about-section">
        <h2>作用</h2>
        <ol className="about-list">
          <li>
            <strong>整理</strong>：每份档案按“定位、生平年表、学术著作、学术思想、学术脉络与关系”五段整理。
          </li>
          <li>
            <strong>演变</strong>：把档案中写明的生平年表、学术著作编成时间轴，让人物的来龙去脉清晰可见。
          </li>
          <li>
            <strong>连接</strong>：把档案中写明的渊源、影响、合作与竞争抽成关系网，让人物之间可沿关系跳转。
          </li>
          <li>
            <strong>对照</strong>：把两到三位人物放在同一张表里，同一行读同一个问题，不同处一眼可见。
          </li>
        </ol>
      </section>

      <section className="about-section">
        <h2>声明</h2>
        <div className="disclaimer-grid">
          <div className="disclaimer">
            <h3>数据来源</h3>
            <p>
              本档案数据收集自互联网，仅供整理参考。档案正文中的事实性内容以原始出版物为准；如互联网信息与原始出版物不一致，应优先采信原始出版物。
            </p>
          </div>
          <div className="disclaimer">
            <h3>流派与时期</h3>
            <p>
              本档案中的流派划分与时期归属由编者添加，仅为便于浏览检索，不代表人物自我认同或最终学术定论。时期按代表著作的发表年份归入。
            </p>
          </div>
          <div className="disclaimer">
            <h3>关联关系</h3>
            <p>
              关系网只涵盖档案中明确写出的关系，不根据年代相近、主题相似或同校同门去推断。因此这张网会稀疏，也会漏掉一些实际存在的联系。
            </p>
          </div>
        </div>
      </section>

      <p className="about-foot">
        <strong>Ps.</strong> 本站为静态站点，无后台、无账号、不收集访问数据。
      </p>
    </div>
  );
}
