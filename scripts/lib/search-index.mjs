/* ───────────────────────────── 全站检索压缩载荷 ─────────────────────────────
   旧的 src/generated/search.json 在构建期预编译了 1303 条归一化条目和 100 份人物检索字段，
   其中绝大多数内容（姓名、英文名、别名、一句话、拼音、流派名、著作/思想标题的 norm 形式）
   都是 index.json 已同步携带字段的重复派生值。这里只保留 index.json 里没有的「增量」：

     { rows: [ [works, thoughts], ... ] }

   - rows 与 site.people 按数组下标一一对应（同一份 site 同一次构建生成，因此不再重复存 slug）；
     rows[i] 属于 site.people[i]。长度不一致时由运行时 ingest 抛错，不会静默串位。
   - works    = [[title, year], ...]，严格保持 person.works 的源顺序；year 原样保留 work.year
                （可以是「约1630」「1549年前后」等非四位数字符串，运行时按 `${year}` 拼接）。
   - thoughts = [title, ...]，严格保持 person.thoughts 的源顺序。
   - 全部字符串原样保留（title / work.year / thought.title），不在这里做 norm；归一化在运行时 ingest
     时与旧 src/lib/search.ts 完全相同的规则完成。
   - 档案条目、著作/思想条目、以及「每组流派仅在首次出现的那位人物上生成 1 条流派条目」所需的其余
     字段（name / en / aliases / oneLiner / pinyin.full / pinyin.initials / group / 流派名 / 人物顺序），
     全部来自同步加载的 index.json（site.people、site.groups）；这里不再重复存储。

   实测（100 人 / 719 部著作 / 469 条思想，2026-12 数据）：
     带 slug 的 rows [slug, works, thoughts]：76,150 raw / 28,451 gzip
     本形状（省略 slug）：                    74,389 raw / 27,212 gzip
     旧 search.json：                        491,025 raw / 97,392 gzip
   （gzip 均为 node:zlib 默认参数。）本模块不导入任何 src 运行时模块，只用纯函数。 */

/** 检索归一化：与旧构建脚本 / src/lib/search.ts 的 normQuery 完全一致（小写、去空白）。 */
export const norm = (value) => value.toLowerCase().replace(/\s+/g, "");

/**
 * 从完整 site（buildSite 的结果，people 含 works / thoughts）生成压缩检索载荷。
 * 返回值可直接 JSON.stringify 写入 public/data/search.json。
 *
 * @param {{ people: Array<{ works?: Array<{ title: string, year: string }>, thoughts?: Array<{ title: string }> }> }} site
 * @returns {{ rows: Array<[Array<[string, string]>, string[]]> }}
 */
export function buildSearchPayload(site) {
  if (!site || !Array.isArray(site.people)) {
    throw new TypeError("buildSearchPayload(site): site.people must be an array");
  }
  return {
    rows: site.people.map((person) => [
      (person.works ?? []).map((work) => [work.title, work.year]),
      (person.thoughts ?? []).map((thought) => thought.title),
    ]),
  };
}

export default buildSearchPayload;
