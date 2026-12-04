import { NextResponse } from "next/server";
import { z } from "zod";
import { describeAiError } from "@/lib/ai/anthropic";
import { recordUsage } from "@/lib/ai/budget";
import { guardAiRequest, sameOrigin } from "@/lib/ai/guard";
import { RECIPE_RULES, RECIPE_SCHEMA, recipePrompt } from "@/lib/ai/prompts";
import type { AiImage } from "@/lib/ai/provider";
import { draftFromPageRecipe, isTikTok, metaContent, pageRecipeText, pageText, recipeFromJsonLd, type RecipeDraft } from "@/lib/recipe-import";
import { FetchRefused, fetchPublicText } from "@/lib/safe-fetch";

export const maxDuration = 60;

const bodySchema = z
  .object({
    url: z.string().trim().max(2000).url("That doesn't look like a link.").optional().or(z.literal("")),
    text: z.string().trim().max(12000, "That text is too long (12,000 characters max).").optional(),
    image: z
      .object({
        mediaType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
        data: z.string().max(4_000_000, "That image is too large."),
      })
      .optional(),
  })
  .refine((b) => b.url || (b.text && b.text.length >= 10) || b.image, "Add a link, paste the recipe, or choose a screenshot.");

const resultSchema = z.object({
  isRecipe: z.boolean(),
  title: z.string().trim().max(200),
  portions: z.number().int(),
  minutes: z.number().int().nullable(),
  proteinG: z.number().int().nullable(),
  proteinFromSource: z.boolean(),
  ingredients: z.array(z.object({ name: z.string(), qty: z.string(), unit: z.string() })).max(80),
  steps: z.array(z.string()).max(80),
  notes: z.array(z.string()).max(6),
});

type Source = { label: string; text: string };
type Gathered = { sources: Source[]; pageRecipe: ReturnType<typeof recipeFromJsonLd>; finalUrl: string; via: string; problem: string | null };

/** Read whatever a link offers: a site's own recipe data, a TikTok caption, or the page text. */
async function gather(url: string): Promise<Gathered> {
  const out: Gathered = { sources: [], pageRecipe: null, finalUrl: url, via: "", problem: null };
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (isTikTok(host)) {
      // TikTok pages need JavaScript; its public oEmbed endpoint returns the caption.
      const o = await fetchPublicText(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, { accept: "application/json" });
      const j = JSON.parse(o.text) as { title?: string; author_name?: string };
      const caption = (j.title ?? "").trim();
      out.via = "the TikTok caption";
      if (caption.length > 20) out.sources.push({ label: "tiktok caption", text: `${caption}${j.author_name ? `\n(by ${j.author_name})` : ""}` });
      else out.problem = "That TikTok's caption doesn't include the recipe. Add a screenshot of the recipe (on screen or in the comments) or paste it.";
      return out;
    }
    const page = await fetchPublicText(url);
    out.finalUrl = page.url;
    const r = recipeFromJsonLd(page.text);
    if (r) {
      out.pageRecipe = r;
      out.via = "the recipe on the page";
      out.sources.push({ label: "recipe data from the web page", text: pageRecipeText(r) });
      return out;
    }
    const title = metaContent(page.text, "og:title") || /<title[^>]*>([^<]*)/i.exec(page.text)?.[1]?.trim() || "";
    const desc = metaContent(page.text, "og:description") || metaContent(page.text, "description");
    const body = pageText(page.text);
    const text = [title && `Title: ${title}`, desc && `Description: ${desc}`, body].filter(Boolean).join("\n\n");
    out.via = "the page text";
    if (text.length > 40) out.sources.push({ label: "web page text", text });
    else out.problem = "Couldn't find a recipe on that page. Paste the recipe text or add a screenshot.";
  } catch (e) {
    out.problem =
      e instanceof FetchRefused
        ? `${e.message} Paste the recipe text or add a screenshot instead.`
        : "Couldn't open that link. Paste the recipe text or add a screenshot instead.";
    if (!(e instanceof FetchRefused)) console.error("recipe fetch", e);
  }
  return out;
}

