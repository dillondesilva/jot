import { cn } from "@/lib/utils";

interface WordCountRingProps {
  wordCount: number;
  maxWords: number;
}

export function WordCountRing({ wordCount, maxWords }: WordCountRingProps) {
  const ratio = maxWords > 0 ? wordCount / maxWords : 0;
  const clamped = Math.min(1, Math.max(0, ratio));
  const remaining = maxWords - wordCount;
  const isOver = remaining < 0;
  const isNear = !isOver && ratio >= 0.85;

  const size = 24;
  const strokeWidth = 2.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped);

  const strokeColor = isOver
    ? "stroke-red-500"
    : isNear
      ? "stroke-amber-500"
      : "stroke-stone-900";

  return (
    <div
      className="flex items-center gap-2 select-none"
      title={`${wordCount} of ${maxWords} words used`}
    >
      <span
        className={cn(
          "font-mono text-xs tabular-nums transition-colors",
          isOver
            ? "font-semibold text-red-600"
            : isNear
              ? "font-medium text-amber-600"
              : "text-stone-400"
        )}
      >
        {isOver ? `${remaining} over` : `${wordCount} / ${maxWords}`}
      </span>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90 shrink-0"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-stone-200"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          className={cn("transition-all duration-150", strokeColor)}
        />
      </svg>
    </div>
  );
}
