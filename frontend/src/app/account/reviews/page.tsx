"use client";

import { MyReviewsList } from "@/components/reviews/MyReviewsList";
import { PageHeader } from "@/components/ui/PageHeader";

export default function AccountReviewsPage() {
  return (
    <>
      <PageHeader eyebrow="Account" title="Reviews" description="The product reviews you've written, newest first." />
      <MyReviewsList />
    </>
  );
}
