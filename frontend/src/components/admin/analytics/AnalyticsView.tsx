"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AdminSection, ADMIN_LINK_CLASSES } from "@/components/admin/adminUi";
import { AdminTable, type AdminTableColumn } from "@/components/admin/AdminTable";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/forms/Button";
import { SelectField } from "@/components/forms/SelectField";
import { TextField } from "@/components/forms/TextField";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import {
  analyticsApi,
  analyticsKeys,
  checkDateRange,
  formatCents,
  type DateRangeParams,
  type RecentPurchaseDTO,
  type RevenueGroupBy,
} from "@/lib/admin/analytics/analyticsApi";
import { customRequestKeys, customRequestsAdminApi } from "@/lib/admin/customRequests/customRequestsAdminApi";
import { dayEndExclusive, dayStart } from "@/lib/admin/dateRange";
import { useCursorPagination } from "@/lib/admin/useCursorPagination";
import type { ApiError } from "@/lib/api/ApiError";
import { formatOrderDateTime } from "@/lib/orders/orderFormat";
import { BarList, StackedColumnChart } from "./AnalyticsCharts";
import { DateField } from "@/components/forms/DateField";
import { plural } from "@/lib/shared/plural";

// /admin/analytics: the server's figures for every /admin/analytics/*
// endpoint, nothing recomputed. One date range drives the dated reports
// (Beirut dates, inclusive); the funnel gets the same days as full
// timestamps (local midnight, `to` exclusive), as its endpoint requires.

export const ANALYTICS_MESSAGES = {
  range: "Choose a range of at most 366 days, with the end on or after the start.",
};

function describeError(error: unknown): string {
  const e = error as ApiError;
  if (e?.kind === "http" && (e.code === "INVALID_DATE_RANGE" || e.status === 422)) return ANALYTICS_MESSAGES.range;
  return describeAdminError(error);
}

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm">
      <dt className="font-label text-label-sm uppercase text-on-surface-variant">{label}</dt>
      <dd className="mt-2 break-words font-headline text-headline-md text-on-surface">{children}</dd>
      {hint && <dd className="mt-1 text-xs text-on-surface-variant">{hint}</dd>}
    </div>
  );
}

function QueryState({ query }: { query: { isLoading: boolean; isError: boolean; error: unknown } }) {
  if (query.isLoading) return <p className="text-body-md text-on-surface-variant">Loading…</p>;
  if (query.isError) return <Alert variant="error" message={describeError(query.error)} />;
  return null;
}

