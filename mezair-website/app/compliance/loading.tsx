export default function DashboardLoading() {
  return (
    <main className="main" aria-busy="true" aria-label="Loading dashboard">
      <div className="skeleton skeleton-title" />
      <div className="skeleton skeleton-panel" />
    </main>
  );
}
