// StubPage — placeholder for pages not yet implemented. Honest scaffolding:
// names the page and what lands here, no fake content.
export function StubPage({ title, note }: { title: string; note: string }) {
  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">{title}</h1>
      </header>
      <div className="state-block">
        <div className="state-title">建设中</div>
        <div className="state-detail">{note}</div>
      </div>
    </div>
  );
}
