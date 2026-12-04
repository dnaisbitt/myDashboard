"use client";

import { ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Spinner } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import type { RecipeDraft } from "@/lib/recipe-import";

type Picked = { mediaType: "image/jpeg"; data: string; preview: string; name: string };

/** Shrink a photo to at most 1600px on its long edge as JPEG: plenty to read text, small to send. */
async function prepareImage(blob: Blob, name: string): Promise<Picked> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const url = canvas.toDataURL("image/jpeg", 0.85);
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), preview: url, name };
}

/** The image shared into LifeOS from another app, parked by the service worker. Read once. */
export async function takeSharedImage(): Promise<Blob | null> {
  if (!("caches" in window)) return null;
  const cache = await caches.open("lifeos-share");
  const res = await cache.match("/shared-image");
  if (!res) return null;
  const blob = await res.blob();
  await cache.delete("/shared-image");
  return blob;
}

/**
 * Link, pasted text or screenshot → recipe draft (via /api/ai/recipe). Nothing is saved
 * here; the draft goes to the recipe form for checking.
 */
export function RecipeImport({
  ai,
  onDraft,
  initialUrl = "",
  initialText = "",
  sharedImage = false,
  autoRun = false,
}: {
  ai: { ready: boolean; message: string };
  onDraft: (draft: RecipeDraft, notes: string[]) => void;
  initialUrl?: string;
  initialText?: string;
  sharedImage?: boolean;
  autoRun?: boolean;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [text, setText] = useState(initialText);
  const [image, setImage] = useState<Picked | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ran = useRef(false);

  async function read(img = image) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/ai/recipe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: url.trim() || undefined,
          text: text.trim() || undefined,
          image: img ? { mediaType: img.mediaType, data: img.data } : undefined,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message ?? "Couldn't read that recipe.");
      onDraft(j.draft as RecipeDraft, (j.notes as string[]) ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that recipe.");
    } finally {
      setLoading(false);
    }
  }

  // Shared into LifeOS: that's the request, so pick up any shared image and read straight away.
  useEffect(() => {
    if (ran.current || !(autoRun || sharedImage)) return;
    ran.current = true;
    (async () => {
      let img: Picked | null = null;
      if (sharedImage) {
        const blob = await takeSharedImage().catch(() => null);
        if (blob) {
          img = await prepareImage(blob, "Shared image").catch(() => null);
          setImage(img);
        }
      }
      if (autoRun && (ai.ready || initialUrl) && (img || initialUrl || initialText.trim().length >= 10)) await read(img);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canRead = Boolean(url.trim() || text.trim().length >= 10 || image);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canRead && !loading) read();
      }}
    >
      <Field label="Link" hint="A recipe website, or a TikTok whose caption has the recipe.">
        {(id, h) => <Input id={id} aria-describedby={h} type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} autoFocus={!initialUrl} />}
      </Field>
      {ai.ready ? (
        <>
          <Field label="Or paste the recipe">
            {(id) => <Textarea id={id} value={text} onChange={(e) => setText(e.target.value)} maxLength={12000} className="min-h-24" />}
          </Field>
          <div className="flex flex-col gap-2">
            <span className="text-small font-medium">Or a screenshot</span>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              className="sr-only"
              aria-label="Choose a screenshot"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                if (f.size > 20_000_000) return setError("That image is over 20 MB.");
                setError(null);
                setImage(await prepareImage(f, f.name).catch(() => null));
              }}
            />
            {image ? (
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a data URL */}
                <img src={image.preview} alt="Screenshot to read the recipe from" className="h-20 w-auto rounded-sm border border-rule" />
                <span className="min-w-0 flex-1 truncate text-small text-ink-2">{image.name}</span>
                <IconButton label="Remove screenshot" size="sm" onClick={() => setImage(null)}>
                  <X size={13} aria-hidden />
                </IconButton>
              </div>
            ) : (
              <Button size="sm" className="self-start" onClick={() => fileInput.current?.click()}>
                <ImagePlus size={14} aria-hidden />
                Choose image
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="text-small text-ink-2">
          {ai.message} Recipe websites still import, as written. Captions, pasted text and screenshots need the assistant.
        </p>
      )}
      {error ? <p className="text-small text-danger">{error}</p> : null}
      {loading ? (
        <p className="flex items-center gap-2 text-small text-ink-2">
          <Spinner /> Reading the recipe…
        </p>
      ) : null}
      <div className="flex flex-col gap-2 border-t border-rule pt-4">
        <Button type="submit" variant="primary" className="self-start" pending={loading} disabled={!canRead || (!ai.ready && !url.trim())}>
          Read recipe
        </Button>
        {ai.ready ? <p className="text-micro text-ink-3">Only the link&apos;s content, text or image is sent to the assistant. Units are converted to metric and protein is estimated if the recipe doesn&apos;t say.</p> : null}
      </div>
    </form>
  );
}