function bucketLabel(start: string, groupBy: RevenueGroupBy): string {
  const date = new Date(`${start}T00:00:00Z`);
  return groupBy === "month"
    ? date.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function AnalyticsView() {
  const [fromDraft, setFromDraft] = useState("");
  const [toDraft, setToDraft] = useState("");
  const [range, setRange] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<RevenueGroupBy>("day");
  const [minReviews, setMinReviews] = useState("3");
  const [revenueTable, setRevenueTable] = useState(false);

  const params: DateRangeParams = {
    ...(range.from ? { from: range.from } : {}),
    ...(range.to ? { to: range.to } : {}),
  };
  const funnelParams = {
    ...(dayStart(range.from) ? { from: dayStart(range.from) } : {}),
    ...(dayEndExclusive(range.to) ? { to: dayEndExclusive(range.to) } : {}),
  };
  const min = Math.min(1000, Math.max(1, Number.parseInt(minReviews, 10) || 1));

  const overview = useQuery({ queryKey: analyticsKeys.overview(params), queryFn: () => analyticsApi.overview(params) });
  const revenue = useQuery({
    queryKey: analyticsKeys.revenue(params, groupBy),
    queryFn: () => analyticsApi.revenue(params, groupBy),
  });
  const customers = useQuery({ queryKey: analyticsKeys.customers(params), queryFn: () => analyticsApi.customers(params) });
  const stl = useQuery({ queryKey: analyticsKeys.stlSales(params), queryFn: () => analyticsApi.stlSales(params) });
  const funnel = useQuery({
    queryKey: customRequestKeys.funnel(funnelParams),
    queryFn: () => customRequestsAdminApi.getFunnel(funnelParams),
  });
  const topRated = useQuery({ queryKey: analyticsKeys.topRated(min), queryFn: () => analyticsApi.topRated(min) });
  const wishlist = useQuery({ queryKey: analyticsKeys.wishlist(), queryFn: () => analyticsApi.wishlist() });

  function applyRange() {
    const problem = checkDateRange(fromDraft, toDraft);
    setRangeError(problem);
    if (!problem) setRange({ from: fromDraft, to: toDraft });
  }

  const shownRange = overview.data ? `${overview.data.from} – ${overview.data.to} (${overview.data.timezone})` : null;
  const money = (cents: number) => formatCents(cents, revenue.data?.currency ?? overview.data?.currency ?? "USD");

  return (
    <>
      <h1 className="break-words font-headline text-headline-lg text-on-surface">Analytics</h1>
      <p className="mt-2 max-w-3xl font-body text-body-md text-on-surface-variant">
        Revenue, customers and products, as the server counts them. Revenue is net of refunds and attributed per line.
      </p>

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          applyRange();
        }}
        className="mt-6 flex flex-wrap items-end gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm tablet:p-6"
      >
        <div className="min-w-[300px]">
          <DateField label="From" value={fromDraft} onChange={setFromDraft} />
        </div>
        <div className="min-w-[300px]">
          <DateField label="To" value={toDraft} onChange={setToDraft} error={rangeError ?? undefined} />
        </div>
        <Button type="submit">Apply</Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setFromDraft("");
            setToDraft("");
            setRangeError(null);
            setRange({ from: "", to: "" });
          }}
        >
          Last 30 days
        </Button>
        {shownRange && <p className="basis-full text-xs text-on-surface-variant">Showing {shownRange}.</p>}
      </form>

      <div className="mt-6 flex flex-col gap-6">
        <AdminSection title="Overview">
          <QueryState query={overview} />
          {overview.data && (
            <dl className="grid grid-cols-2 gap-3 tablet:grid-cols-3 desktop:grid-cols-6">
              <Stat
                label="Net revenue"
                hint={`Physical ${formatCents(overview.data.net.physical_cents, overview.data.currency)} · Digital files ${formatCents(overview.data.net.stl_cents, overview.data.currency)}`}
              >
                {formatCents(overview.data.net.total_cents, overview.data.currency)}
              </Stat>
              <Stat label="Paid orders">{overview.data.paid_orders}</Stat>
              <Stat label="Buyers">{overview.data.buyers}</Stat>
              <Stat label="New customers">{overview.data.new_customers}</Stat>
              <Stat
                label="Open offers"
                hint={`${overview.data.pending_offers.awaiting_admin} need your reply · ${overview.data.pending_offers.awaiting_customer} with the customer · ${overview.data.pending_offers.accepted} accepted`}
              >
                {overview.data.pending_offers.total}
              </Stat>
              <Stat label="Digital files to email">{overview.data.stl_lines_awaiting_delivery}</Stat>
            </dl>
          )}
        </AdminSection>

        <AdminSection title="Revenue">
          <div className="flex flex-wrap items-end gap-4">
            <div className="min-w-[300px]">
              <SelectField label="Group by" value={groupBy} onChange={(e) => setGroupBy(e.target.value as RevenueGroupBy)}>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
              </SelectField>
            </div>
            <Button type="button" variant="secondary" onClick={() => setRevenueTable((v) => !v)}>
              {revenueTable ? "Show as chart" : "Show as table"}
            </Button>
          </div>
          <QueryState query={revenue} />
          {revenue.data && (
            <>
              <dl className="grid grid-cols-2 gap-3 tablet:grid-cols-5">
                <Stat label="Gross">{money(revenue.data.totals.gross.total_cents)}</Stat>
                <Stat label="Refunded">{money(revenue.data.totals.refunded.total_cents)}</Stat>
                <Stat label="Net">{money(revenue.data.totals.net.total_cents)}</Stat>
                <Stat label="Paid orders">{revenue.data.totals.paid_orders}</Stat>
                <Stat label="Paid lines">{revenue.data.totals.paid_lines}</Stat>
              </dl>
              {revenue.data.unattributed_chargeback_excess_cents > 0 && (
                <Alert
                  variant="info"
                  message={`${money(revenue.data.unattributed_chargeback_excess_cents)} of chargebacks went beyond what the lines could absorb and isn't in these figures.`}
                />
              )}
              {revenueTable ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-body-md">
                    <caption className="sr-only">Net revenue by {revenue.data.group_by}</caption>
                    <thead>
                      <tr className="border-b border-outline-variant text-on-surface-variant">
                        <th scope="col" className="py-2 pr-4">Period from</th>
                        <th scope="col" className="py-2 pr-4">Physical</th>
                        <th scope="col" className="py-2 pr-4">Digital files</th>
                        <th scope="col" className="py-2">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {revenue.data.buckets.map((b) => (
                        <tr key={b.start} className="border-b border-outline-variant/30">
                          <td className="py-2 pr-4">{b.start}</td>
                          <td className="py-2 pr-4">{money(b.net.physical_cents)}</td>
                          <td className="py-2 pr-4">{money(b.net.stl_cents)}</td>
                          <td className="py-2">{money(b.net.total_cents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : revenue.data.buckets.length === 0 ? (
                <p className="text-body-md text-on-surface-variant">No revenue in this range.</p>
              ) : (
                <StackedColumnChart
                  title={`Net revenue by ${revenue.data.group_by}`}
                  format={money}
                  columns={revenue.data.buckets.map((b) => ({
                    key: b.start,
                    label: bucketLabel(b.start, revenue.data.group_by),
                    physical: b.net.physical_cents,
                    stl: b.net.stl_cents,
                  }))}
                />
              )}
            </>
          )}
        </AdminSection>

        <AdminSection title="Customers">
          <QueryState query={customers} />
          {customers.data && (
            <dl className="grid grid-cols-2 gap-3 tablet:grid-cols-5">
              <Stat label="Registered">{customers.data.registered_customers}</Stat>
              <Stat label="New">{customers.data.new_customers}</Stat>
              <Stat label="Buyers">{customers.data.buyers}</Stat>
              <Stat label="Repeat buyers">{customers.data.repeat_buyers}</Stat>
              <Stat label="Net per buyer">
                {customers.data.net_per_buyer_cents === null
                  ? "—"
                  : formatCents(customers.data.net_per_buyer_cents, customers.data.currency)}
              </Stat>
            </dl>
          )}
        </AdminSection>

        <div className="grid gap-6 desktop:grid-cols-2">
          <AdminSection title="Best-selling digital files" description="Paid, unrefunded lines in the range, by units.">
            <QueryState query={stl} />
            {stl.data &&
              (stl.data.items.length === 0 ? (
                <p className="text-body-md text-on-surface-variant">No digital file sales in this range.</p>
              ) : (
                <BarList
                  label="Digital file units sold"
                  items={stl.data.items.map((i) => ({
                    key: i.product_id,
                    label: i.name,
                    value: i.units,
                    display: `${i.units} sold · ${formatCents(i.net_cents, stl.data.currency)}${i.awaiting_delivery ? ` · ${i.awaiting_delivery} to email` : ""}`,
                  }))}
                />
              ))}
          </AdminSection>

          <AdminSection
            title="Bring Your Idea funnel"
            description="Requests submitted in the range. A stage counts every request that ever reached it."
          >
            <QueryState query={funnel} />
            {funnel.data && (
              <>
                <BarList
                  label="Requests by stage"
                  items={(
                    [
                      ["Submitted", funnel.data.submitted],
                      ["Contacted", funnel.data.contacted],
                      ["Quoted", funnel.data.quoted],
                      ["Won", funnel.data.won],
                      ["Lost", funnel.data.lost],
                      ["Still open", funnel.data.open],
                    ] as const
                  ).map(([label, value]) => ({ key: label, label, value, display: String(value) }))}
                />
                <p className="text-body-md text-on-surface-variant">
                  Quoted {formatCents(funnel.data.quoted_total_cents, funnel.data.currency)} · won{" "}
                  {formatCents(funnel.data.won_total_cents, funnel.data.currency)}
                </p>
              </>
            )}
          </AdminSection>

          <AdminSection title="Most wishlisted" description="Live wishlists; the list shows products on the storefront.">
            <QueryState query={wishlist} />
            {wishlist.data && (
              <>
                <p className="text-body-md text-on-surface">{plural(wishlist.data.total_active, "active wishlist entry", "active wishlist entries")}</p>
                {wishlist.data.most_wishlisted.length > 0 && (
                  <BarList
                    label="Wishlist count by product"
                    items={wishlist.data.most_wishlisted.map((i) => ({
                      key: i.product_id,
                      label: i.name,
                      value: i.wishlist_count,
                      display: String(i.wishlist_count),
                    }))}
                  />
                )}
              </>
            )}
          </AdminSection>

          <AdminSection title="Top rated products">
            <div className="max-w-[200px]">
              <TextField
                label="Minimum reviews"
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                value={minReviews}
                onChange={(e) => setMinReviews(e.target.value)}
              />
            </div>
            <QueryState query={topRated} />
            {topRated.data &&
              (topRated.data.items.length === 0 ? (
                <p className="text-body-md text-on-surface-variant">No product has that many reviews yet.</p>
              ) : (
                <ol className="flex flex-col gap-2">
                  {topRated.data.items.map((p) => (
                    <li key={p.product_id} className="flex flex-wrap items-center justify-between gap-2 text-body-md">
                      <Link href={`/shop/${p.slug}`} className={ADMIN_LINK_CLASSES}>
                        {p.name}
                      </Link>
                      <span className="flex items-center gap-2 text-on-surface">
                        {p.average_rating} ★ · {plural(p.review_count, "review")}
                        {!p.is_visible && <StatusBadge label="Hidden" tone="neutral" />}
                      </span>
                    </li>
                  ))}
                </ol>
              ))}
          </AdminSection>
        </div>

        <RecentPurchases currency={overview.data?.currency ?? "USD"} />
      </div>
    </>
  );
}

function purchaseColumns(currency: string): readonly AdminTableColumn<RecentPurchaseDTO>[] {
  return [
  {
    header: "Order",
    render: (row) => (
      <Link href={`/admin/orders/${row.order_id}`} className={ADMIN_LINK_CLASSES}>
        {row.order_number}
      </Link>
    ),
  },
  { header: "Paid", render: (row) => formatOrderDateTime(row.paid_at) },
  { header: "Method", render: (row) => (row.payment_method === "cash" ? "Cash" : "Transfer / online") },
  { header: "Lines", render: (row) => row.paid_lines },
  { header: "Gross", render: (row) => formatCents(row.gross.total_cents, currency) },
  { header: "Refunded", render: (row) => formatCents(row.refunded_cents, currency) },
  { header: "Net", render: (row) => formatCents(row.net_cents, currency) },
  ];
}

// The page has no currency of its own: it shares the report currency.
function RecentPurchases({ currency }: { currency: string }) {
  const pagination = useCursorPagination();
  const list = useQuery({
    queryKey: analyticsKeys.recentPurchases(pagination.cursor),
    queryFn: () => analyticsApi.recentPurchases(pagination.cursor),
  });
  return (
    <AdminSection title="Recent purchases" description="Paid orders, newest payment first. Not limited by the date range.">
      {list.isError && <Alert variant="error" message={describeError(list.error)} />}
      <AdminTable
        columns={purchaseColumns(currency)}
        rows={list.data?.items ?? []}
        getRowKey={(row) => row.order_id + row.paid_at}
        isLoading={list.isLoading}
        emptyMessage="No paid orders yet."
        hasPrevious={pagination.hasPrevious}
        hasNext={list.data?.next_cursor != null}
        onPrevious={pagination.goPrevious}
        onNext={() => {
          if (list.data?.next_cursor) pagination.goNext(list.data.next_cursor);
        }}
      />
    </AdminSection>
  );
}
