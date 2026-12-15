import { useEffect, useState } from "react";
import { Bot, CheckCircle2, ClipboardList, RefreshCw, SlidersHorizontal } from "lucide-react";
import type { AgentSetting, AgentStatus, JotConfigResponse, PlannerKind } from "@shared/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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

  useEffect(() => {
    if (open) setFeedback(null);
  }, [open]);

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
  const installed = (id: "claude" | "opencode") => agents?.[id].installed;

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
              Used by chat, <code className="font-mono text-[11px] text-stone-700">@jotai</code> and the Attach and Plan
              buttons.{" "}
              {agents && (
                <>
                  Using <span className="font-medium text-stone-700">{agents.active === "opencode" ? "OpenCode" : "Claude Code"}</span>
                  {agentSetting === "auto" && " (Claude Code if it's installed, else OpenCode)"}.{" "}
                </>
              )}
              <span className="whitespace-nowrap">
                Claude Code {installed("claude") ? "✓" : "not found"} · OpenCode {installed("opencode") ? "✓" : "not found"}
              </span>
            </p>
            {agents?.active === "opencode" && !installed("opencode") && (
              <p className="text-xs text-amber-700">
                Install OpenCode with <code className="font-mono text-[11px]">npm i -g opencode-ai</code>, then pick a model
                with <code className="font-mono text-[11px]">opencode auth login</code>.
              </p>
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
              <code className="font-mono text-[11px] text-stone-700">.claude/skills/</code>, used by both Claude Code and
              OpenCode.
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
