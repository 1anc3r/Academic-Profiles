import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSite } from "./lib/content.mjs";
import { syncConfig } from "./lib/config.mjs";

const root = process.cwd();

const synced = syncConfig(root);
if (synced.warnings.length) {
  console.log(`配置提示（${synced.warnings.length}）：`);
  for (const w of synced.warnings) console.log(`  · ${w}`);
}
console.log(
  `✓ 已从 content/config.md 同步配置：${synced.cfg.people ? Object.keys(synced.cfg.people).length : 0} 人 · ${synced.cfg.groups.length} 流派 · ${synced.cfg.milestones.length} 个锚点`,
);

const { site, errors, warnings, cfg } = buildSite(root);

if (warnings.length) {
  console.log(`\n提示（${warnings.length}）：`);
  for (const w of warnings) console.log(`  · ${w}`);
}

if (errors.length) {
  console.error(`\n内容存在 ${errors.length} 处错误，构建终止：`);
  for (const e of errors) console.error(`  × ${e}`);
  process.exit(1);
}

const outDir = join(root, "src", "generated");
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, "site.json");
writeFileSync(outFile, JSON.stringify(site, null, 2) + "\n", "utf8");

const { stats } = site;
console.log(
  `✓ 解析 ${stats.persons} 份档案 → src/generated/site.json（${stats.persons} 人 · ${stats.groups} 流派 · ${stats.relations} 组关系（${stats.relationRecords} 条带类型关系记录）· ${stats.externalRelations} 条库外关联 · ${stats.chars.toLocaleString("zh-CN")} 字符 · 跨度 ${stats.spanStart}—${stats.spanLabel}）`,
);
console.log(`  关系口径：同一对人物只计 1 组关系；人物 relationCount = 库内唯一关联人物数`);
console.log(`  配置：${cfg.site.title} / ${cfg.site.discipline}`);
