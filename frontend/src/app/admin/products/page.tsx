"use client";

import { useState } from "react";
import Link from "next/link";
import { AdminTable, type AdminTableColumn } from "@/components/admin/AdminTable";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { PriceDisplay } from "@/components/catalog/PriceDisplay";
import { Alert } from "@/components/feedback/Alert";
import { buttonLinkClassName } from "@/components/forms/Button";
import { Icon } from "@/components/ui/Icon";
import { SelectField } from "@/components/forms/SelectField";
import { useAdminProducts } from "@/lib/admin/products/useAdminProducts";
import { useCursorPagination } from "@/lib/admin/useCursorPagination";
import { useDebouncedValue } from "@/lib/shared/useDebouncedValue";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import type { ProductType, RawAdminProductDetail } from "@/lib/admin/products/productAdminTypes";
import { productShopIssues, type ShopContext, type ShopIssue } from "@/lib/admin/products/shopIssues";
import { useReferenceDataList } from "@/lib/admin/referenceData/useReferenceData";
import { useAdminSettings } from "@/lib/admin/settings/useAdminSettings";

const SEARCH_DEBOUNCE_MS = 300;

function ShopStatus({ issues }: { issues: ShopIssue[] }) {
  if (issues.length === 0) return <StatusBadge label="In the shop" tone="positive" />;
  return (
    <span className="flex flex-wrap gap-1">
      {issues.map((issue) => (
        <StatusBadge key={issue.label} label={issue.label} tone={issue.tone} />
      ))}
    </span>
  );
}

function columns(context: (row: RawAdminProductDetail) => ShopContext): readonly AdminTableColumn<RawAdminProductDetail>[] {
  return [
    { header: "Name", render: (row) => row.name },
    { header: "Type", render: (row) => (row.type === "physical" ? "Physical" : "Digital file") },
    {
      header: "Price",
      render: (row) => <PriceDisplay amountCents={row.price.amount_cents} currency={row.price.currency} />,
    },
    // Why a product isn't in the shop, or can't be bought there (walkthrough A7).
    { header: "Shop status", render: (row) => <ShopStatus issues={productShopIssues(row, context(row))} /> },
  ];
}

export default function AdminProductsPage() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState<ProductType | "">("");
  const [archived, setArchived] = useState(false);
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);
  const pagination = useCursorPagination(`${debouncedSearch}|${type}|${archived}`);

  const { data, isLoading, isError, error } = useAdminProducts({
    cursor: pagination.cursor,
    q: debouncedSearch || undefined,
    type: type || undefined,
    ...(archived ? { deleted: true } : {}),
  });
  // Archived categories included, so a product in one can say so.
  const categories = useReferenceDataList("categories", true);
  const settings = useAdminSettings();
  const whatsapp = settings.data?.find((setting) => setting.key === "whatsapp_number")?.value;
  const byId = new Map((categories.data ?? []).map((category) => [category.id, category]));
  const tableColumns = columns((row) => ({
    category: byId.get(row.category_id),
    whatsappNumber: typeof whatsapp === "string" && whatsapp ? whatsapp : null,
  }));

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="break-words font-headline text-headline-lg text-on-surface">Products</h1>
        <Link href="/admin/products/new" className={buttonLinkClassName("primary")}>
          <Icon name="add" className="h-5 w-5" />
          New product
        </Link>
      </div>

      {isError && (
        <div className="mt-4">
          <Alert variant="error" message={describeAdminError(error)} />
        </div>
      )}

      <div className="mt-6 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm tablet:p-6">
        <div className="grid max-w-xl gap-4 tablet:grid-cols-2">
          <SelectField label="Type" value={type} onChange={(e) => setType(e.target.value as ProductType | "")}>
            <option value="">All types</option>
            <option value="physical">Physical</option>
            <option value="stl">Digital file</option>
          </SelectField>
          <SelectField label="Show" value={archived ? "archived" : ""} onChange={(e) => setArchived(e.target.value === "archived")}>
            <option value="">Current products</option>
            <option value="archived">Archived products</option>
          </SelectField>
        </div>
      </div>

      <div className="mt-6">
        <AdminTable
          columns={tableColumns}
          rows={data?.items ?? []}
          getRowKey={(row) => row.id}
          isLoading={isLoading}
          emptyMessage="No products found."
          searchValue={search}
          onSearchChange={setSearch}
          searchLabel="Search by name"
          hasPrevious={pagination.hasPrevious}
          hasNext={data?.next_cursor != null}
          onPrevious={pagination.goPrevious}
          onNext={() => {
            if (data?.next_cursor) {
              pagination.goNext(data.next_cursor);
            }
          }}
          rowActions={(row) => (
            <Link
              href={`/admin/products/${row.id}`}
              className="font-semibold text-primary underline underline-offset-2 hover:text-primary-container"
            >
              View
            </Link>
          )}
        />
      </div>
    </>
  );
}
