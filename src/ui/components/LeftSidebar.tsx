import { useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileText,
  PenTool,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { JotSummary, PlannerStatus, PlanStatus, PlanSummary, SpecSummary } from "@shared/types";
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
  onSelectJot: (slug: string) => void;
  onNewJot: () => void;
  onDeleteJot: (slug: string) => void;
  onSelectPlan: (plan: PlanSummary) => void;
  onNewPlan: () => void;
  onSelectSpec: (spec: SpecSummary) => void;
  onInitPlanner: () => void;
  initializingPlanner: boolean;
  /** Number of diagrams in jots/diagrams/. */
  diagramCount: number;
  onNewDiagram: () => void;
  /** The diagram cards, given the search text so they can be filtered too. */
  renderDiagrams: (query: string) => ReactNode;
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

const STATUS_STYLE: Record<PlanStatus, { label: string; dot: string; text: string }> = {
  proposed: { label: "Proposed", dot: "bg-sky-400", text: "text-sky-700" },
  "in-progress": { label: "In progress", dot: "bg-amber-500", text: "text-amber-700" },
  done: { label: "Done", dot: "bg-emerald-500", text: "text-emerald-700" },
  archived: { label: "Shipped", dot: "bg-stone-400", text: "text-stone-500" },
};

export function PlanStatusPill({ status, className }: { status: PlanStatus; className?: string }) {
  const style = STATUS_STYLE[status];
  return (
    <span className={cn("inline-flex items-center gap-1 text-[10px] font-medium", style.text, className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", style.dot)} />
      {style.label}
    </span>
  );
}

/** Where a jot's plans are, as one line: the furthest-behind active plan wins, so work in flight shows first. */
export function summarizeJotPlans(plans: PlanSummary[]): { status: PlanStatus; label: string } | null {
  if (plans.length === 0) return null;
  const order: PlanStatus[] = ["in-progress", "proposed", "done", "archived"];
  const status = order.find((st) => plans.some((p) => p.status === st)) ?? "proposed";
  const lead = plans.find((p) => p.status === status)!;
  let label = STATUS_STYLE[status].label;
  if (status === "in-progress" && lead.tasksTotal > 0) label += ` ${lead.tasksDone}/${lead.tasksTotal}`;
  if (plans.length > 1) label += ` · ${plans.length} plans`;
  return { status, label };
}

export function plansForJot(jot: JotSummary, plans: PlanSummary[]): PlanSummary[] {
  return plans.filter((p) => p.sourceJots.includes(jot.slug) || jot.plans.includes(p.name));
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
  onSelectJot,
  onNewJot,
  onDeleteJot,
  onSelectPlan,
  onNewPlan,
  onSelectSpec,
  onInitPlanner,
  initializingPlanner,
  diagramCount,
  onNewDiagram,
  renderDiagrams,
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
  const [showArchived, setShowArchived] = useState(false);
  const activePlans = filteredPlans.filter((p) => p.status !== "archived");
  const archivedPlans = filteredPlans.filter((p) => p.status === "archived");
  const sourceTitle = (plan: PlanSummary) =>
    plan.sourceJots.map((slug) => jots.find((j) => j.slug === slug)?.title ?? slug).join(", ");

  const renderPlan = (plan: PlanSummary) => {
    const active = view.kind === "plan" && view.name === plan.id;
    const from = sourceTitle(plan);
    return (
      <div
        key={plan.id}
        onClick={() => onSelectPlan(plan)}
        className={cn(
          "flex cursor-pointer flex-col rounded-md px-2 py-1.5 transition-colors",
          active ? "bg-stone-200/70" : "hover:bg-stone-200/40"
        )}
        title={from ? `From: ${from}` : plan.name}
      >
        <span
          className={cn(
            "truncate text-[13px]",
            active ? "font-medium text-stone-900" : plan.status === "archived" ? "text-stone-500" : "text-stone-700"
          )}
        >
          {plan.title}
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <PlanStatusPill status={plan.status} />
          {plan.status === "archived" ? (
            <span className="font-mono text-[10px] text-stone-400">{plan.archivedAt}</span>
          ) : (
            <TaskProgress done={plan.tasksDone} total={plan.tasksTotal} />
          )}
        </span>
      </div>
    );
  };

  return (
    <nav className="flex h-full flex-col bg-stone-100/70" aria-label="Workspace">
      <div className="border-b border-stone-200/80 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-stone-400" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search jots, plans & diagrams…"
            className="h-7 border-stone-200/80 bg-white/70 pl-8 text-xs shadow-none"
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
            const tracking = summarizeJotPlans(plansForJot(jot, plans));
            return (
              <div
                key={jot.slug}
                className={cn(
                  "group relative flex cursor-pointer flex-col rounded-md px-2 py-1.5 transition-colors",
                  active ? "bg-stone-200/70" : "hover:bg-stone-200/40"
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
                  <span>{jot.wordCount}w</span>
                  {jot.diagrams.length > 0 && <span>· {jot.diagrams.length}◇</span>}
                  {tracking && (
                    <span
                      className={cn("flex items-center gap-1 font-sans", STATUS_STYLE[tracking.status].text)}
                      title="Where this jot's plans are"
                    >
                      ·<span className={cn("h-1.5 w-1.5 rounded-full", STATUS_STYLE[tracking.status].dot)} />
                      {tracking.label}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Move "${jot.title}" to the trash? It will be kept in jots/.trash/.`)) onDeleteJot(jot.slug);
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

        <Section
          title="Diagrams"
          icon={<PenTool className="h-3 w-3" />}
          count={diagramCount}
          action={
            <button
              type="button"
              onClick={onNewDiagram}
              className="rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-800"
              title="New diagram"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          }
        >
          {renderDiagrams(q)}
        </Section>

        {showPlanner && (
          <Section
            title="Plans"
            icon={<ClipboardList className="h-3 w-3" />}
            count={plans.filter((p) => p.status !== "archived").length}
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
                {activePlans.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-stone-400">
                    {q ? "No matching plans." : "No active changes. Use “Plan this” on a jot."}
                  </p>
                )}
                {activePlans.map(renderPlan)}
                {archivedPlans.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    className="mt-1 flex w-full items-center gap-1 rounded px-2 py-1 text-[11px] text-stone-500 hover:text-stone-800"
                  >
                    {showArchived ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    Archived
                    <span className="font-mono text-[10px] text-stone-400">{archivedPlans.length}</span>
                  </button>
                )}
                {showArchived && archivedPlans.map(renderPlan)}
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
                      ? "bg-stone-200/70 font-medium text-stone-900"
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
