/**
 * Pure helpers for importing a recipe from a web page, a video caption, pasted text or a
 * screenshot. Network and AI calls live in the /api/ai/recipe route; this file only reads.
 */

/** The recipe a site publishes for search engines (schema.org Recipe in JSON-LD). */
export type PageRecipe = {
  title: string;
  servings: number | null;
  minutes: number | null;
  ingredients: string[];
  steps: string[];
  proteinPerServing: string | null;
};

/** What the importer hands the recipe form. Quantities may be blank when the source gave none. */
export type RecipeDraft = {
  title: string;
  portions: number;
  minutes: number | null;
  proteinG: number | null;
  proteinEstimated: boolean;
  ingredients: Array<{ name: string; qty: string; unit: string }>;
  method: string;
  sourceUrl: string | null;
};

const decodeEntities = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

const clean = (s: unknown) =>
  typeof s === "string"
    ? decodeEntities(s.replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
    : "";

/** ISO 8601 duration ("PT1H15M", "P0DT0H40M") → minutes. */
export function isoDurationMinutes(d: unknown): number | null {
  if (typeof d !== "string") return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:\d+(?:\.\d+)?S)?)?$/i.exec(d.trim());
  if (!m) return null;
  const total = Math.round(Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0));
  return total > 0 ? total : null;
}

function servingsOf(y: unknown): number | null {
  const first = Array.isArray(y) ? y.find((v) => /\d/.test(String(v))) : y;
  const n = /(\d+)/.exec(String(first ?? ""));
  const v = n ? Number(n[1]) : NaN;
  return v >= 1 && v <= 100 ? v : null;
}

function stepsOf(ins: unknown): string[] {
  if (!ins) return [];
  if (typeof ins === "string") {
    // Some sites put the whole method in one string, with or without line breaks.
    return ins
      .split(/<\/?(?:p|li|br)[^>]*>|\n/i)
      .map(clean)
      .filter(Boolean);
  }
  if (Array.isArray(ins)) return ins.flatMap(stepsOf);
  if (typeof ins === "object") {
    const o = ins as Record<string, unknown>;
    if (o.itemListElement) {
      const inner = stepsOf(o.itemListElement);
      const name = clean(o.name);
      // A HowToSection: keep its name as a lead-in so "For the sauce" isn't lost.
      return name && o["@type"] === "HowToSection" && inner.length ? [`${name}:`, ...inner] : inner;
    }
    return [clean(o.text ?? o.name)].filter(Boolean);
  }
  return [];
}

const isRecipeNode = (n: unknown): n is Record<string, unknown> => {
  if (!n || typeof n !== "object") return false;
  const t = (n as Record<string, unknown>)["@type"];
  return t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"));
};

function findRecipeNode(node: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 6 || !node || typeof node !== "object") return null;
  if (isRecipeNode(node)) return node;
  const children = Array.isArray(node) ? node : [(node as Record<string, unknown>)["@graph"], (node as Record<string, unknown>).mainEntity];
  for (const c of children) {
    const hit = findRecipeNode(c, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** The schema.org Recipe embedded in a page, if it has one with ingredients. */
export function recipeFromJsonLd(html: string): PageRecipe | null {
  const blocks = html.matchAll(/<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, raw] of blocks) {
    let data: unknown;
    try {
      data = JSON.parse(raw.trim());
    } catch {
      continue;
    }
    const r = findRecipeNode(data);
    if (!r) continue;
    const ingredients = (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : Array.isArray(r.ingredients) ? r.ingredients : []).map(clean).filter(Boolean);
    if (!ingredients.length) continue;
    const total = isoDurationMinutes(r.totalTime);
    const parts = (isoDurationMinutes(r.prepTime) ?? 0) + (isoDurationMinutes(r.cookTime) ?? 0);
    const nutrition = r.nutrition as Record<string, unknown> | undefined;
    return {
      title: clean(r.name) || "Untitled recipe",
      servings: servingsOf(r.recipeYield),
      minutes: total ?? (parts || null),
      ingredients: ingredients.slice(0, 60),
      steps: stepsOf(r.recipeInstructions).slice(0, 60),
      proteinPerServing: clean(nutrition?.proteinContent) || null,
    };
  }
  return null;
}

/** <meta property="og:description" content="…"> and friends. */
export function metaContent(html: string, key: string): string {
  const re = new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${key.replace(/[.:]/g, "\\$&")}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  const content = tag ? /content\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag) : null;
  return clean(content?.[2] ?? content?.[3] ?? "");
}

/** Visible text of a page, for when there's no recipe data: drops scripts, styles, nav and footer. */
export function pageText(html: string, max = 15000): string {
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|li|h[1-6]|div|tr|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(body)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 1)
    .join("\n")
    .slice(0, max);
}

/** Readable text version of a page recipe, as the model's source material. */
export function pageRecipeText(r: PageRecipe): string {
  return [
    `Title: ${r.title}`,
    r.servings ? `Serves: ${r.servings}` : null,
    r.minutes ? `Total time: ${r.minutes} min` : null,
    r.proteinPerServing ? `Protein per serving (from the site): ${r.proteinPerServing}` : null,
    "Ingredients:",
    ...r.ingredients.map((i) => `- ${i}`),
    "Method:",
    ...r.steps.map((s, i) => `${i + 1}. ${s}`),
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

/** Fallback draft from page data alone (assistant off): ingredient lines kept whole, nothing converted. */
export function draftFromPageRecipe(r: PageRecipe, sourceUrl: string): RecipeDraft {
  return {
    title: r.title.slice(0, 120),
    portions: Math.min(12, r.servings ?? 2),
    minutes: r.minutes && r.minutes <= 600 ? r.minutes : null,
    proteinG: null,
    proteinEstimated: false,
    ingredients: r.ingredients.map((i) => ({ name: i.slice(0, 80), qty: "", unit: "" })),
    method: r.steps.join("\n").slice(0, 10000),
    sourceUrl,
  };
}

/** First http(s) link in some shared text, and the text without it. */
export function splitSharedLink(text: string): { url: string | null; rest: string } {
  const m = /https?:\/\/[^\s<>"']+/i.exec(text);
  if (!m) return { url: null, rest: text.trim() };
  const url = m[0].replace(/[),.;!?]+$/, "");
  return { url, rest: text.replace(m[0], " ").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim() };
}

export const isTikTok = (host: string) => host === "tiktok.com" || host.endsWith(".tiktok.com");

/** True for addresses a server-side fetch must never reach: loopback, private, link-local, metadata, etc. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const s = ip.toLowerCase();
  return s === "::" || s === "::1" || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe8") || s.startsWith("fe9") || s.startsWith("fea") || s.startsWith("feb") || s.startsWith("ff");
}
