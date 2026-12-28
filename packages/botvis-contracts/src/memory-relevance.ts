const STOP_WORDS = new Set(
  "the an and or to of is in on at my me for from with use can how do you your are was it this that please help check show tell about what we our project bot hello hi thanks status now should have has 帮我 我们 请问 怎样 怎么 如何 什么 这个 一下 可以 需要 使用 记住 项目 相关 你好 今天 进行".split(
    " ",
  ),
);

// Local bilingual concept features complement exact terms and CJK bigrams without an embedding service.
export const MEMORY_CONCEPTS = [
  {
    topic: "delivery/deployment",
    pattern: /部署|上线|发布|发版|\b(?:deploy(?:ment|ing|s|ed)?|rollouts?|release[sd]?)\b/u,
  },
  {
    topic: "access/authentication",
    pattern: /登录|鉴权|认证|登入|\b(?:login|oauth|auth|authentication|sign in)\b/u,
  },
  {
    topic: "delivery/build",
    pattern: /构建|编译|打包|\b(?:builds?|compile|compilation|packaging)\b/u,
  },
  { topic: "development/testing", pattern: /测试|单测|\b(?:tests?|testing|vitest|jest)\b/u },
  { topic: "delivery/rollback", pattern: /回滚|回退|\b(?:rollback|revert)\b/u },
  { topic: "data/backup", pattern: /备份|备援|\b(?:backups?|back up)\b/u },
  { topic: "data/database", pattern: /数据库|\b(?:databases?|postgresql|mysql|sqlite)\b/u },
  { topic: "seo/indexing", pattern: /索引|收录|\b(?:indexing|indexed)\b/u },
];

function features(raw: string) {
  const text = raw.normalize("NFKC").toLowerCase();
  const terms = new Set<string>();
  for (const token of text.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+/gu,
  ) ?? []) {
    if (token.length < 2 || STOP_WORDS.has(token)) continue;
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(token)) {
      for (let i = 1; i < token.length; i++) {
        const pair = token.slice(i - 1, i + 1);
        if (!STOP_WORDS.has(pair)) terms.add(pair);
      }
    } else terms.add(token);
  }
  for (const [index, { pattern }] of MEMORY_CONCEPTS.entries()) {
    if (pattern.test(text)) terms.add("#" + index);
  }
  return terms;
}

export function memoryRelevance(query: string, mode: "search" | "automatic" = "search") {
  const terms = features(query.slice(0, 4096));
  return (text: string) => {
    if (!terms.size) return 0;
    const candidate = features(text.slice(0, 8192));
    let overlap = 0;
    let match = "";
    for (const term of terms) {
      if (!candidate.has(term)) continue;
      overlap++;
      match = term;
    }
    // A single shared CJK bigram in a longer sentence is too weak for automatic injection.
    if (
      mode === "automatic" &&
      terms.size > 1 &&
      candidate.size > 1 &&
      overlap === 1 &&
      /\p{Script=Han}/u.test(match)
    )
      return 0;
    return overlap ? overlap / Math.sqrt(terms.size * candidate.size) : 0;
  };
}
