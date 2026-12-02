"use client";

import { StlFilesList } from "@/components/stl/StlFilesList";
import { PageHeader } from "@/components/ui/PageHeader";

// FE-07 — the customer's owned STL files. AccountLayout supplies
// ProtectedRoute, the account nav and the content landmark.
export default function AccountStlFilesPage() {
  return (
    <>
      <PageHeader eyebrow="Account" title="My STL files" description="The STL files you own, newest purchase first." />
      <StlFilesList />
    </>
  );
}
