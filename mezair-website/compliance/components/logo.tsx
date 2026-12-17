import { MezairMark } from "@/components/site/mezair-mark";
import Link from "next/link";

export function Logo() {
  return (
    <Link className="brand" href="/compliance">
      <MezairMark className="h-6 w-10" />
      <span>Mezair Compliance</span>
    </Link>
  );
}
