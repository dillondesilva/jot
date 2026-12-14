import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, ClipboardList, FileText, ImageIcon, PenTool } from "lucide-react";
import type { JotSummary, PlanSummary } from "@shared/types";
import type { WorkspaceView } from "@/components/LeftSidebar";

interface LinksPanelProps {
  view: WorkspaceView;
  jots: JotSummary[];
  plans: PlanSummary[];
  /** Diagrams / images referenced by the jot body currently in the editor (live, unsaved too). */
  liveDiagrams: string[];
  liveImages: string[];
  onSelectJot: (slug: string) => void;
  onSelectPlan: (plan: PlanSummary) => void;
  onOpenDiagram: (name: string) => void;
}

function Group({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-4">
      <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
        {icon}
        {title}
      </h3>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-1 text-xs text-stone-400">{children}</p>;
}

function LinkRow({
  onClick,
  icon,
  title,
  meta,
}: {
  onClick: () => void;
  icon: ReactNode;
  title: string;
  meta?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-start gap-2 rounded-md border border-stone-200 bg-white px-2.5 py-2 text-left transition-colors hover:border-stone-300 hover:bg-stone-50"
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-stone-800">{title}</span>
        {meta && <span className="mt-0.5 block truncate font-mono text-[10px] text-stone-400">{meta}</span>}
      </span>
    </button>
  );
}

export function LinksPanel({
  view,
  jots,
  plans,
  liveDiagrams,
  liveImages,
  onSelectJot,
  onSelectPlan,
  onOpenDiagram,
}: LinksPanelProps) {
  if (view.kind === "jot") {
    const linkedPlans = view.slug ? plans.filter((p) => p.sourceJots.includes(view.slug!)) : [];
    return (
      <div className="h-full overflow-y-auto p-3">
        <Group title="Plans from this jot" icon={<ArrowRight className="h-3 w-3" />}>
          {linkedPlans.length === 0 ? (
            <Empty>
              {view.slug ? "Not planned yet. Use “Plan this →” to draft an OpenSpec change." : "Save the jot first."}
            </Empty>
          ) : (
            linkedPlans.map((p) => (
              <LinkRow
                key={p.name}
                onClick={() => onSelectPlan(p)}
                icon={<ClipboardList className="h-3.5 w-3.5 text-amber-600" />}
                title={p.title}
                meta={`${p.name} · ${p.tasksDone}/${p.tasksTotal} tasks`}
              />
            ))
          )}
        </Group>

        <Group title="Embedded diagrams" icon={<PenTool className="h-3 w-3" />}>
          {liveDiagrams.length === 0 ? (
            <Empty>No diagrams in this jot.</Empty>
          ) : (
            liveDiagrams.map((d) => (
              <LinkRow
                key={d}
                onClick={() => onOpenDiagram(d)}
                icon={<PenTool className="h-3.5 w-3.5 text-amber-600" />}
                title={d}
                meta={`diagrams/${d}.excalidraw`}
              />
            ))
          )}
        </Group>

        <Group title="Images" icon={<ImageIcon className="h-3 w-3" />}>
          {liveImages.length === 0 ? (
            <Empty>No images.</Empty>
          ) : (
            liveImages.map((img) => (
              <div key={img} className="truncate px-1 font-mono text-[11px] text-stone-500">
                assets/{img}
              </div>
            ))
          )}
        </Group>
      </div>
    );
  }

  if (view.kind === "plan") {
    const plan = plans.find((p) => p.name === view.name);
    const sources = plan ? jots.filter((j) => plan.sourceJots.includes(j.slug)) : [];
    return (
      <div className="h-full overflow-y-auto p-3">
        <Group title="Source jots" icon={<ArrowLeft className="h-3 w-3" />}>
          {sources.length === 0 ? (
            <Empty>
              No linked jots. Plans link to a jot when its proposal mentions <code>jots/&lt;slug&gt;.md</code>.
            </Empty>
          ) : (
            sources.map((j) => (
              <LinkRow
                key={j.slug}
                onClick={() => onSelectJot(j.slug)}
                icon={<FileText className="h-3.5 w-3.5 text-stone-500" />}
                title={j.title}
                meta={`jots/${j.slug}.md · ${j.wordCount}w`}
              />
            ))
          )}
        </Group>
        {sources.some((j) => j.diagrams.length > 0) && (
          <Group title="Diagrams via source jots" icon={<PenTool className="h-3 w-3" />}>
            {[...new Set(sources.flatMap((j) => j.diagrams))].map((d) => (
              <LinkRow
                key={d}
                onClick={() => onOpenDiagram(d)}
                icon={<PenTool className="h-3.5 w-3.5 text-amber-600" />}
                title={d}
              />
            ))}
          </Group>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-3">
      <Empty>Specs are the source of truth that archived changes merge into.</Empty>
    </div>
  );
}
