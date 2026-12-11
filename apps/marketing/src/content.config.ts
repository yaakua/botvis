import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const blog = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/blog" }),
  schema: z.object({
    title: z.string(),
    // One-line summary: the meta description and the blog index blurb.
    description: z.string(),
    date: z.coerce.date(),
    updated: z.coerce.date().optional(),
    author: z.string().default("Kirill Gurianov"),
    // Drafts render in `astro dev` only; production builds and the sitemap skip them.
    draft: z.boolean().default(false),
    // Dev-only label for a draft that is ready to publish.
    releaseCandidate: z.boolean().default(false),
    // `run-in`: each h2 sits at the start of its first paragraph, like "Heading. Text...".
    headings: z.enum(["block", "run-in"]).default("block"),
  }),
});

const docs = defineCollection({
  loader: glob({ pattern: "{en,zh-CN}/*.md", base: "../../docs/user" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.enum(["guide", "design", "blog"]).default("guide"),
    section: z
      .enum([
        "getting-started",
        "core-concepts",
        "workflows",
        "mobile-remote",
        "security",
        "reference",
      ])
      .default("getting-started"),
    tags: z.array(z.string()).default([]),
    publishedAt: z.coerce.date(),
    updatedAt: z.coerce.date().optional(),
    author: z.string().default("Botvis Team"),
    cover: z.string().optional(),
    coverAlt: z.string().optional(),
    draft: z.boolean().default(false),
    featured: z.boolean().default(false),
    order: z.number().default(100),
  }),
});

export const collections = { blog, docs };
