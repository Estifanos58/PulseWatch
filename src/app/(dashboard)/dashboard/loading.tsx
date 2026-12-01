export default function DashboardLoading() {
  return (
    <div className="space-y-8 animate-pulse">
      <div className="border-b border-border pb-6 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="h-8 w-56 rounded bg-muted" />
            <div className="h-4 w-72 rounded bg-muted" />
          </div>
          <div className="h-9 w-28 rounded-lg bg-muted" />
        </div>
        <div className="space-y-2 pt-1">
          <div className="flex justify-between">
            <div className="h-3 w-44 rounded bg-muted" />
            <div className="h-3 w-28 rounded bg-muted" />
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted" />
        </div>
      </div>

      <div className="rounded-xl border border-border bg-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="p-5 space-y-2.5">
            <div className="h-3 w-20 rounded bg-muted" />
            <div className="h-8 w-12 rounded bg-muted" />
            <div className="h-3 w-36 rounded bg-muted" />
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="h-14 border-b border-border bg-card-elevated/60 px-5 flex items-center justify-between">
          <div className="h-4 w-44 rounded bg-muted" />
          <div className="h-3 w-24 rounded bg-muted" />
        </div>
        <div className="divide-y divide-border">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-14 px-5 flex items-center justify-between">
              <div className="h-4 w-48 rounded bg-muted" />
              <div className="h-4 w-24 rounded bg-muted" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
