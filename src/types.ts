export type Inline = { text: string; bold?: boolean };

export type Block =
  | { t: "p"; inl: Inline[] }
  | { t: "quote"; inl: Inline[] }
  | { t: "list"; ordered: boolean; items: { inl: Inline[] }[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] };

export interface SubSection {
  title: string;
  blocks: Block[];
  id: string;
}

export interface Section {
  key: string;
  title: string;
  blocks: Block[];
  subs: SubSection[];
}

export type RelationType = "origin" | "influence" | "collaboration" | "competition";

export interface Relation {
  slug: string;
  type: RelationType;
  note: string;
  dir: "toSelf" | "fromSelf" | "both";
  source: string;
  target: string;
}

/** 学术脉络里出现、但不在本库的人物：只列出，不建边。 */
export interface ExternalRelation {
  name: string;
  en: string;
  type: RelationType;
  note: string;
  query: string;
  url: string;
}

export interface TimelineEntry {
  year: string;
  age: string;
  event: string;
  significance: string;
  sortYear: number | null;
  span: boolean;
}

export interface Work {
  year: string;
  title: string;
  kind: string;
  summary: string;
  sortYear: number | null;
  representative?: boolean;
}

export interface RepresentativeWork {
  title: string;
  year: number | null;
}

/**
 * 人物轻量索引字段：列表、筛选、搜索、关系图与卡片需要的全部字段。
 * 由 scripts/build-content.mjs 写入 src/generated/index.json，随入口内联（约 60KB gzip），
 * 首页、关系网、对照候选、时间轴骨架只依赖它，不再等待整包人物正文。
 */
export interface PersonBase {
  slug: string;
  name: string;
  en: string;
  aliases: string[];
  pinyin: { full: string; initials: string };
  birth: number | null;
  death: number | null;
  yearsDisplay: string;
  yearsPending: boolean;
  group: string;
  periodId: string | null;
  oneLiner: string;
  /** 关系数：库内唯一关联人物数（同一对人物无论有几条带类型记录只计 1；与 stats.relations 同口径） */
  relationCount: number;
  chars: number;
  sourceFile: string;
  sectionsFound: Record<string, boolean>;
}

/** 首页卡片等纯索引场景使用：构建期补上著作数与卡片摘要，前端无需加载正文。 */
export interface PersonIndex extends PersonBase {
  workCount: number;
  /** oneLiner 为空时回退 context 前 90 字（与卡片展示逻辑一致，构建期算好）。 */
  cardLine: string;
  /** 库外关联条数（构建期汇总，避免为了计数加载 externalRelations）。 */
  externalCount: number;
}

/**
 * 人物档案正文（全站数据体积的约 87%）：构建期按人物拆成 public/data/p/<slug>.json
 * （每人约 23–76KB raw、中位约 38KB；gzip 约 5–26KB、中位约 10KB），进入人物页或需要某人的关系/对照/年表时按需加载，
 * 见 data.tsx 的 loadPersonDetail()。任何页面都不再下载全量正文。
 */
export interface PersonDetails {
  representative: RepresentativeWork[];
  quote: { text: string; source: string; paraphrased: boolean };
  context: string;
  coreQuestion: string;
  coreContribution: string;
  /** 核心问题逐条（保留原始条目顺序，供对照表按编号展示） */
  coreQuestions: string[];
  /** 核心贡献逐条（保留原始条目顺序，供对照表按编号展示） */
  coreContributions: string[];
  sections: Section[];
  timeline: TimelineEntry[];
  works: Work[];
  thoughts: SubSection[];
  relations: {
    origins: Relation[];
    influences: Relation[];
    collaborations: Relation[];
    competitions: Relation[];
  };
  externalRelations: {
    origins: ExternalRelation[];
    influences: ExternalRelation[];
    collaborations: ExternalRelation[];
    competitions: ExternalRelation[];
  };
}

/** 完整人物档案 = 轻量索引 + 正文。人物详情、时间轴、对照、关系面板使用。 */
export interface Person extends PersonIndex, PersonDetails {}

/**
 * 时间轴图表只用到人物的索引字段 + 著作的年份/书名/代表著作标记。
 * 构建期把 100 人的这部分压成 public/data/timeline.json（约 54KB raw / 20KB gzip），
 * 避免为了画图加载全部人物正文；选中某人后再单独拉取其正文用于右侧面板。
 */
export type TimelineWorkTuple = [year: string, title: string, sortYear: number | null, representative?: 1];

export interface TimelinePayload {
  works: Record<string, TimelineWorkTuple[]>;
}

export interface TimelineChartWork {
  year: string;
  title: string;
  sortYear: number | null;
  representative?: boolean;
}

export type TimelineChartPerson = PersonIndex & { works: TimelineChartWork[] };

export interface Period {
  id: string;
  name: string;
  short?: string;
  start: number;
  end: number;
  color: string;
}

export interface Group {
  id: string;
  name: string;
  color: string;
}

export interface Milestone {
  year: number;
  label: string;
}

export interface Edge {
  type: RelationType;
  source: string;
  target: string;
  note: string;
}

export interface Site {
  site: {
    title: string;
    titleEn: string;
    discipline: string;
    disciplineEn: string;
    tagline: string;
    description: string;
  };
  periods: Period[];
  milestones: Milestone[];
  groups: Group[];
  stats: {
    persons: number;
    groups: number;
    /** 关系数：库内唯一人物对（无向、跨类型合并）——首页、关系网「组关系」、人物 relationCount 的统一口径 */
    relations: number;
    /** 原始带类型关系记录数（type|source|target 去重后的边；同一对人物可有多条） */
    relationRecords: number;
    externalRelations: number;
    chars: number;
    spanStart: number;
    spanLabel: string;
    yearMin: number;
    yearMax: number;
  };
  people: Person[];
  edges: Edge[];
}

/**
 * 首屏轻量站点数据：与 Site 同构，但 people 只含索引字段。
 * dataVersion 是构建期对全部数据文件内容计算的短哈希，用于给 public/data/*.json
 * 追加 ?v=... 缓存版本（文件本身不带哈希，必须靠它做缓存失效）。
 */
export type SiteIndex = Omit<Site, "people"> & { people: PersonIndex[]; dataVersion: string };

export type RelationKey = "origins" | "influences" | "collaborations" | "competitions";
