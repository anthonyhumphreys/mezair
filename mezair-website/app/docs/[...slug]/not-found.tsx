import Link from "next/link";
import { DocsSearch } from "@/components/site/docs-search";
import { SiteFooter } from "@/components/site/footer";
import { SiteHeader } from "@/components/site/header";
import { MezairMark } from "@/components/site/mezair-mark";
import { TrackDocsNotFound } from "@/components/site/private-analytics";
import { getDocs, toSearchItems } from "@/lib/docs";

export default async function DocsNotFound() {
  const docs = await getDocs();
  return (
    <>
      <SiteHeader active="/docs" reading />
      <TrackDocsNotFound />
      <main id="main-content" className="chrome">
        <section className="orange hero compact">
          <MezairMark className="giant" />
          <div className="wrap">
            <h1>
              No such page <br className="hidden sm:block" />
              in the docs.
            </h1>
            <div className="hero-row">
              <p className="lead">It may have moved. Search by product, command or heading, or start from the index.</p>
              <div className="hero-search">
                <DocsSearch docs={toSearchItems(docs)} />
                <Link href="/docs" className="text-link mt-3">Back to the docs</Link>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
