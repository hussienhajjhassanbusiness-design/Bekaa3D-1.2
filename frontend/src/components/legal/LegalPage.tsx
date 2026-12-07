import { Alert } from "@/components/feedback/Alert";
import { Container } from "@/components/ui/Container";

export interface LegalSection {
  heading: string;
  // What the owner's text for this section must cover: prompts, not policy.
  covers: readonly string[];
}

export interface LegalPageProps {
  title: string;
  intro: string;
  sections: readonly LegalSection[];
}

// Shown on every legal page until the owner's final wording replaces the
// placeholder sections (DEPLOY-production-plan.md §11 item 4).
export const LEGAL_PLACEHOLDER_NOTICE =
  "Placeholder: this page is not the final text. The shop owner's reviewed wording will replace it.";
export const LEGAL_SECTION_PLACEHOLDER = "[Placeholder: owner to write this section.]";

// The shell of /privacy and /terms (C4). Same storefront composition as
// /about: mono eyebrow, display h1, one white card. Each section shows the
// placeholder marker and the list of points the final text must cover, so a
// visitor can never mistake it for the real policy.
export function LegalPage({ title, intro, sections }: LegalPageProps) {
  return (
    <Container className="py-12 tablet:py-16">
      <div className="mx-auto max-w-3xl">
        <p className="mb-3 font-label text-label-caps uppercase tracking-widest text-primary">Legal</p>
        <h1 className="font-display text-display text-on-surface">{title}</h1>
        <p className="mt-4 text-body-lg text-on-surface-variant">{intro}</p>

        <div className="mt-8">
          <Alert variant="warning" message={LEGAL_PLACEHOLDER_NOTICE} />
        </div>

        <div className="mt-8 flex flex-col gap-8 rounded-card border border-outline-variant/30 bg-surface-container-lowest p-6 text-body-md text-on-surface-variant shadow-sm tablet:p-8">
          {sections.map((section) => (
            <section key={section.heading} aria-labelledby={sectionId(section.heading)}>
              <h2 id={sectionId(section.heading)} className="font-headline text-headline-md text-on-surface">
                {section.heading}
              </h2>
              <p className="mt-2 italic">{LEGAL_SECTION_PLACEHOLDER}</p>
              <ul className="mt-3 list-disc space-y-1 pl-5">
                {section.covers.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Container>
  );
}

function sectionId(heading: string): string {
  return `legal-${heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}`;
}
