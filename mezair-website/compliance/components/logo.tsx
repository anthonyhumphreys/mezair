import Link from "next/link";

export function Logo() {
  return (
    <Link className="brand" href="/">
      <span className="brand-mark" aria-hidden="true">
        M
      </span>
      <span>Mezair Compliance</span>
    </Link>
  );
}
