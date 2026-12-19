import Link from "next/link";
import { Logo } from "./logo";

export function AppHeader() {
  return (
    <header className="topbar">
      <Logo />
      <nav className="nav" aria-label="Account">
        <Link href="/account/billing">Billing</Link>
        <Link href="/account">Mezair account</Link>
      </nav>
    </header>
  );
}
