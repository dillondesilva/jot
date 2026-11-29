import { useEffect, useState } from "react";
import { CheckCircle2, RefreshCw, SlidersHorizontal } from "lucide-react";
import {
  MAX_MAX_WORDS,
  MIN_MAX_WORDS,
  type JotConfigResponse,
} from "@shared/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { jotApi } from "@/lib/api";

interface SettingsDialogProps {
  open: boolean;
  config: JotConfigResponse | null;
  onOpenChange: (open: boolean) => void;
  onConfigUpdated: (next: JotConfigResponse) => void;
}

const WORD_PRESETS = [280, 500, 800, 1200];

export function SettingsDialog({
  open,
  config,
  onOpenChange,
  onConfigUpdated,
}: SettingsDialogProps) {
  const [maxWords, setMaxWords] = useState(String(config?.effective.maxWords ?? 800));
  const [scope, setScope] = useState<"both" | "project" | "system">("both");
  const [saving, setSaving] = useState(false);
  const [reinstalling, setReinstalling] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (open && config) {
      setMaxWords(String(config.effective.maxWords));
      setFeedback(null);
    }
  }, [open, config]);

  const handleSave = async () => {
    const parsed = Number.parseInt(maxWords, 10);
    if (!Number.isFinite(parsed) || parsed < MIN_MAX_WORDS || parsed > MAX_MAX_WORDS) {
      setFeedback(`Enter a word limit between ${MIN_MAX_WORDS} and ${MAX_MAX_WORDS}.`);
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const updated = await jotApi.updateConfig(parsed, scope);
      onConfigUpdated(updated);
      onOpenChange(false);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleReinstallSkill = async () => {
    setReinstalling(true);
    try {
      await jotApi.reinstallSkill();
      const fresh = await jotApi.getConfig();
      onConfigUpdated(fresh);
      setFeedback("Reinstalled /jot-attach skill.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to reinstall skill.");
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
            Jot System Settings
          </DialogTitle>
          <DialogDescription>
            Keep jots crisp and tweet-sized by setting the maximum word budget.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          <div className="space-y-2">
            <label htmlFor="max-words-input" className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Maximum Word Limit
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="max-words-input"
                type="number"
                min={MIN_MAX_WORDS}
                max={MAX_MAX_WORDS}
                value={maxWords}
                onChange={(e) => setMaxWords(e.target.value)}
                className="font-mono"
              />
              <span className="text-xs text-stone-500 shrink-0">words</span>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {WORD_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setMaxWords(String(preset))}
                  className={`rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                    Number(maxWords) === preset
                      ? "border-stone-900 bg-stone-900 text-white"
                      : "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100"
                  }`}
                >
                  {preset}w
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Apply Setting To
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "both", label: "System + Project" },
                  { id: "project", label: "This Project" },
                  { id: "system", label: "System Default" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setScope(opt.id)}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                    scope === opt.id
                      ? "border-stone-900 bg-stone-900 text-white"
                      : "border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-800">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                Claude Code Skill
              </div>
              <Badge variant={config?.skillInstalled ? "emerald" : "amber"}>
                {config?.skillInstalled ? "/jot-attach ready" : "Missing"}
              </Badge>
            </div>
            <p className="text-xs text-stone-500 leading-relaxed">
              Installed at <code className="font-mono text-[11px] text-stone-700">.claude/skills/jot-attach/SKILL.md</code>.
            </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleReinstallSkill}
              disabled={reinstalling}
            >
              <RefreshCw className={`h-3 w-3 ${reinstalling ? "animate-spin" : ""}`} />
              {config?.skillInstalled ? "Refresh Skill" : "Install /jot-attach"}
            </Button>
          </div>

          {feedback && <p className="text-xs font-medium text-stone-700">{feedback}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={handleSave} disabled={saving}>
              {saving ? "Saving..." : "Save Settings"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
