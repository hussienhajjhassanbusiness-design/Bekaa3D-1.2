"use client";

import { Suspense, useId, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/forms/Button";
import { Icon } from "@/components/ui/Icon";
import { dayEndExclusive, dayStart } from "@/lib/admin/dateRange";
import { isOrderId } from "@/lib/orders/orderModel";
import { AdminTable, type AdminTableColumn } from "@/components/admin/AdminTable";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { PriceDisplay } from "@/components/catalog/PriceDisplay";
import { Alert } from "@/components/feedback/Alert";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { SelectField } from "@/components/forms/SelectField";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import type { AdminOrderSummaryReadDTO } from "@/lib/admin/orders/adminOrderTypes";
import { useAdminOrders } from "@/lib/admin/orders/useAdminOrders";
import { useCursorPagination } from "@/lib/admin/useCursorPagination";
import { formatOrderDate, fulfillmentLabel } from "@/lib/orders/orderFormat";
import { adminPaymentMethodLabel, noPaymentText } from "@/lib/admin/orders/adminOrderPresentation";
import { ORDER_STATUS_OPTIONS, filtersFromUrl, type AdminOrderListFilters as Filters } from "@/lib/admin/orders/orderListFilters";
import { describeOrderStatus } from "@/lib/orders/orderStatus";
import { useDebouncedValue } from "@/lib/shared/useDebouncedValue";
import { ORDER_NUMBER_QUERY_MAX_LENGTH, normalizeOrderNumberQuery } from "@/lib/admin/orders/orderNumberQuery";
import { DateField } from "@/components/forms/DateField";

// FVS-030 (phase 5H) — the order queue, GET /api/v1/admin/orders.
// Protection: AdminShell's AdminGuard (admin + MFA); a customer gets 404.
// Filters are exactly the backend's: status (pending_payment = "Awaiting
// payment", ADR-057), to_start, fulfillment method, payment method, the
// "cash due" view (payment_due), an exact order-number lookup, ?customer_id
// from the customer page and a placed-date range. ?status= and ?to_start=
// open it pre-filtered (the "To do" page). Newest first, keyset cursor.


const COLUMNS: readonly AdminTableColumn<AdminOrderSummaryReadDTO>[] = [
  {
    header: "Order",
    render: (row) => (
      <Link
        href={`/admin/orders/${row.id}`}
        className="whitespace-nowrap font-label font-semibold text-primary underline underline-offset-2 hover:text-primary-container"
      >
        {row.order_number}
      </Link>
    ),
  },
  { header: "Customer", render: (row) => row.customer_email },
  {
    header: "Status",
    render: (row) => {
      const d = describeOrderStatus(row.status);
      return <StatusBadge label={d.label} tone={d.tone} />;
    },
  },
  { header: "Fulfillment", render: (row) => fulfillmentLabel(row.fulfillment_method) },
  {
    header: "Payment",
    render: (row) =>
      row.payment_due && row.amount_due ? (
        <span>
          Cash due <PriceDisplay amountCents={row.amount_due.amount_cents} currency={row.amount_due.currency} />
        </span>
      ) : row.status === "cancelled" ? (
        noPaymentText(row.status)
      ) : (
        adminPaymentMethodLabel(row.payment_method)
      ),
  },
  {
    header: "Total",
    render: (row) => <PriceDisplay amountCents={row.total.amount_cents} currency={row.total.currency} />,
  },
  { header: "Placed", render: (row) => formatOrderDate(row.placed_at) },
];

function AdminOrdersPageContent() {
  const params = useSearchParams();
  const customerParam = params.get("customer_id");
  const customerId = customerParam && isOrderId(customerParam) ? customerParam : undefined;
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filters, setFilters] = useState<Filters>(() => filtersFromUrl(params));
  // A new link (?status=, ?to_start=) replaces the filters; the page itself stays mounted.
  const urlFilters = JSON.stringify(filtersFromUrl(params));
  const [seenUrlFilters, setSeenUrlFilters] = useState(urlFilters);
  if (urlFilters !== seenUrlFilters) {
    setSeenUrlFilters(urlFilters);
    setFilters(filtersFromUrl(params));
  }
  const [orderNumber, setOrderNumber] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const activeFilters = Object.keys(filters).length + (from ? 1 : 0) + (to ? 1 : 0);
  // Exact match only (see orderNumberQuery.ts); blank = no filter.
  const number = useDebouncedValue(normalizeOrderNumberQuery(orderNumber) ?? "", 300);
  const pagination = useCursorPagination(JSON.stringify({ ...filters, number, customerId, from, to }));
  const { data, isLoading, isError, error } = useAdminOrders({
    ...filters,
    ...(customerId ? { customer_id: customerId } : {}),
    ...(dayStart(from) ? { placed_after: dayStart(from) } : {}),
    ...(dayEndExclusive(to) ? { placed_before: dayEndExclusive(to) } : {}),
    order_number: number || undefined,
    cursor: pagination.cursor,
  });

  function set<K extends keyof Filters>(key: K, value: Filters[K] | undefined) {
    setFilters((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  return (
    <>
      <h1 className="break-words font-headline text-headline-lg text-on-surface">Orders</h1>
      {customerId && (
        <p className="mt-4 rounded-control border border-info-outline bg-info-container px-4 py-3 font-body text-body-md text-on-info-container">
          Showing one customer&apos;s orders.{" "}
          <Link
            href="/admin/orders"
            className="font-semibold text-primary underline underline-offset-2 hover:text-primary-container"
          >
            Show all
          </Link>
        </p>
      )}
      {/* Phones: seven filters would push the list a screen down, so they fold behind one button. */}
      <div className="mt-6 tablet:hidden">
        <Button
          id={`${filtersId}-toggle`}
          type="button"
          variant="outline"
          className="min-h-11 w-full"
          aria-expanded={filtersOpen}
          aria-controls={filtersId}
          onClick={() => setFiltersOpen((open) => !open)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setFiltersOpen(false);
          }}
        >
          <Icon name="filter-list" className="h-4 w-4" />
          {activeFilters > 0 ? `Filters (${activeFilters})` : "Filters"}
        </Button>
      </div>
      <div
        id={filtersId}
        onKeyDown={(event) => {
          if (event.key === "Escape" && filtersOpen) {
            setFiltersOpen(false);
            document.getElementById(`${filtersId}-toggle`)?.focus();
          }
        }}
        className={`${filtersOpen ? "grid" : "hidden"} mt-4 gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm tablet:mt-6 tablet:grid tablet:p-6 tablet:grid-cols-2 desktop:grid-cols-3`}
      >
        <DateField label="Placed from" value={from} onChange={setFrom} />
        <DateField label="Placed to" value={to} onChange={setTo} />
        <SelectField
          label="Status"
          value={filters.status ?? ""}
          onChange={(e) => set("status", (e.target.value || undefined) as Filters["status"])}
        >
          <option value="">Any status</option>
          {ORDER_STATUS_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Fulfillment"
          value={filters.fulfillment_method ?? ""}
          onChange={(e) => set("fulfillment_method", (e.target.value || undefined) as Filters["fulfillment_method"])}
        >
          <option value="">Any</option>
          <option value="delivery">Delivery</option>
          <option value="pickup">Pickup</option>
        </SelectField>
        <SelectField
          label="Payment"
          value={filters.payment_method ?? ""}
          onChange={(e) => set("payment_method", (e.target.value || undefined) as Filters["payment_method"])}
        >
          <option value="">Any</option>
          <option value="cash">{adminPaymentMethodLabel("cash")}</option>
          <option value="online">{adminPaymentMethodLabel("online")}</option>
        </SelectField>
        <SelectField
          label="Cash due"
          value={filters.payment_due === undefined ? "" : String(filters.payment_due)}
          onChange={(e) => set("payment_due", e.target.value === "" ? undefined : e.target.value === "true")}
        >
          <option value="">All orders</option>
          <option value="true">Cash due only</option>
          <option value="false">No cash due</option>
        </SelectField>
        <SelectField
          label="Work"
          value={filters.to_start ? "true" : ""}
          onChange={(e) => set("to_start", e.target.value === "true" ? true : undefined)}
        >
          <option value="">All orders</option>
          <option value="true">To start (paid, not started)</option>
        </SelectField>
      </div>
      {isError && (
        <div className="mt-4">
          <Alert variant="error" message={describeAdminError(error)} />
        </div>
      )}
      <div className="mt-6">
        <AdminTable
          columns={COLUMNS}
          rows={data?.items ?? []}
          getRowKey={(row) => row.id}
          isLoading={isLoading}
          emptyMessage={
            number
              ? `No order has the number ${number}. Check that you entered the full order number.`
              : "No orders match these filters."
          }
          searchValue={orderNumber}
          onSearchChange={setOrderNumber}
          searchLabel="Order number"
          searchFieldProps={{
            hint: "Enter the full order number. Partial numbers don't match.",
            placeholder: "B3D-XXXXXXXX",
            maxLength: ORDER_NUMBER_QUERY_MAX_LENGTH,
            mono: true,
            autoComplete: "off",
            spellCheck: false,
          }}
          hasPrevious={pagination.hasPrevious}
          hasNext={data?.next_cursor != null}
          onPrevious={pagination.goPrevious}
          onNext={() => {
            if (data?.next_cursor) pagination.goNext(data.next_cursor);
          }}
        />
      </div>
    </>
  );
}

// useSearchParams() needs a Suspense boundary to keep the page prerenderable
// (Next.js App Router; same convention as /login).
export default function AdminOrdersPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <AdminOrdersPageContent />
    </Suspense>
  );
}
