import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MessageSquare,
  PanelLeft,
  PanelRight,
  PenTool,
  Settings,
  Terminal as TerminalIcon,
} from "lucide-react";
import {
  type DiagramSummary,
  type JotConfigResponse,
  type JotSummary,
  type PlanArtifact,
  type AgentStatus,
  type PlannerStatus,
  type PlanSummary,
  type SpecSummary,
} from "@shared/types";
import { extractReferencedDiagrams } from "@shared/wordCount";
import { resolveJotLink } from "@shared/links";
import { jotApi } from "@/lib/api";
import { useDragResize, useLayoutState, type RightTab } from "@/lib/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LeftSidebar, type WorkspaceView } from "@/components/LeftSidebar";
import { JotEditor, type JotEditorHandle } from "@/components/JotEditor";
import type { AiCallbacks, AiRequest } from "@/components/MarkdownEditor";
import { PlanEditor } from "@/components/PlanEditor";
import { DiagramsPanel, diagramEmbed } from "@/components/DiagramsPanel";
import { ChatPanel, type ChatSurfaceContext } from "@/components/ChatPanel";
import type { ChatContext } from "@shared/chat";
import { ExcalidrawModal } from "@/components/ExcalidrawModal";
import { SettingsDialog } from "@/components/SettingsDialog";
import { SnapshotButton } from "@/components/SnapshotButton";
import { TerminalTabs, type TerminalTabsHandle } from "@/components/TerminalTabs";
import { cn } from "@/lib/utils";

/** Set when running inside the jot desktop app (`?desktop=darwin|win32|linux`). */
const DESKTOP_PLATFORM = new URLSearchParams(window.location.search).get("desktop");

