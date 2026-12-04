import { NextResponse } from "next/server";

/**
 * Fallback for the share sheet when the service worker isn't running (first launch, or
 * cleared). Text fields go on to /share; an image can't be kept without the worker, so the
 * page is told one was dropped and asks for it again.
 */
export async function POST(req: Request) {
  const params = new URLSearchParams();
  try {
    const form = await req.formData();
    for (const key of ["title", "text", "url"]) {
      const v = form.get(key);
      if (typeof v === "string" && v.trim()) params.set(key, v.slice(0, 6000));
    }
    const image = form.get("image");
    if (image && typeof image !== "string" && image.size > 0) params.set("image", "dropped");
  } catch {
    // Fall through to an empty /share.
  }
  return NextResponse.redirect(new URL(`/share?${params.toString()}`, req.url), 303);
}

export function GET(req: Request) {
  return NextResponse.redirect(new URL("/share", req.url), 303);
}
