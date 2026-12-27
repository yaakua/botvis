import type { APIRoute } from "astro";
import { SITE_URL, blogPostPath, getPublishedBlogPosts } from "../lib/blog";
import {
  docPath,
  docsIndexPath,
  getDocAlternates,
  getIndexAlternates,
  getPublishedDocs,
} from "../lib/docs";

const STATIC_PATHS = ["/", "/download/", "/atlas/", "/privacy/"];

function renderAlternates(alternates: ReadonlyArray<{ hrefLang: string; href: string }>): string {
  return alternates
    .map(
      (alt) => `    <xhtml:link rel="alternate" hreflang="${alt.hrefLang}" href="${alt.href}" />`,
    )
    .join("\n");
}

// Generated so each published blog post and doc page joins the sitemap on its own; drafts stay out.
export const GET: APIRoute = async () => {
  const [posts, docs] = await Promise.all([getPublishedBlogPosts(), getPublishedDocs()]);
  const paths = posts.length > 0 ? [...STATIC_PATHS, "/blog/"] : STATIC_PATHS;
  const indexAlternates = getIndexAlternates();

  const entries = [
    ...paths.map((path) => `  <url><loc>${new URL(path, SITE_URL)}</loc></url>`),
    ...posts.map((post) => {
      const lastModified = (post.data.updated ?? post.data.date).toISOString().slice(0, 10);
      return `  <url><loc>${new URL(blogPostPath(post), SITE_URL)}</loc><lastmod>${lastModified}</lastmod></url>`;
    }),
    ...(["en", "zh-CN"] as const).map(
      (locale) =>
        `  <url>\n    <loc>${new URL(docsIndexPath(locale), SITE_URL)}</loc>\n${renderAlternates(indexAlternates)}\n  </url>`,
    ),
    ...docs.map((doc) => {
      const lastModified = (doc.entry.data.updatedAt ?? doc.entry.data.publishedAt)
        .toISOString()
        .slice(0, 10);
      const alternates = getDocAlternates(doc.slug);
      return `  <url>\n    <loc>${new URL(docPath(doc.locale, doc.slug), SITE_URL)}</loc>\n    <lastmod>${lastModified}</lastmod>\n${renderAlternates(alternates)}\n  </url>`;
    }),
  ];

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.join("\n")}
</urlset>
`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
