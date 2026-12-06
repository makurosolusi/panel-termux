import { Link } from "react-router";
import type { LegalInfo } from "@/shared/legal.types";
import { tLegal } from "@/web/i18n/en.legal";
import { BrandLogo } from "@/web/layout/brand.logo";
import { useDocumentTitle } from "@/web/layout/document.title";
import { useApiQuery } from "@/web/shared/use-api-query";

const t = tLegal;

type Doc = { title: string; intro: string; sections: readonly { title: string; body: string }[] };

function LegalPage({ doc }: { doc: Doc }) {
  useDocumentTitle(doc.title);
  const { data } = useApiQuery<LegalInfo>("/api/legal");
  return (
    <div className="min-h-svh bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-2xl items-center px-4">
          <Link to="/" className="rounded-md" aria-label={t.back}>
            <BrandLogo />
          </Link>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">{doc.title}</h1>
        <p className="text-sm text-muted-foreground">{doc.intro}</p>
        {doc.sections.map((s) => (
          <section key={s.title} className="flex flex-col gap-1.5">
            <h2 className="text-base font-semibold">{s.title}</h2>
            <p className="text-sm">{s.body}</p>
          </section>
        ))}
        <p className="text-sm">
          {t.contactLabel}: {data?.contact ?? t.noContact}
        </p>
      </main>
    </div>
  );
}

/** Public /privacy (no sign-in). */
export const PrivacyPage = () => <LegalPage doc={t.privacy} />;
/** Public /terms (no sign-in). */
export const TermsPage = () => <LegalPage doc={t.terms} />;
