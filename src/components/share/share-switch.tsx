"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RecipeForm } from "@/components/body/recipes";
import { RecipeImport } from "@/components/body/recipe-import";
import { Segmented } from "@/components/ui/segmented";
import type { RecipeDraft } from "@/lib/recipe-import";
import { ShareImport } from "./share-import";

type Mode = "events" | "recipe";

/** What was shared decides the starting mode (a link or image → recipe); either can be switched to. */
export function ShareSwitch({
  initialMode,
  shared,
  link,
  rest,
  image,
  fromShare,
  ai,
  tz,
}: {
  initialMode: Mode;
  shared: string;
  link: string;
  rest: string;
  image: "1" | "dropped" | null;
  fromShare: boolean;
  ai: { ready: boolean; message: string };
  tz: string;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [imported, setImported] = useState<{ draft: RecipeDraft; notes: string[] } | null>(null);
  const router = useRouter();

  return (
    <div className="flex flex-col gap-6">
      <Segmented
        label="What to add"
        value={mode}
        onChange={setMode}
        options={[
          { value: "recipe", label: "Recipe" },
          { value: "events", label: "Dates and times" },
        ]}
      />
      {mode === "events" ? (
        <ShareImport initialText={shared} fromShare={fromShare && initialMode === "events"} aiReady={ai.ready} aiMessage={ai.message} tz={tz} />
      ) : imported ? (
        <section className="flex max-w-[640px] flex-col gap-4">
          <h2 className="font-display text-title">Check the imported recipe</h2>
          <RecipeForm imported={imported} onClose={() => router.push("/body/recipes")} />
        </section>
      ) : (
        <div className="flex max-w-[640px] flex-col gap-3">
          {image === "dropped" ? <p className="text-small text-danger">The image didn&apos;t come through. Choose it again below.</p> : null}
          <RecipeImport
            ai={ai}
            initialUrl={link}
            initialText={link ? rest : shared}
            sharedImage={image === "1"}
            autoRun={fromShare && initialMode === "recipe"}
            onDraft={(draft, notes) => setImported({ draft, notes })}
          />
        </div>
      )}
    </div>
  );
}