/**
 * Turns a link, pasted text or a screenshot into a recipe draft. Nothing is saved here:
 * the draft opens in the recipe form for the user to check and save. Only the source
 * is sent to the model, none of the user's LifeOS data.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad_request", message: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const { url, text, image } = parsed.data;

  const guard = await guardAiRequest();
  if (!guard.ok && guard.response.status === 401) return guard.response;

  const g: Gathered = url ? await gather(url) : { sources: [], pageRecipe: null, finalUrl: "", via: "", problem: null };
  const sourceUrl = url ? g.finalUrl || url : null;

  // Assistant off or over budget: a site's own recipe data still imports, just unconverted.
  if (!guard.ok) {
    if (g.pageRecipe && sourceUrl) {
      const body = (await guard.response.json()) as { message?: string };
      return NextResponse.json({
        draft: draftFromPageRecipe(g.pageRecipe, sourceUrl),
        notes: [`${body.message ?? "The assistant is unavailable."} Imported the page's recipe as written, without converting units or estimating protein.`],
        via: g.via,
      });
    }
    return guard.response;
  }

  const sources = [...g.sources];
  if (text) sources.push({ label: "pasted text", text });
  if (!sources.length && !image) return NextResponse.json({ error: "no_source", message: g.problem ?? "Nothing to read." }, { status: 422 });

  try {
    const prompt = recipePrompt(sources, Boolean(image));
    const res = await guard.provider.generate({
      system: { rules: RECIPE_RULES, context: "Units: metric (UK). Oven temperatures in °C." },
      messages: [
        {
          role: "user",
          content: image ? [{ type: "image", mediaType: image.mediaType, data: image.data } satisfies AiImage, { type: "text", text: prompt }] : prompt,
        },
      ],
      maxOutputTokens: 6000,
      effort: "low",
      jsonSchema: RECIPE_SCHEMA as unknown as Record<string, unknown>,
    });
    await recordUsage(guard.supabase, "chat", res.model, res.usage);
    if (res.stopReason === "refusal") return NextResponse.json({ error: "refused", message: "The assistant declined to read that." }, { status: 502 });

    let json: unknown;
    try {
      json = JSON.parse(res.text);
    } catch {
      return NextResponse.json({ error: "bad_output", message: "The answer came back incomplete. Try again." }, { status: 502 });
    }
    const r = resultSchema.safeParse(json);
    if (!r.success) return NextResponse.json({ error: "bad_output", message: "The answer didn't have the expected shape. Try again." }, { status: 502 });
    const v = r.data;
    if (!v.isRecipe || !v.ingredients.length) {
      return NextResponse.json(
        { error: "not_a_recipe", message: [g.problem, v.notes[0] ?? "Couldn't find a recipe in that."].filter(Boolean).join(" ") },
        { status: 422 },
      );
    }

    const draft: RecipeDraft = {
      title: (v.title || "Untitled recipe").slice(0, 120),
      portions: Math.max(1, Math.min(12, v.portions || 2)),
      minutes: v.minutes && v.minutes > 0 && v.minutes <= 600 ? v.minutes : null,
      proteinG: v.proteinG !== null && v.proteinG >= 0 && v.proteinG <= 500 ? v.proteinG : null,
      proteinEstimated: !v.proteinFromSource,
      ingredients: v.ingredients
        .filter((i) => i.name.trim())
        .slice(0, 60)
        .map((i) => ({ name: i.name.trim().slice(0, 80), qty: i.qty.trim().slice(0, 20), unit: i.unit.trim().slice(0, 20) })),
      method: v.steps.map((s) => s.trim()).filter(Boolean).join("\n").slice(0, 10000),
      sourceUrl: sourceUrl?.slice(0, 2000) ?? null,
    };
    const notes = [...(g.problem && image ? [] : g.problem ? [g.problem] : []), ...v.notes.map((n) => n.slice(0, 300))].slice(0, 4);
    return NextResponse.json({ draft, notes, via: image ? (sources.length ? `${g.via || "the text"} and the screenshot` : "the screenshot") : g.via || "the text" });
  } catch (e) {
    console.error("recipe import", e);
    const { status, message } = describeAiError(e);
    return NextResponse.json({ error: "provider", message }, { status });
  }
}
