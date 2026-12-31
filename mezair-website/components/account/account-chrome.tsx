"use client";

import { usePathname } from "next/navigation";

import { AccountNav } from "@/components/account/account-nav";
import { SiteFooter } from "@/components/site/footer";

export function AccountChrome({ header, children }: Readonly<{
  header: React.ReactNode;
  children: React.ReactNode;
}>) {
  const pathname = usePathname();
  const isWorkspace = pathname === "/account/workspace" || pathname.startsWith("/account/workspace/");

  if (isWorkspace) {
    return (
      <div className="h-dvh overflow-hidden bg-background">
        <main id="main-content" className="min-w-0">
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {header}
      <div className="site-wrap grid grid-cols-1 gap-8 py-10 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12">
        <aside className="lg:pt-1">
          <div className="lg:sticky lg:top-8">
            <AccountNav />
          </div>
        </aside>
        <main id="main-content" className="min-w-0">
          {children}
        </main>
      </div>
      <SiteFooter />
    </div>
  );
}
