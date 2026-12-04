"use client";

import { Link2, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { deleteRecipe, saveRecipe } from "@/app/actions/food";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/misc";
import { Chip, ViewTabs } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { RECIPE_STATUS_LABEL, type Ingredient, type Recipe } from "@/lib/meals";
import type { RecipeDraft } from "@/lib/recipe-import";
import { RecipeImport } from "./recipe-import";
import { RecipeView } from "./recipe-view";

type Filter = "all" | Recipe["status"] | "quick";
type Imported = { draft: RecipeDraft; notes: string[] };
type Editing = Recipe | "new" | Imported | null;

export function Recipes({ recipes, ai, openImport = false }: { recipes: Recipe[]; ai: { ready: boolean; message: string }; openImport?: boolean }) {
  const [viewing, setViewing] = useState<Recipe | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(openImport);
  const [filter, setFilter] = useState<Filter>("all");
  const shown = recipes.filter((r) => (filter === "all" ? true : filter === "quick" ? (r.minutes ?? 99) <= 20 : r.status === filter));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <ViewTabs
          label="Recipe filter"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "All", count: recipes.length },
            { value: "staple", label: "Staples", count: recipes.filter((r) => r.status === "staple").length },
            { value: "want_to_try", label: "Want to try", count: recipes.filter((r) => r.status === "want_to_try").length },
            { value: "cooked", label: "Cooked it", count: recipes.filter((r) => r.status === "cooked").length },
            { value: "quick", label: "Quick (≤20 min)" },
          ]}
        />
        <Button size="sm" className="ml-auto" onClick={() => setImporting(true)}>
          <Link2 size={14} aria-hidden />
          Import
        </Button>
        <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
          <Plus size={14} aria-hidden />
          New recipe
        </Button>
      </div>
      {!recipes.length ? (
        <EmptyState
          title="No recipes yet"
          action={
            <Button size="sm" onClick={() => setEditing("new")}>
              Add a recipe
            </Button>
          }
        />
      ) : shown.length ? (
        <ul className="flex flex-col divide-y divide-rule border-y border-rule">
          {shown.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => setViewing(r)} className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-sunken/40">
                <span className="min-w-0 flex-1 font-medium">{r.title}</span>
                <Chip>{RECIPE_STATUS_LABEL[r.status]}</Chip>
                <span className="text-small text-ink-2">
                  {r.portions} portion{r.portions === 1 ? "" : "s"}
                  {r.minutes ? ` · ${r.minutes} min` : ""}
                  {r.protein_g ? ` · ${r.protein_g}g protein` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-small text-ink-2">Nothing in this filter.</p>
      )}
      <RecipeView
        recipe={viewing}
        onClose={() => setViewing(null)}
        onEdit={(r) => {
          setViewing(null);
          setEditing(r);
        }}
      />
      <RecipeDialog value={editing} onClose={() => setEditing(null)} />
      <Dialog open={importing} onClose={() => setImporting(false)} title="Import a recipe">
        {importing ? (
          <RecipeImport
            ai={ai}
            onDraft={(draft, notes) => {
              setImporting(false);
              setEditing({ draft, notes });
            }}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

const isImported = (v: Editing): v is Imported => Boolean(v && typeof v === "object" && "draft" in v);

export function RecipeDialog({ value, onClose }: { value: Editing; onClose: () => void }) {
  const imported = isImported(value) ? value : undefined;
  const r = value && value !== "new" && !imported ? (value as Recipe) : undefined;
  return (
    <Dialog open={value !== null} onClose={onClose} title={r ? "Edit recipe" : imported ? "Check the imported recipe" : "New recipe"}>
      {value !== null ? <RecipeForm key={r?.id ?? (imported ? "import" : "new")} recipe={r} imported={imported} onClose={onClose} /> : null}
    </Dialog>
  );
}

const FIELDS = ["name", "qty", "unit"] as const;
const blank = (): Ingredient => ({ name: "", qty: "", unit: "" });

export function RecipeForm({ recipe, imported, onClose }: { recipe?: Recipe; imported?: Imported; onClose: () => void }) {
  const d = imported?.draft;
  const [title, setTitle] = useState(recipe?.title ?? d?.title ?? "");
  const [status, setStatus] = useState<Recipe["status"]>(recipe?.status ?? "want_to_try");
  const [portions, setPortions] = useState(recipe?.portions ?? d?.portions ?? 2);
  const [minutes, setMinutes] = useState(String(recipe?.minutes ?? d?.minutes ?? "") || "");
  const initialProtein = String(recipe?.protein_g ?? d?.proteinG ?? "") || "";
  const [protein, setProtein] = useState(initialProtein);
  const [ings, setIngs] = useState<Ingredient[]>(recipe?.ingredients.length ? recipe.ingredients : d?.ingredients.length ? d.ingredients : [blank()]);
  const [method, setMethod] = useState(recipe?.method ?? d?.method ?? "");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const { notify } = useToast();
  const cells = useRef<Array<Array<HTMLInputElement | null>>>([]);
  const focusAfter = useRef<[number, number] | null>(null);
  const setIng = (i: number, patch: Partial<Ingredient>) => setIngs(ings.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  // Focus a cell once a newly added row has rendered.
  useEffect(() => {
    if (!focusAfter.current) return;
    cells.current[focusAfter.current[0]]?.[focusAfter.current[1]]?.focus();
    focusAfter.current = null;
  }, [ings.length]);

  const focusCell = (row: number, col: number, caret: "start" | "end") => {
    const el = cells.current[row]?.[col];
    if (!el) return false;
    el.focus();
    const pos = caret === "start" ? 0 : el.value.length;
    el.setSelectionRange(pos, pos);
    return true;
  };

  /** Enter: finish this ingredient and start the next. →/← at the edge of a box: move between boxes. */
  const onCellKey = (row: number, col: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (e.key === "Enter") {
      e.preventDefault();
      if (row < ings.length - 1) focusCell(row + 1, 0, "end");
      else if (ings[row].name.trim()) {
        setIngs([...ings, blank()]);
        focusAfter.current = [row + 1, 0];
      }
      return;
    }
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    if (e.key === "ArrowRight" && atEnd) {
      const moved = col < FIELDS.length - 1 ? focusCell(row, col + 1, "start") : focusCell(row + 1, 0, "start");
      if (moved) e.preventDefault();
    } else if (e.key === "ArrowLeft" && atStart) {
      const moved = col > 0 ? focusCell(row, col - 1, "end") : focusCell(row - 1, FIELDS.length - 1, "end");
      if (moved) e.preventDefault();
    }
  };

  const cell = "h-9 rounded-sm border border-rule bg-surface px-2 text-small focus:border-ink focus:outline-none";

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveRecipe({
            id: recipe?.id,
            title,
            status,
            portions,
            minutes: minutes ? Number(minutes) : null,
            proteinG: protein ? Number(protein) : null,
            ingredients: ings.filter((i) => i.name.trim()),
            method: method || null,
            ...(d ? { sourceUrl: d.sourceUrl } : {}),
          });
          if (!r.ok) return setError(r.error);
          notify("Recipe saved");
          onClose();
        });
      }}
    >
      {imported?.notes.length ? (
        <div className="rounded-sm border border-rule px-3 py-2.5 text-small">
          <p className="font-medium">Check before saving</p>
          <ul className="mt-1 list-disc pl-4 text-ink-2">
            {imported.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field label="Name">{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required autoFocus={!imported} />}</Field>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as Recipe["status"])}>
              {Object.entries(RECIPE_STATUS_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Portions" hint={portions >= 2 ? "Leftovers → lunch" : undefined}>
          {(id, d) => <Input id={id} aria-describedby={d} type="number" min={1} max={12} value={portions} onChange={(e) => setPortions(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} />}
        </Field>
        <Field label="Minutes">{(id) => <Input id={id} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />}</Field>
        <Field label="Protein (g)" hint={d?.proteinEstimated && protein && protein === initialProtein ? "Estimate, whole batch" : undefined}>
          {(id, h) => <Input id={id} aria-describedby={h} inputMode="numeric" value={protein} onChange={(e) => setProtein(e.target.value.replace(/\D/g, ""))} />}
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-small font-medium">Ingredients</legend>
        <div className="grid grid-cols-[1fr_72px_72px_28px] gap-2 text-micro text-ink-2" aria-hidden>
          <span>Ingredient</span>
          <span>Amount</span>
          <span>Unit</span>
        </div>
        {ings.map((ing, i) => (
          <div key={i} className="grid grid-cols-[1fr_72px_72px_28px] gap-2">
            {FIELDS.map((f, j) => (
              <input
                key={f}
                ref={(el) => {
                  (cells.current[i] ??= [])[j] = el;
                }}
                aria-label={`${f === "name" ? "Ingredient" : f === "qty" ? "Amount" : "Unit"} ${i + 1}`}
                value={ing[f]}
                onChange={(e) => setIng(i, { [f]: e.target.value })}
                onKeyDown={onCellKey(i, j)}
                maxLength={f === "name" ? 80 : 20}
                enterKeyHint="next"
                className={cell}
              />
            ))}
            <IconButton
              label={`Remove ingredient ${i + 1}`}
              size="sm"
              className="self-center"
              onClick={() => setIngs(ings.length > 1 ? ings.filter((_, j) => j !== i) : [blank()])}
            >
              <X size={13} aria-hidden />
            </IconButton>
          </div>
        ))}
        <button type="button" onClick={() => setIngs([...ings, blank()])} className="self-start text-small text-ink-2 underline underline-offset-4 hover:text-ink">
          Add ingredient
        </button>
      </fieldset>
      <Field label="Method" hint="One step per line.">
        {(id, d) => <Textarea id={id} aria-describedby={d} value={method} onChange={(e) => setMethod(e.target.value)} maxLength={10000} className="min-h-32" />}
      </Field>
      {error ? <p className="text-small text-danger">{error}</p> : null}
      <div className="flex items-center gap-2 border-t border-rule pt-4">
        {recipe ? (
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => setConfirming(true)}>
            Delete
          </Button>
        ) : null}
        <Button type="submit" variant="primary" size="sm" className="ml-auto" pending={pending}>
          Save
        </Button>
      </div>
      {recipe ? (
        <ConfirmDialog
          open={confirming}
          onCancel={() => setConfirming(false)}
          pending={pending}
          title={`Delete “${recipe.title}”?`}
          body="It will also be removed from any planned dinners."
          onConfirm={() =>
            start(async () => {
              const r = await deleteRecipe(recipe.id);
              setConfirming(false);
              if (!r.ok) return setError(r.error);
              notify("Recipe deleted");
              onClose();
            })
          }
        />
      ) : null}
    </form>
  );
}
