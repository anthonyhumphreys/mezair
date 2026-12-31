import type { Metadata } from "next";
import { SiteHeader } from "@/components/site/header";
import { AccountChrome } from "@/components/account/account-chrome";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Account | Mezair",
  robots: { index: false, follow: false }
};

export default function AccountLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // The header checks WorkOS on the server. Rendering it inside the client
  // navigation shell would drop the Account link during hydration.
  return <AccountChrome header={<SiteHeader active="/account" reading />}>{children}</AccountChrome>;
}
