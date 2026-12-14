import { useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileText,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { JotSummary, PlannerStatus, PlanSummary, SpecSummary } from "@shared/types";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type WorkspaceView =
  | { kind: "jot"; slug: string | null }
  | { kind: "plan"; name: string; path: string }
  | { kind: "spec"; name: string; path: string };

interface LeftSidebarProps {
  jots: JotSummary[];
  plans: PlanSummary[];
  specs: SpecSummary[];
  planner: PlannerStatus | null;
  view: WorkspaceView;
  maxWords: number;
  onSelectJot: (slug: string) => void;
  onNewJot: () => void;
  onDeleteJot: (slug: string) => void;
  onSelectPlan: (plan: PlanSummary) => void;
  onNewPlan: () => void;
  onSelectSpec: (spec: SpecSummary) => void;
  onInitPlanner: () => void;
  initializingPlanner: boolean;
}

function Section({
  title,
  icon,
  count,
  action,
  defaultOpen = true,
  children,
}: {
  title: string;
  icon: ReactNode;
  count?: number;
  action?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="py-1">
      <div className="group flex items-center justify-between px-2 py-1">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500 hover:text-stone-800"
        >
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {icon}
          <span>{title}</span>
          {typeof count === "number" && (
            <span className="ml-0.5 rounded bg-stone-200/70 px-1 font-mono text-[10px] font-normal text-stone-600">
              {count}
            </span>
          )}
        </button>
        {action}
      </div>
      {open && <div className="space-y-px px-1.5">{children}</div>}
    </section>
  );
}

function TaskProgress({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  const pct = Math.round((done / total) * 100);
  const complete = done === total;
  return (
    <span className="flex items-center gap-1.5" title={`${done}/${total} tasks done`}>
      <span className="h-1 w-10 overflow-hidden rounded-full bg-stone-200">
        <span
          className={cn("block h-full rounded-full", complete ? "bg-emerald-500" : "bg-amber-500")}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className={cn("font-mono text-[10px]", complete ? "text-emerald-600" : "text-stone-500")}>
        {done}/{total}
      </span>
    </span>
  );
}

export function LeftSidebar({
  jots,
  plans,
  specs,
  planner,
  view,
  maxWords,
  onSelectJot,
  onNewJot,
  onDeleteJot,
  onSelectPlan,
  onNewPlan,
  onSelectSpec,
  onInitPlanner,
  initializingPlanner,
}: LeftSidebarProps) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const filteredJots = useMemo(
    () =>
      q
        ? jots.filter(
            (j) =>
              j.title.toLowerCase().includes(q) ||
              j.slug.includes(q) ||
              j.excerpt.toLowerCase().includes(q)
          )
        : jots,
    [jots, q]
  );
  const filteredPlans = useMemo(
    () => (q ? plans.filter((p) => p.name.includes(q) || p.title.toLowerCase().includes(q)) : plans),
    [plans, q]
  );
  const filteredSpecs = useMemo(
    () => (q ? specs.filter((s) => s.name.includes(q) || s.title.toLowerCase().includes(q)) : specs),
    [specs, q]
  );

  const showPlanner = planner?.planner !== "none";

  return (
    <nav className="flex h-full flex-col bg-stone-100/70" aria-label="Workspace">
      <div className="border-b border-stone-200/80 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-stone-400" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search jots & plans…"
            className="h-7 bg-white pl-8 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto pb-4">
        <Section
          title="Jots"
          icon={<FileText className="h-3 w-3" />}
          count={jots.length}
          action={
            <button
              type="button"
              onClick={onNewJot}
              className="rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-800"
              title="New jot"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          }
        >
          {filteredJots.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-stone-400">{q ? "No matching jots." : "No jots yet."}</p>
          )}
          {filteredJots.map((jot) => {
            const active = view.kind === "jot" && view.slug === jot.slug;
            const over = jot.wordCount > maxWords;
            return (
              <div
                key={jot.slug}
                className={cn(
                  "group relative flex cursor-pointer flex-col rounded-md px-2 py-1.5 transition-colors",
                  active ? "bg-white shadow-sm ring-1 ring-stone-200" : "hover:bg-stone-200/60"
                )}
                onClick={() => onSelectJot(jot.slug)}
              >
                <span
                  className={cn(
                    "truncate pr-5 text-[13px]",
                    active ? "font-medium text-stone-900" : "text-stone-700"
                  )}
                >
                  {jot.title}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-stone-400">
                  <span className={cn(over && "text-red-500")}>{jot.wordCount}w</span>
                  {jot.diagrams.length > 0 && <span>· {jot.diagrams.length}◇</span>}
                  {jot.plans.length > 0 && (
                    <span className="text-amber-600" title={`Linked plans: ${jot.plans.join(", ")}`}>
                      · {jot.plans.length} plan{jot.plans.length > 1 ? "s" : ""}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Delete jot "${jot.title}"?`)) onDeleteJot(jot.slug);
                  }}
                  className="absolute right-1.5 top-1.5 hidden rounded p-0.5 text-stone-400 hover:bg-red-50 hover:text-red-600 group-hover:block"
                  title="Delete jot"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </Section>

        {showPlanner && (
          <Section
            title="Plans"
            icon={<ClipboardList className="h-3 w-3" />}
            count={plans.length}
            action={
              planner?.initialized ? (
                <button
                  type="button"
                  onClick={onNewPlan}
                  className="rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-800"
                  title="New OpenSpec change"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              ) : null
            }
          >
            {planner && !planner.initialized ? (
              <div className="mx-1 my-1 rounded-lg border border-dashed border-stone-300 bg-white/70 p-2.5 text-xs text-stone-500">
                <p className="mb-2">
                  Turn jots into specs and tasks with{" "}
                  <span className="font-medium text-stone-700">OpenSpec</span>.
                </p>
                {planner.installed ? (
                  <button
                    type="button"
                    onClick={onInitPlanner}
                    disabled={initializingPlanner}
                    className="inline-flex items-center gap-1 rounded-md bg-stone-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-stone-800 disabled:opacity-60"
                  >
                    <Sparkles className="h-3 w-3 text-amber-300" />
                    {initializingPlanner ? "Setting up…" : "Set up OpenSpec"}
                  </button>
                ) : (
                  <p className="font-mono text-[11px] text-stone-600">npm i -g @fission-ai/openspec</p>
                )}
              </div>
            ) : (
              <>
                {filteredPlans.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-stone-400">
                    {q ? "No matching plans." : "No active changes. Use “Plan this” on a jot."}
                  </p>
                )}
                {filteredPlans.map((plan) => {
                  const active = view.kind === "plan" && view.name === plan.name;
                  return (
                    <div
                      key={plan.name}
                      onClick={() => onSelectPlan(plan)}
                      className={cn(
                        "flex cursor-pointer flex-col rounded-md px-2 py-1.5 transition-colors",
                        active ? "bg-white shadow-sm ring-1 ring-stone-200" : "hover:bg-stone-200/60"
                      )}
                    >
                      <span
                        className={cn(
                          "truncate text-[13px]",
                          active ? "font-medium text-stone-900" : "text-stone-700"
                        )}
                      >
                        {plan.title}
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-[10px] text-stone-400">{plan.name}</span>
                        <TaskProgress done={plan.tasksDone} total={plan.tasksTotal} />
                      </span>
                    </div>
                  );
                })}
              </>
            )}
          </Section>
        )}

        {showPlanner && planner?.initialized && (
          <Section
            title="Specs"
            icon={<BookOpen className="h-3 w-3" />}
            count={specs.length}
            defaultOpen={specs.length > 0}
          >
            {filteredSpecs.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-stone-400">
                Specs appear here when changes are archived.
              </p>
            )}
            {filteredSpecs.map((spec) => {
              const active = view.kind === "spec" && view.name === spec.name;
              return (
                <div
                  key={spec.path}
                  onClick={() => onSelectSpec(spec)}
                  className={cn(
                    "cursor-pointer truncate rounded-md px-2 py-1 text-[13px] transition-colors",
                    active
                      ? "bg-white font-medium text-stone-900 shadow-sm ring-1 ring-stone-200"
                      : "text-stone-700 hover:bg-stone-200/60"
                  )}
                  title={spec.path}
                >
                  {spec.title}
                </div>
              );
            })}
          </Section>
        )}
      </div>
    </nav>
  );
}
