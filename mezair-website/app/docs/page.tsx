import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { DocsSearch } from "@/components/site/docs-search";
import { SiteFooter } from "@/components/site/footer";
import { SiteHeader } from "@/components/site/header";
import { MezairMark } from "@/components/site/mezair-mark";
import { getDocs, toSearchItems } from "@/lib/docs";
import { pageMetadata } from "@/lib/metadata";
import { products } from "@/lib/site";

export const metadata = pageMetadata({
  title: "Docs | Mezair",
  description: "Guides and reference for Mezair Desktop, Sync & Mesh, Registry, Node Base and Cloud.",
  path: "/docs"
});

const ways = [
  {
    title: "New to Mezair",
    body: "What each part does, which one you need, and how they fit together.",
    href: "/docs/overview",
    cta: "Start here"
  },
  {
    title: "Setting it up",
    body: "Install the app, connect an agent, and take your first task from prompt to reviewed change.",
    href: "/docs/desktop/quickstart",
    cta: "Quickstart"
  },
  {
    title: "Looking something up",
    body: "Commands, settings, limits and fixes for common problems.",
    href: "/docs/desktop/troubleshooting",
    cta: "Troubleshooting"
  }
];

export default async function DocsIndexPage() {
  const docs = await getDocs();

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader active="/docs" reading />
      <main id="main-content">
        <div className="chrome">
          <section className="orange hero compact">
            <MezairMark className="giant" />
            <div className="wrap">
              <h1>
                Everything you need <br className="hidden sm:block" />
                to run Mezair.
              </h1>
              <div className="hero-row">
                <p className="lead">
                  Start with the part you&apos;re using, or search. Every page says plainly what works today and what
                  doesn&apos;t yet.
                </p>
                <div className="hero-search">
                  <DocsSearch docs={toSearchItems(docs)} />
                </div>
              </div>
            </div>
          </section>
        </div>

        <section className="site-wrap py-16 lg:py-24" aria-label="Ways in">
          <ul>
            {ways.map((way) => (
              <li key={way.title} className="border-t">
                <Link
                  href={way.href}
                  className="group grid gap-x-10 gap-y-2 py-7 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_auto] md:items-baseline"
                >
                  <span className="font-display text-display-2">{way.title}</span>
                  <span className="text-lg leading-7 text-muted-foreground">{way.body}</span>
                  <span className="inline-flex items-center gap-2 font-semibold underline decoration-accent decoration-2 underline-offset-[6px] md:w-40">
                    {way.cta}
                    <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="border-t bg-muted/60 py-16 lg:py-24" aria-labelledby="products-heading">
          <div className="site-wrap">
            <h2 id="products-heading" className="font-display text-[clamp(2.6rem,6.6vw,5rem)]">Pick a product.</h2>
            <ul className="mt-12">
              {products.map((product) => (
                <li key={product.id} className="grid gap-4 border-t py-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,3fr)] lg:gap-10">
                  <div>
                    <h3 className="font-display text-display-3">
                      <Link href={product.href} className="decoration-accent decoration-2 underline-offset-[6px] hover:underline">
                        {product.title}
                      </Link>
                    </h3>
                    <p className="mt-2 text-sm text-muted-foreground">{product.statusLabel}</p>
                  </div>
                  <p className="text-lg leading-7 text-muted-foreground">{product.tagline}</p>
                  <ul className="grid content-start gap-1.5">
                    <li>
                      <Link href={product.startHref} className="font-semibold underline underline-offset-[5px] hover:decoration-2">
                        {product.startLabel}
                      </Link>
                    </li>
                    {product.links.slice(0, 2).map((link) => (
                      <li key={link.href}>
                        <Link href={link.href} className="text-muted-foreground underline-offset-[5px] hover:text-foreground hover:underline">
                          {link.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
