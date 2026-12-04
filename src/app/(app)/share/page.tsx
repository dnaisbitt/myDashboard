import type { Metadata } from "next";
import { Suspense } from "react";
import { PageFrame, PageHeader } from "@/components/shell/page-header";
import { ShareSwitch } from "@/components/share/share-switch";
import { ListSkeleton } from "@/components/tasks/list-skeleton";
import { aiStatusMessage, resolveAiStatus } from "@/lib/ai/provider";
import { getClock } from "@/lib/data/viewer";
import { splitSharedLink } from "@/lib/recipe-import";

export const metadata: Metadata = { title: "Shared to LifeOS" };

/** Target of the Android share sheet (via /share-target) and the assistant's "from a message" and recipe links. */
export default function SharePage({ searchParams }: PageProps<"/share">) {
  return (
    <PageFrame>
      <PageHeader title="Add from a share" lede="Share a recipe (link, TikTok or screenshot) or a message with dates in it, and LifeOS reads it. You check what goes in." />
      <Suspense fallback={<ListSkeleton rows={4} />}>
        <ShareContent searchParams={searchParams} />
      </Suspense>
    </PageFrame>
  );
}

async function ShareContent({ searchParams }: { searchParams: PageProps<"/share">["searchParams"] }) {
  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  // Android puts the message in "text" (sometimes "title"); keep any link too.
  const shared = [pick("title"), pick("text"), pick("url")]
    .map((s) => s.trim())
    .filter((s, i, all) => s && all.indexOf(s) === i)
    .join("\n")
    .slice(0, 6000);
  const image = pick("image") === "1" ? "1" : pick("image") === "dropped" ? "dropped" : null;
  const { url, rest } = splitSharedLink(shared);
  // A link with little else, or an image, is most likely a recipe; a longer message is dates.
  const mode = pick("mode") === "recipe" || image || (url && rest.length < 200) ? "recipe" : "events";
  const { profile, tz } = await getClock();
  const status = resolveAiStatus(profile.ai_enabled);
  return (
    <ShareSwitch
      initialMode={mode}
      shared={shared}
      link={url ?? ""}
      rest={rest}
      image={image}
      fromShare={Boolean(shared || image === "1")}
      ai={{ ready: status.state === "ready", message: aiStatusMessage(status) }}
      tz={tz}
    />
  );
}
