import { useEffect, useState } from "react";
import { Bot, CheckCircle2, ClipboardList, RefreshCw, SlidersHorizontal } from "lucide-react";
import { AGENT_NAMES, MODEL_KEYS, type AgentKind, type AgentSetting, type AgentStatus, type JotConfigResponse, type PlannerKind } from "@shared/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";

interface SettingsDialogProps {
  open: boolean;
  config: JotConfigResponse | null;
  onOpenChange: (open: boolean) => void;
  onConfigUpdated: (next: JotConfigResponse) => void;
  agents?: AgentStatus | null;
}

export function SettingsDialog({ open, config, onOpenChange, onConfigUpdated, agents }: SettingsDialogProps) {
  const [savingAgent, setSavingAgent] = useState(false);
  const [savingPlanner, setSavingPlanner] = useState(false);
  const [reinstalling, setReinstalling] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  // Each agent has its own model, edited while it's the active one
  const modelAgent = agents?.active === "opencode" || agents?.active === "cursor" ? agents.active : null;
  const savedModel = modelAgent ? (config?.effective[MODEL_KEYS[modelAgent]] ?? "") : "";
  const [modelDraft, setModelDraft] = useState(savedModel);
  const [savingModel, setSavingModel] = useState(false);

  useEffect(() => {
    if (open) setFeedback(null);
  }, [open]);
  useEffect(() => {
    setModelDraft(savedModel);
  }, [savedModel, open, modelAgent]);

  const planner = config?.effective.planner ?? "openspec";

  const handlePlanner = async (next: PlannerKind) => {
    if (next === planner) return;
    setSavingPlanner(true);
    setFeedback(null);
    try {
      onConfigUpdated(await jotApi.updateConfig({ planner: next }, "project"));
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSavingPlanner(false);
    }
  };

  const agentSetting: AgentSetting = config?.effective.agent ?? "auto";
  const handleAgent = async (next: AgentSetting) => {
    if (next === agentSetting) return;
    setSavingAgent(true);
    setFeedback(null);
    try {
      // A personal choice, so it's saved for you rather than in the project's jots/config.json
      onConfigUpdated(await jotApi.updateConfig({ agent: next }, "system"));
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSavingAgent(false);
    }
  };
  const installed = (id: AgentKind) => agents?.[id]?.installed;
  const active = agents?.active;

  const handleModel = async (next: string) => {
    const model = next.trim();
    if (!modelAgent || model === savedModel) return;
    setSavingModel(true);
    setFeedback(null);
    try {
      onConfigUpdated(await jotApi.updateConfig({ [MODEL_KEYS[modelAgent]]: model }, "system"));
      setFeedback(
        model ? `${AGENT_NAMES[modelAgent]} will use ${model}.` : `${AGENT_NAMES[modelAgent]} will use its default model.`
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save settings.");
      setModelDraft(savedModel);
    } finally {
      setSavingModel(false);
    }
  };

  const handleReinstallSkill = async () => {
    setReinstalling(true);
    try {
      await jotApi.reinstallSkill();
      onConfigUpdated(await jotApi.getConfig());
      setFeedback("Reinstalled the /jot-attach and /jot-plan skills.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to reinstall skills.");
    } finally {
      setReinstalling(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-stone-600" />
            Settings
          </DialogTitle>
          <DialogDescription>Settings for this project's jots.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-stone-800">
              <Bot className="h-3.5 w-3.5 text-stone-600" />
              AI agent
            </div>
            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs">
              {(
                [
                  { id: "auto", label: "Auto" },
                  { id: "claude", label: "Claude Code" },
                  { id: "opencode", label: "OpenCode" },
                  { id: "cursor", label: "Cursor" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingAgent}
                  onClick={() => void handleAgent(opt.id)}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium transition-colors",
                    agentSetting === opt.id ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-stone-500">
              Used by the agent terminals, <code className="font-mono text-[11px] text-stone-700">@jotai</code> and the Attach and Plan
              buttons.{" "}
              {agents && (
                <>
                  Using <span className="font-medium text-stone-700">{AGENT_NAMES[agents.active]}</span>
                  {agentSetting === "auto" && " (the first installed of Claude Code, OpenCode and Cursor)"}.{" "}
                </>
              )}
              <span>
                {(["claude", "opencode", "cursor"] as const)
                  .map((id) => `${AGENT_NAMES[id]} ${installed(id) ? "✓" : "not found"}`)
                  .join(" · ")}
              </span>
            </p>
            {active === "opencode" && !installed("opencode") && (
              <p className="text-xs text-amber-700">
                Install OpenCode with <code className="font-mono text-[11px]">npm i -g opencode-ai</code>, then connect a
                provider (OpenRouter, Anthropic, OpenAI…) with <code className="font-mono text-[11px]">opencode auth login</code>.
              </p>
            )}
            {active === "cursor" && !installed("cursor") && (
              <p className="text-xs text-amber-700">
                Install Cursor's agent CLI with{" "}
                <code className="font-mono text-[11px]">curl https://cursor.com/install -fsS | bash</code>, then sign in with{" "}
                <code className="font-mono text-[11px]">agent login</code>.
              </p>
            )}
            {modelAgent && (
              <div className="space-y-1.5 pt-1">
                <label htmlFor="jot-agent-model" className="text-xs font-medium text-stone-700">
                  {AGENT_NAMES[modelAgent]} model
                </label>
                <Input
                  id="jot-agent-model"
                  value={modelDraft}
                  disabled={savingModel}
                  spellCheck={false}
                  placeholder={active === "opencode" ? "openrouter/anthropic/claude-sonnet-4.5" : "sonnet-4.5"}
                  onChange={(e) => setModelDraft(e.target.value)}
                  onBlur={() => void handleModel(modelDraft)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleModel(modelDraft);
                    if (e.key === "Escape") setModelDraft(savedModel);
                  }}
                  className="h-8 font-mono text-xs"
                />
                <p className="text-xs leading-relaxed text-stone-500">
                  {active === "opencode" ? (
                    <>
                      Leave empty for OpenCode's default. For{" "}
                      <span className="font-medium text-stone-700">OpenRouter</span>, use{" "}
                      <code className="font-mono text-[11px] text-stone-700">openrouter/&lt;model&gt;</code> and sign in with{" "}
                      <code className="font-mono text-[11px] text-stone-700">opencode auth login</code> or set{" "}
                      <code className="font-mono text-[11px] text-stone-700">OPENROUTER_API_KEY</code>.
                    </>
                  ) : (
                    <>
                      Leave empty for Cursor's default, or name one of the models your Cursor plan offers.
                    </>
                  )}
                </p>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-stone-800">
              <ClipboardList className="h-3.5 w-3.5 text-amber-600" />
              Plans
            </div>
            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs">
              {(
                [
                  { id: "openspec", label: "OpenSpec" },
                  { id: "none", label: "Off" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingPlanner}
                  onClick={() => void handlePlanner(opt.id)}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium transition-colors",
                    planner === opt.id ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-stone-500">
              Turn jots into OpenSpec changes with <span className="font-medium text-stone-700">Plan this</span>.
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/80 p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-800">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                Agent skills
              </div>
              <Badge variant={config?.skillInstalled ? "emerald" : "amber"}>
                {config?.skillInstalled ? "Installed" : "Missing"}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-stone-500">
              <code className="font-mono text-[11px] text-stone-700">/jot-attach</code> and{" "}
              <code className="font-mono text-[11px] text-stone-700">/jot-plan</code> in{" "}
              <code className="font-mono text-[11px] text-stone-700">.claude/skills/</code>, used by Claude Code, OpenCode
              and Cursor.
            </p>
            <Button type="button" variant="outline" size="xs" onClick={handleReinstallSkill} disabled={reinstalling}>
              <RefreshCw className={cn("h-3 w-3", reinstalling && "animate-spin")} />
              {config?.skillInstalled ? "Refresh skills" : "Install skills"}
            </Button>
          </div>

          {feedback && <p className="text-xs font-medium text-stone-700">{feedback}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
