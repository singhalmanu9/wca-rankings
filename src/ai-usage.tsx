// The "How AI is used on this site" page: content/ai-usage.md rendered as an
// article. Loaded on demand, so the markdown parser stays out of the main bundle.

import { marked } from "marked";
import { useEffect, useMemo, useState } from "preact/hooks";
import source from "../content/ai-usage.md?raw";

interface Article {
  title: string;
  updated?: string;
  html: string;
  sections: { id: string; text: string }[];
}

/** Splits off the `key: value` block between the leading `---` lines. */
function frontMatter(md: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  if (!m) return { data: {}, body: md };
  const data: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (kv) data[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, "");
  }
  return { data, body: md.slice(m[0].length) };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "section";

function parse(md: string): Article {
  const { data, body } = frontMatter(md);
  const root = document.createElement("div");
  root.innerHTML = marked.parse(body, { async: false, gfm: true });

  // Section ids for the "On this page" list.
  const sections: Article["sections"] = [];
  const used = new Set<string>();
  for (const h of root.querySelectorAll("h2")) {
    let id = slug(h.textContent ?? "");
    for (let i = 2; used.has(id); i++) id = `${slug(h.textContent ?? "")}-${i}`;
    used.add(id);
    h.id = id;
    sections.push({ id, text: h.textContent ?? "" });
  }

  // The first quote starting with "TL;DR" becomes the summary box.
  const tldr = [...root.querySelectorAll("blockquote")].find((q) => /^\s*TL;DR\b/i.test(q.textContent ?? ""));
  if (tldr) {
    tldr.className = "tldr";
    const first = tldr.querySelector("p");
    if (first) first.innerHTML = first.innerHTML.replace(/^\s*(?:<strong>)?TL;DR:?(?:<\/strong>)?:?\s*/i, "");
    tldr.insertAdjacentHTML("afterbegin", '<strong class="tldr-label">TL;DR</strong>');
  }

  // Links to other sites open in a new tab.
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')) {
    a.target = "_blank";
    a.rel = "noopener";
  }

  return { title: data.title ?? "How AI is used on this site", updated: data.updated, html: root.innerHTML, sections };
}

/** The section whose heading was last scrolled past. */
function useActiveSection(ids: string[]): string | undefined {
  const [active, setActive] = useState(ids[0]);
  useEffect(() => {
    const onScroll = () => {
      let current = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < 120) current = id;
      }
      // Short last sections never reach the top: at the bottom, the last one counts.
      if (ids.length && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = ids[ids.length - 1];
      setActive(current);
    };
    onScroll();
    addEventListener("scroll", onScroll, { passive: true });
    return () => removeEventListener("scroll", onScroll);
  }, [ids.join("|")]);
  return active;
}

export function AiUsage({ onBack }: { onBack: () => void }) {
  const article = useMemo(() => parse(source), []);
  const active = useActiveSection(article.sections.map((s) => s.id));
  const updated =
    article.updated &&
    new Date(article.updated + "T00:00:00Z").toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" });

  // Plain #anchors would trip the rankings' shared-link hash handling.
  const jump = (e: Event, id: string) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div class="post-layout">
      {article.sections.length > 1 && (
        <nav class="toc" aria-label="On this page">
          <h4>On this page</h4>
          {article.sections.map((s) => (
            <a key={s.id} href={`#${s.id}`} class={s.id === active ? "on" : undefined} onClick={(e) => jump(e, s.id)}>
              {s.text}
            </a>
          ))}
        </nav>
      )}
      <article class="post">
        <p class="kicker">AI usage</p>
        <h1>{article.title}</h1>
        {updated && <p class="byline">Updated {updated}</p>}
        <div class="prose" dangerouslySetInnerHTML={{ __html: article.html }} />
        <div class="post-foot">
          <button type="button" class="link-btn" onClick={onBack}>
            ← Back to rankings
          </button>
        </div>
      </article>
    </div>
  );
}
