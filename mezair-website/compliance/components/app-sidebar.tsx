import Link from "next/link";

export function AppSidebar({
  organisationName,
  active = "Overview",
}: {
  organisationName: string;
  active?: string;
}) {
  const links = [
    ["Overview", "/compliance"],
    ["Projects", "/compliance/projects"],
    ["Frameworks", "/compliance/frameworks"],
    ["Evidence", "/compliance/evidence"],
    ["Audit mode", "/compliance/audit"],
    ["Settings", "/compliance/settings"],
  ];
  const items = links.map(([label, href]) => (
    <Link className={active === label ? "active" : ""} href={href} key={href}>
      {label}
    </Link>
  ));
  return (
    <>
      <aside className="sidebar">
        <div className="org-label">
          Organisation<strong>{organisationName}</strong>
        </div>
        <nav className="side-nav" aria-label="Workspace">
          {items}
        </nav>
      </aside>
      <nav className="mobile-nav" aria-label="Workspace">
        {items}
      </nav>
    </>
  );
}
