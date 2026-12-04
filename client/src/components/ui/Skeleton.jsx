import { Card } from "./Card";

export function Skeleton({ className = "", ...props }) {
  return (
    <div
      aria-hidden="true"
      className={`skeleton-shimmer rounded-md ${className}`}
      {...props}
    />
  );
}

export function MetricCardSkeleton() {
  return (
    <Card className="flex min-h-[144px] flex-col justify-between p-5" aria-hidden="true">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-2.5 h-10 w-24 rounded-lg" />
        </div>
        <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
      </div>
      <Skeleton className="h-3 w-36" />
    </Card>
  );
}
