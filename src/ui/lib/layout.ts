import { useCallback, useEffect, useRef, useState } from "react";

export type RightTab = "diagrams" | "links" | "chat";

export interface LayoutState {
  leftOpen: boolean;
  rightOpen: boolean;
  terminalOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  terminalHeight: number;
  rightTab: RightTab;
}

const STORAGE_KEY = "jot.layout.v1";

export const LAYOUT_LIMITS = {
  leftWidth: { min: 200, max: 420 },
  rightWidth: { min: 260, max: 640 },
  terminalHeight: { min: 140, max: 900 },
} as const;

function isNarrowViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 1024;
}

function defaultLayout(): LayoutState {
  const narrow = isNarrowViewport();
  return {
    leftOpen: !narrow,
    rightOpen: !narrow,
    terminalOpen: false,
    leftWidth: 260,
    rightWidth: 320,
    terminalHeight: 300,
    rightTab: "diagrams",
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function loadLayout(): LayoutState {
  const fallback = defaultLayout();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LayoutState>;
    const merged = { ...fallback, ...parsed };
    // Sidebars always start closed on narrow screens, where they overlay the document
    if (isNarrowViewport()) {
      merged.leftOpen = false;
      merged.rightOpen = false;
    }
    if (!["diagrams", "links", "chat"].includes(merged.rightTab)) {
      merged.rightTab = "diagrams";
    }
    return merged;
  } catch {
    return fallback;
  }
}

/**
 * Obsidian-style workspace layout (left sidebar, centred document, right
 * sidebar, bottom terminal drawer), persisted to localStorage so the
 * workspace reopens the way it was left.
 */
export function useLayoutState() {
  const [layout, setLayout] = useState<LayoutState>(loadLayout);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Storage may be unavailable (private mode); layout just won't persist
    }
  }, [layout]);

  const update = useCallback((patch: Partial<LayoutState>) => {
    setLayout((prev) => ({ ...prev, ...patch }));
  }, []);

  const toggle = useCallback((key: "leftOpen" | "rightOpen" | "terminalOpen") => {
    setLayout((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const resize = useCallback(
    (key: "leftWidth" | "rightWidth" | "terminalHeight", value: number) => {
      const limits = LAYOUT_LIMITS[key];
      const max = key === "terminalHeight" ? Math.min(limits.max, window.innerHeight - 160) : limits.max;
      setLayout((prev) => ({ ...prev, [key]: clamp(value, limits.min, max) }));
    },
    []
  );

  return { layout, update, toggle, resize };
}

/**
 * Returns a mousedown handler that reports the pointer delta while dragging.
 * `axis` "x" for column handles, "y" for the terminal drawer handle.
 */
export function useDragResize(axis: "x" | "y", onDrag: (startValue: number, delta: number) => void) {
  const stateRef = useRef<{ start: number; startValue: number } | null>(null);
  const onDragRef = useRef(onDrag);
  onDragRef.current = onDrag;

  return useCallback(
    (e: React.MouseEvent, startValue: number) => {
      e.preventDefault();
      stateRef.current = { start: axis === "x" ? e.clientX : e.clientY, startValue };
      document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: MouseEvent) => {
        if (!stateRef.current) return;
        const pos = axis === "x" ? ev.clientX : ev.clientY;
        onDragRef.current(stateRef.current.startValue, pos - stateRef.current.start);
      };
      const onUp = () => {
        stateRef.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [axis]
  );
}
