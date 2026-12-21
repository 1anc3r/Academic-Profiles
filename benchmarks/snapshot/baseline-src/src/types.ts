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

export interface Person {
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
  representative: RepresentativeWork[];
  quote: { text: string; source: string; paraphrased: boolean };
  oneLiner: string;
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
  /** 关系数：库内唯一关联人物数（同一对人物无论有几条带类型记录只计 1；与 stats.relations 同口径） */
  relationCount: number;
  chars: number;
  sourceFile: string;
  sectionsFound: Record<string, boolean>;
}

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

export type RelationKey = "origins" | "influences" | "collaborations" | "competitions";