function slugifyPlanName(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function App() {
  const [config, setConfig] = useState<JotConfigResponse | null>(null);
  const [jots, setJots] = useState<JotSummary[]>([]);
  const [diagrams, setDiagrams] = useState<DiagramSummary[]>([]);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [specs, setSpecs] = useState<SpecSummary[]>([]);
  const [planner, setPlanner] = useState<PlannerStatus | null>(null);
  const [agents, setAgents] = useState<AgentStatus | null>(null);
  const [initializingPlanner, setInitializingPlanner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [view, setView] = useState<WorkspaceView>({ kind: "jot", slug: null });
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const [diagramVersion, setDiagramVersion] = useState(0);
  const [planReloadToken, setPlanReloadToken] = useState(0);
  const [diagramModal, setDiagramModal] = useState<{ open: boolean; name: string | null }>({
    open: false,
    name: null,
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Bumped after a snapshot so the jot history list reloads. */
  const [historyToken, setHistoryToken] = useState(0);
  const [newPlanOpen, setNewPlanOpen] = useState(false);
  const [newPlanName, setNewPlanName] = useState("");
  const [newPlanError, setNewPlanError] = useState<string | null>(null);

  const { layout, update, toggle, resize } = useLayoutState();
  const terminalRef = useRef<TerminalTabsHandle | null>(null);
  /** Terminals start the first time the Terminal tab is shown, then keep running. */
  const [terminalsStarted, setTerminalsStarted] = useState(false);
  const editorRef = useRef<JotEditorHandle | null>(null);

  const activeSlug = view.kind === "jot" ? view.slug : null;
  const plannerReady = Boolean(planner && planner.planner !== "none" && planner.initialized);

  // Refs so watcher callbacks see current state without resubscribing
  const stateRef = useRef({ view, isDirty });
  stateRef.current = { view, isDirty };
  const draftRef = useRef({ title, body });
  draftRef.current = { title, body };

  /* ---------------- data loading ---------------- */

  const refreshJots = useCallback(async () => {
    const list = await jotApi.listJots();
    setJots(list);
    return list;
  }, []);

  const refreshDiagrams = useCallback(async () => {
    setDiagrams(await jotApi.listDiagrams());
  }, []);

  const refreshPlans = useCallback(async () => {
    try {
      const res = await jotApi.getPlans();
      setPlanner(res.status);
      setPlans(res.plans);
      setSpecs(res.specs);
      return res;
    } catch {
      return null;
    }
  }, []);

  const loadJot = useCallback(async (slug: string) => {
    setSaveError(null);
    const doc = await jotApi.getJot(slug);
    setView({ kind: "jot", slug: doc.slug });
    setTitle(doc.title);
    setBody(doc.body);
    setIsDirty(false);
    setLastSavedAt(doc.updatedAt);
  }, []);

  const startNewJot = useCallback((initialTitle = "") => {
    setView({ kind: "jot", slug: null });
    setTitle(initialTitle);
    setBody("");
    setIsDirty(false);
    setSaveError(null);
    setLastSavedAt(null);
  }, []);

  /** Guard against losing unsaved edits when switching documents. */
  const confirmLeave = useCallback(() => {
    if (view.kind !== "jot") return true; // PlanEditor flushes its own edits on unmount
    if (!isDirty) return true;
    if (view.slug) {
      // Autosaved jot: write the pending edit in the background and move on
      void jotApi.saveJot({ slug: view.slug, title, body }).then(() => refreshJots(), () => undefined);
      return true;
    }
    return window.confirm("Discard this unsaved draft?");
  }, [view, isDirty, body, title, refreshJots]);

  const openJot = useCallback(
    (slug: string) => {
      if (view.kind === "jot" && view.slug === slug) return;
      if (!confirmLeave()) return;
      void loadJot(slug);
    },
    [view, confirmLeave, loadJot]
  );

  const openPlan = useCallback(
    (plan: PlanSummary, artifactPath?: string) => {
      const path =
        artifactPath ??
        plan.artifacts.find((a) => a.kind === "proposal")?.path ??
        plan.artifacts[0]?.path ??
        `changes/${plan.name}/proposal.md`;
      if (view.kind === "plan" && view.name === plan.id && view.path === path) return;
      if (!confirmLeave()) return;
      // Plan views are keyed by id, so an archived change and a new one of the same name stay apart
      setView({ kind: "plan", name: plan.id, path });
    },
    [view, confirmLeave]
  );

  const openSpec = useCallback(
    (spec: SpecSummary) => {
      if (!confirmLeave()) return;
      setView({ kind: "spec", name: spec.name, path: spec.path });
    },
    [confirmLeave]
  );

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const [cfg, list, diags] = await Promise.all([
          jotApi.getConfig(),
          jotApi.listJots(),
          jotApi.listDiagrams(),
        ]);
        if (cancelled) return;
        setConfig(cfg);
        setJots(list);
        setDiagrams(diags);
        void refreshPlans();

        const params = new URLSearchParams(window.location.search);
        const mode = params.get("mode");
        const initialTitle = params.get("title") ?? "";
        const requestedSlug = params.get("slug");

        if (mode === "new") {
          startNewJot(initialTitle);
        } else if (requestedSlug) {
          try {
            await loadJot(requestedSlug);
          } catch {
            startNewJot();
          }
        } else if (list.length > 0) {
          await loadJot(list[0].slug);
        } else {
          startNewJot();
        }
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : "Could not connect to jot server.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [loadJot, startNewJot, refreshPlans]);

  // Live file watcher: Claude, OpenSpec and git can all change files under us
  useEffect(() => {
    return jotApi.subscribeWorkspaceEvents((events) => {
      const scopes = new Set(events.map((e) => e.scope));
      if (scopes.has("jots")) {
        void refreshJots();
        const { view: v, isDirty: dirty } = stateRef.current;
        if (v.kind === "jot" && v.slug && !dirty && events.some((e) => e.path === `${v.slug}.md`)) {
          void jotApi
            .getJot(v.slug)
            .then((doc) => {
              if (stateRef.current.isDirty) return;
              // Our own autosave also fires this event. The file on disk has trailing
              // whitespace trimmed, so only reload for a real outside change, or the
              // space or newline just typed at the end would vanish.
              const draft = draftRef.current;
              if (doc.title.trim() === draft.title.trim() && doc.body.trimEnd() === draft.body.trimEnd()) return;
              setTitle(doc.title);
              setBody(doc.body);
              setLastSavedAt(doc.updatedAt);
            })
            .catch(() => undefined);
        }
      }
      if (scopes.has("diagrams")) {
        void refreshDiagrams();
        setDiagramVersion((v) => v + 1);
      }
      if (scopes.has("plans") || scopes.has("jots")) {
        void refreshPlans();
      }
      if (scopes.has("plans")) {
        setPlanReloadToken((t) => t + 1);
      }
    });
  }, [refreshJots, refreshDiagrams, refreshPlans]);

  /* ---------------- jot actions ---------------- */

  const handleSave = useCallback(async (): Promise<string | null> => {
    setIsSaving(true);
    setSaveError(null);
    const snapshot = { title, body };
    try {
      const saved = await jotApi.saveJot({ slug: activeSlug ?? undefined, ...snapshot });
      setView({ kind: "jot", slug: saved.slug });
      setLastSavedAt(saved.updatedAt);
      // Keep the editor's own text: the server's copy is trimmed, and adopting it
      // would undo trailing spaces or newlines. Stay dirty if typing continued.
      const latest = draftRef.current;
      if (latest.title === snapshot.title && latest.body === snapshot.body) {
        setIsDirty(false);
      }
      await refreshJots();
      return saved.slug;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save jot.");
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [activeSlug, title, body, refreshJots]);

  const refreshAgents = useCallback(async () => {
    try {
      setAgents(await jotApi.getAgents());
    } catch {
      // older server: keep defaults
    }
  }, []);
  useEffect(() => {
    void refreshAgents();
  }, [refreshAgents]);

  /** @jotai in the editor: the active agent writes at the cursor. */
  const runAi = useCallback(
    (request: AiRequest, callbacks: AiCallbacks) =>
      jotApi.inlineAi({ ...request, title: draftRef.current.title }, callbacks.onText, callbacks.signal),
    []
  );

  const handleDelete = useCallback(
    async (slugToDelete: string) => {
      await jotApi.deleteJot(slugToDelete);
      const list = await refreshJots();
      if (slugToDelete === activeSlug) {
        if (list.length > 0) await loadJot(list[0].slug);
        else startNewJot();
      }
    },
    [activeSlug, loadJot, refreshJots, startNewJot]
  );

  const ensureSavedSlug = useCallback(async (): Promise<string | null> => {
    if (activeSlug && !isDirty) return activeSlug;
    return handleSave();
  }, [activeSlug, isDirty, handleSave]);

  // Autosave existing jots shortly after typing stops (new drafts are created with ⌘S)
  useEffect(() => {
    if (view.kind !== "jot" || !view.slug || !isDirty || isSaving) return;
    const timer = window.setTimeout(() => void handleSave(), 700);
    return () => window.clearTimeout(timer);
  }, [view, isDirty, isSaving, title, body, handleSave]);

  const showTerminals = useCallback(() => {
    update({ rightOpen: true, rightTab: "terminal" });
    setTerminalsStarted(true);
  }, [update]);

  /** Runs an agent command in the active terminal tab, once the terminals are on screen. */
  const withTerminals = useCallback(
    (run: (terminals: TerminalTabsHandle) => void) => {
      showTerminals();
      let tries = 0;
      const attempt = () => {
        if (terminalRef.current) run(terminalRef.current);
        else if (tries++ < 40) window.setTimeout(attempt, 50);
      };
      // Let the sidebar open (and xterm fit) before typing into it
      window.setTimeout(attempt, 60);
    },
    [showTerminals]
  );

  const runInTerminal = useCallback(
    (command: string) => withTerminals((terminals) => terminals.runAgentCommand(command)),
    [withTerminals]
  );

  const toggleTerminals = useCallback(() => {
    if (layout.rightOpen && layout.rightTab === "terminal") update({ rightOpen: false });
    else showTerminals();
  }, [layout.rightOpen, layout.rightTab, showTerminals, update]);

  useEffect(() => {
    if (layout.rightOpen && layout.rightTab === "terminal") setTerminalsStarted(true);
  }, [layout.rightOpen, layout.rightTab]);

  const handleAttachToTerminal = useCallback(async () => {
    const slug = await ensureSavedSlug();
    if (slug) runInTerminal(`/jot-attach ${slug}`);
  }, [ensureSavedSlug, runInTerminal]);

  const handlePlanJot = useCallback(async () => {
    const slug = await ensureSavedSlug();
    if (slug) runInTerminal(`/jot-plan ${slug}`);
  }, [ensureSavedSlug, runInTerminal]);

  /* ---------------- planner actions ---------------- */

  const handleInitPlanner = useCallback(async () => {
    setInitializingPlanner(true);
    try {
      const res = await jotApi.initPlanner();
      setPlanner(res.status);
      setPlans(res.plans);
      setSpecs(res.specs);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "OpenSpec setup failed.");
    } finally {
      setInitializingPlanner(false);
    }
  }, []);

  const handleCreatePlan = useCallback(async () => {
    const name = slugifyPlanName(newPlanName);
    if (!name) {
      setNewPlanError("Give the change a name, e.g. add-rate-limiter.");
      return;
    }
    try {
      const plan = await jotApi.createPlan(name);
      await refreshPlans();
      setNewPlanOpen(false);
      setNewPlanName("");
      setNewPlanError(null);
      openPlan(plan);
    } catch (err) {
      setNewPlanError(err instanceof Error ? err.message : "Could not create plan.");
    }
  }, [newPlanName, refreshPlans, openPlan]);

  /* ---------------- keyboard shortcuts ---------------- */

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.ctrlKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) withTerminals((terminals) => terminals.newTab());
        else toggleTerminals();
        return;
      }
      if (mod && e.code === "Backslash") {
        e.preventDefault();
        e.stopPropagation();
        toggle(e.shiftKey ? "rightOpen" : "leftOpen");
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        e.stopPropagation();
        update({ rightOpen: true, rightTab: "chat" });
        return;
      }
      if (mod && e.key.toLowerCase() === "s" && stateRef.current.view.kind === "jot") {
        e.preventDefault();
        void handleSave();
      }
    };
    // Capture phase so shortcuts still work while xterm has focus
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave, toggle, update, toggleTerminals, withTerminals]);

  /* ---------------- resize handles ---------------- */

  const dragLeft = useDragResize("x", (start, delta) => resize("leftWidth", start + delta));
  const dragRight = useDragResize("x", (start, delta) => resize("rightWidth", start - delta));

  /* ---------------- derived ---------------- */

  const liveDiagrams = useMemo(() => extractReferencedDiagrams(body), [body]);
  const linkedPlans = useMemo(() => {
    if (view.kind !== "jot" || !view.slug) return [];
    const slug = view.slug;
    const fromFrontmatter = jots.find((j) => j.slug === slug)?.plans ?? [];
    return plans.filter((p) => p.sourceJots.includes(slug) || fromFrontmatter.includes(p.name));
  }, [view, jots, plans]);
  /** Jots whose [[links]] point at the open jot. */
  const backlinks = useMemo(() => {
    if (view.kind !== "jot" || !view.slug) return [];
    const slug = view.slug;
    return jots.filter((j) => j.slug !== slug && j.links.some((target) => resolveJotLink(target, jots)?.slug === slug));
  }, [view, jots]);
  const activePlan = view.kind === "plan" ? plans.find((p) => p.id === view.name) : undefined;
  const activeSpec = view.kind === "spec" ? specs.find((s) => s.name === view.name) : undefined;

  /** What the chat sees: the open document, editor selection and embedded diagrams. */
  const getChatContext = useCallback((): ChatContext => {
    if (view.kind === "jot") {
      return {
        jot: view.slug ? { slug: view.slug, title: title || view.slug, dirty: isDirty } : undefined,
        selection: editorRef.current?.getSelection() || undefined,
        diagrams: liveDiagrams.length > 0 ? liveDiagrams : undefined,
      };
    }
    return { plan: { name: activePlan?.name ?? view.name, path: view.path, status: activePlan?.status } };
  }, [view, title, isDirty, liveDiagrams, activePlan]);

  const chatView: ChatSurfaceContext["view"] =
    view.kind === "jot"
      ? { kind: "jot", slug: view.slug, title }
      : { kind: view.kind, name: activePlan?.name ?? view.name, path: view.path };

  const breadcrumb =
    view.kind === "jot"
      ? view.slug
        ? `jots / ${view.slug}.md`
        : "jots / new draft"
      : `openspec / ${view.path.split("/").join(" / ")}`;

  const desktopPlatform = DESKTOP_PLATFORM;

  const headerBtn =
    "rounded-md p-1.5 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-800";

  if (bootError) {
    return (
      <div className="flex h-full items-center justify-center bg-stone-50 p-6">
        <div className="max-w-md space-y-2 rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-semibold text-stone-900">Jot server unavailable</h1>
          <p className="text-sm text-stone-500">{bootError}</p>
        </div>
      </div>
    );
  }

  const rightTabs: { id: RightTab; label: string; icon: typeof PenTool }[] = [
    { id: "diagrams", label: "Diagrams", icon: PenTool },
    { id: "chat", label: "Chat", icon: MessageSquare },
    { id: "terminal", label: "Terminal", icon: TerminalIcon },
  ];

  return (
    <div className="flex h-full flex-col bg-white text-stone-900">
      {/* Top bar: just the pane toggles and where you are */}
      <header
        className={cn(
          "flex h-10 shrink-0 items-center justify-between gap-2 border-b border-stone-200/70 bg-stone-50 px-2",
          // Desktop app: the bar doubles as the window's title bar
          desktopPlatform && "select-none [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]",
          desktopPlatform === "darwin" && "pl-[78px]"
        )}
      >
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => toggle("leftOpen")}
            className={cn(headerBtn, layout.leftOpen && "text-stone-800")}
            title="Toggle sidebar (⌘\)"
            aria-label="Toggle left sidebar"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <span className="truncate pl-1 text-xs text-stone-400">{breadcrumb}</span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={toggleTerminals}
            className={cn(headerBtn, layout.rightOpen && layout.rightTab === "terminal" && "text-stone-800")}
            title="Toggle terminal (Ctrl+`)"
            aria-label="Toggle terminal"
          >
            <TerminalIcon className="h-4 w-4" />
          </button>
          <SnapshotButton className={headerBtn} onSnapshot={() => setHistoryToken((n) => n + 1)} />
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className={headerBtn}
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => toggle("rightOpen")}
            className={cn(headerBtn, layout.rightOpen && "text-stone-800")}
            title="Toggle right sidebar (⌘⇧\)"
            aria-label="Toggle right sidebar"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* Narrow-screen backdrop for overlay sidebars */}
        {(layout.leftOpen || layout.rightOpen) && (
          <div
            className="absolute inset-0 z-20 bg-stone-900/20 lg:hidden"
            onClick={() => update({ leftOpen: false, rightOpen: false })}
          />
        )}

        {/* Left sidebar */}
        {layout.leftOpen && (
          <>
            <aside
              style={{ width: layout.leftWidth }}
              className="z-30 h-full shrink-0 border-r border-stone-200/70 bg-stone-50 max-lg:absolute max-lg:left-0 max-lg:top-0 max-lg:shadow-2xl"
            >
              <LeftSidebar
                jots={jots}
                plans={plans}
                specs={specs}
                planner={planner}
                view={view}
                onSelectJot={openJot}
                onNewJot={() => {
                  if (confirmLeave()) startNewJot();
                }}
                onDeleteJot={(s) => void handleDelete(s)}
                onSelectPlan={(p) => openPlan(p)}
                onNewPlan={() => {
                  setNewPlanError(null);
                  setNewPlanOpen(true);
                }}
                onSelectSpec={openSpec}
                onInitPlanner={() => void handleInitPlanner()}
                initializingPlanner={initializingPlanner}
              />
            </aside>
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => dragLeft(e, layout.leftWidth)}
              className="-ml-0.5 hidden w-1 shrink-0 cursor-col-resize transition-colors hover:bg-amber-400 lg:block"
            />
          </>
        )}

        {/* Centre: the document */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {loading ? (
              <div className="flex h-full items-center justify-center text-sm text-stone-400">
                Loading workspace…
              </div>
            ) : view.kind === "jot" ? (
              <JotEditor
                ref={editorRef}
                slug={activeSlug}
                title={title}
                body={body}
                isDirty={isDirty}
                isSaving={isSaving}
                saveError={saveError}
                lastSavedAt={lastSavedAt}
                diagramVersion={diagramVersion}
                onTitleChange={(next) => {
                  setTitle(next);
                  setIsDirty(true);
                }}
                onBodyChange={(next) => {
                  setBody(next);
                  setIsDirty(true);
                }}
                onSave={handleSave}
                onAttachToTerminal={handleAttachToTerminal}
                historyToken={historyToken}
                onRestored={() => {
                  if (activeSlug) void loadJot(activeSlug);
                  setHistoryToken((n) => n + 1);
                }}
                onPlan={plannerReady ? handlePlanJot : undefined}
                onNewDiagram={() => setDiagramModal({ open: true, name: null })}
                onEditDiagram={(name) => setDiagramModal({ open: true, name })}
                jots={jots}
                linkedPlans={linkedPlans}
                backlinks={backlinks}
                onOpenJot={openJot}
                runAi={runAi}
                onOpenPlan={(id) => {
                  const plan = plans.find((p) => p.id === id);
                  if (plan) openPlan(plan);
                }}
              />
            ) : (
              <PlanEditor
                key={`${view.kind}:${view.name}:${view.path}`}
                kind={view.kind}
                name={activePlan?.name ?? view.name}
                path={view.path}
                title={view.kind === "plan" ? (activePlan?.title ?? view.name) : (activeSpec?.title ?? view.name)}
                plan={activePlan}
                reloadToken={planReloadToken}
                onSelectArtifact={(a: PlanArtifact) => activePlan && openPlan(activePlan, a.path)}
                onSaved={() => void refreshPlans()}
                sourceJots={
                  activePlan
                    ? jots
                        .filter((j) => activePlan.sourceJots.includes(j.slug) || j.plans.includes(activePlan.name))
                        .map((j) => ({ slug: j.slug, title: j.title || j.slug }))
                    : []
                }
                onOpenJot={openJot}
                shapedBy={
                  view.kind === "spec"
                    ? plans
                        .filter((p) => p.capabilities.includes(view.name))
                        .sort((a, b) => (b.archivedAt ?? "9999").localeCompare(a.archivedAt ?? "9999"))
                        .map((p) => ({
                          plan: p,
                          jots: jots
                            .filter((j) => p.sourceJots.includes(j.slug) || j.plans.includes(p.name))
                            .map((j) => ({ slug: j.slug, title: j.title || j.slug })),
                        }))
                    : undefined
                }
                onOpenPlan={(id) => {
                  const plan = plans.find((p) => p.id === id);
                  if (plan) openPlan(plan);
                }}
                onApply={(name) => runInTerminal(`/openspec-apply-change ${name}`)}
                onArchive={(name) => runInTerminal(`/openspec-archive-change ${name}`)}
              />
            )}
          </div>

        </main>

        {/* Right sidebar */}
        {/* Stays mounted while closed, so terminals and chat keep running */}
        <>
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => dragRight(e, layout.rightWidth)}
              className={cn(
                "-mr-0.5 hidden w-1 shrink-0 cursor-col-resize transition-colors hover:bg-amber-400",
                layout.rightOpen && "lg:block"
              )}
            />
            <aside
              style={{ width: layout.rightWidth }}
              className={cn(!layout.rightOpen && "hidden", "z-30 flex h-full shrink-0 flex-col border-l border-stone-200/70 bg-stone-50 max-lg:absolute max-lg:right-0 max-lg:top-0 max-lg:shadow-2xl")}
            >
              <div className="flex shrink-0 items-center gap-0.5 px-2 pt-2 pb-1">
                {rightTabs.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => update({ rightTab: id })}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      layout.rightTab === id
                        ? "bg-stone-200/70 text-stone-900"
                        : "text-stone-500 hover:bg-stone-200/50 hover:text-stone-800"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1">
                {layout.rightTab === "diagrams" && (
                  <DiagramsPanel
                    diagrams={diagrams}
                    jots={jots}
                    activeJotDiagrams={view.kind === "jot" ? liveDiagrams : []}
                    canInsert={view.kind === "jot"}
                    version={diagramVersion}
                    onOpen={(name) => setDiagramModal({ open: true, name })}
                    onInsert={(name) => editorRef.current?.insertAtCursor(`\n${diagramEmbed(name)}\n`)}
                    onNew={() => setDiagramModal({ open: true, name: null })}
                    onSelectJot={openJot}
                  />
                )}
                {/* Chat stays mounted so a running conversation survives tab switches */}
                <div className={cn("h-full", layout.rightTab !== "chat" && "hidden")}>
                  <ChatPanel
                    projectRoot={config?.projectRoot}
                    getContext={getChatContext}
                    view={chatView}
                    agent={agents?.active}
                    agentModel={agents?.model}
                  />
                </div>
                {/* Terminals stay mounted too: each tab is a running shell */}
                {terminalsStarted && (
                  <div className={cn("h-full", layout.rightTab !== "terminal" && "hidden")}>
                    <TerminalTabs
                      ref={terminalRef}
                      projectRoot={config?.projectRoot}
                      agent={agents?.active}
                      visible={layout.rightOpen && layout.rightTab === "terminal"}
                    />
                  </div>
                )}
              </div>
            </aside>
        </>
      </div>

      <ExcalidrawModal
        open={diagramModal.open}
        editingDiagramName={diagramModal.name}
        onOpenChange={(open) => setDiagramModal((m) => ({ ...m, open }))}
        onSaved={() => {
          setDiagramVersion((v) => v + 1);
          void refreshDiagrams();
        }}
        onCreatedAndClosed={({ markdownEmbed }) => {
          if (view.kind === "jot") editorRef.current?.insertAtCursor(`\n${markdownEmbed}\n`);
        }}
      />

      <SettingsDialog
        open={settingsOpen}
        config={config}
        onOpenChange={setSettingsOpen}
        onConfigUpdated={(next) => {
          setConfig(next);
          void refreshPlans();
          void refreshAgents();
        }}
        agents={agents}
      />

      <Dialog open={newPlanOpen} onOpenChange={setNewPlanOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New OpenSpec change</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreatePlan();
            }}
          >
            <p className="text-sm text-stone-500">
              Creates <code className="font-mono text-xs">openspec/changes/&lt;name&gt;/</code> with a
              proposal and task list you can edit here. To draft one from a jot, use{" "}
              <span className="font-medium text-stone-700">Plan this →</span> instead.
            </p>
            <Input
              autoFocus
              value={newPlanName}
              onChange={(e) => setNewPlanName(e.target.value)}
              placeholder="add-rate-limiter"
              className="font-mono"
            />
            {newPlanName && (
              <p className="font-mono text-[11px] text-stone-400">
                openspec/changes/{slugifyPlanName(newPlanName) || "…"}/
              </p>
            )}
            {newPlanError && <p className="text-xs text-red-600">{newPlanError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setNewPlanOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create change
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
