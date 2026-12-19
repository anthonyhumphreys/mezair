"use client";

export default function DashboardError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="main">
      <section className="card empty-state">
        <h1>We could not load this page</h1>
        <p>
          The service or one of its providers may be temporarily unavailable. Your saved records have not been
          changed.
        </p>
        <button className="button primary" onClick={reset}>
          Try again
        </button>
      </section>
    </main>
  );
}
