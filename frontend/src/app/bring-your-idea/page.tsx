import type { Metadata } from "next";
import { BringYourIdeaForm } from "@/components/byi/BringYourIdeaForm";
import { PublicAsideCard, PublicAsideRow, PublicFormCard, PublicFormPage } from "@/components/forms/PublicFormLayout";
import { Icon } from "@/components/ui/Icon";

export const metadata: Metadata = {
  title: "Bring Your Idea — Bekaa3D",
};

// FVS (phase 6B-2) — `/bring-your-idea` (POST /api/v1/custom-requests). A
// request for a custom print: a lead the team follows up off the platform,
// never an order or a payment. No account needed.
// Redesign Batch 8 (DERIVED: S9 hero + form card, D8 dropzone). Each fact is
// said once: the upload limits live in the uploader's hint, the "no order, no
// charge" promise in the pill and step 3. No turnaround promise or price.
export default function BringYourIdeaPage() {
  return (
    <PublicFormPage
      title="Bring your idea"
      description={
        <p>
          Have something in mind that isn&apos;t in the shop? Tell us about it and add a few reference photos or
          sketches. We&apos;ll get back to you to discuss the details and a quote.
        </p>
      }
      pill={{ icon: "lightbulb", text: "No order, no payment" }}
      form={
        <PublicFormCard
          headingId="byi-form-heading"
          title="Describe your project"
          description="Fields marked optional can be left empty."
        >
          <BringYourIdeaForm />
        </PublicFormCard>
      }
      aside={
        <>
          <PublicAsideCard headingId="byi-next-heading" title="What happens next">
            <ol className="flex flex-col gap-6">
              <PublicAsideRow icon={<Icon name="send" className="h-5 w-5" />} label="1 · You send it">
                Your details, a description and up to five reference images.
              </PublicAsideRow>
              <PublicAsideRow icon={<Icon name="call" className="h-5 w-5" />} label="2 · We contact you">
                We get in touch by email or phone to talk through the details and a quote.
              </PublicAsideRow>
              <PublicAsideRow icon={<Icon name="verified" className="h-5 w-5" />} label="3 · You decide">
                Sending a request doesn&apos;t place an order or charge you anything.
              </PublicAsideRow>
            </ol>
          </PublicAsideCard>
        </>
      }
    />
  );
}
