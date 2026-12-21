import { pinyin } from "pinyin-pro";

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/;

/**
 * 把中文姓名转成无声调拼音。
 * `full` 用空格分隔每个音节（"he bo te xi meng"），`initials` 取每个音节首字母（"hbtxm"），
 * 与 site.config.json 里人工填写的既有格式保持一致；英文、间隔号、连字符等非汉字一律忽略。
 */
export function pinyinOf(name) {
  const han = [...String(name ?? "")].filter((ch) => HAN.test(ch)).join("");
  if (!han) return { full: "", initials: "" };
  const syllables = pinyin(han, { toneType: "none", type: "array", v: true, nonZh: "removed" })
    .map((syllable) => String(syllable).toLowerCase().replace(/[^a-z]/g, ""))
    .filter(Boolean);
  if (!syllables.length) return { full: "", initials: "" };
  return {
    full: syllables.join(" "),
    initials: syllables.map((syllable) => syllable[0]).join(""),
  };
}
