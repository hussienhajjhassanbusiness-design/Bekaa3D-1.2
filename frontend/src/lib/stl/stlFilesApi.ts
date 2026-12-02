import { apiClient } from "@/lib/api/apiClient";
import { authenticatedRequest } from "@/lib/auth/authenticatedRequest";
import { ordersApi } from "@/lib/orders/ordersApi";
import type { OrderDetailReadDTO, OrderStatus, OrderSummaryReadDTO } from "@/lib/orders/orderTypes";

// #ARCHITECTURE-STL-FILES (FE-07) — "My STL files". The backend has no list
// route: GET /api/v1/me/stl-ownership?product_id= answers one product
// (`owned`: a listed STL, paid and not refunded). So the candidates come
// from the caller's own orders (STL lines that were paid), and each distinct
// product is then confirmed by that ownership route, the one authority.
// There are no downloads: the team emails every file (ADR-019). Accepted
// limit: the route says `owned: false` once a product is hidden, so such a
// paid file drops off this list (its order page still shows the line).

export interface StlOwnershipDTO {
  product_id: string;
  owned: boolean;
}

export interface OwnedStlFile {
  productId: string;
  name: string;
  imageUrl: string | null;
  // The newest paid line for this product: awaiting_delivery or delivered.
  status: "awaiting_delivery" | "delivered";
  deliveredAt: string | null;
  orderId: string;
  orderNumber: string;
  placedAt: string;
}

export const STL_ORDER_PAGE_SIZE = 100;
// Hard stops, so an account with a very long history never loops forever.
export const STL_MAX_ORDER_PAGES = 10;
const DETAIL_CONCURRENCY = 4;
// Orders that can hold a paid, unrefunded STL line.
const CANDIDATE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set(["in_progress", "completed", "partially_refunded"]);
const PAID_STL_STATUSES: ReadonlySet<string> = new Set(["awaiting_delivery", "delivered"]);

function ownership(productId: string): Promise<StlOwnershipDTO> {
  const search = new URLSearchParams({ product_id: productId });
  return authenticatedRequest(() => apiClient.get<StlOwnershipDTO>(`/api/v1/me/stl-ownership?${search.toString()}`));
}

async function allOrders(): Promise<OrderSummaryReadDTO[]> {
  const orders: OrderSummaryReadDTO[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < STL_MAX_ORDER_PAGES; page++) {
    const result = await ordersApi.listMyOrders({ cursor, limit: STL_ORDER_PAGE_SIZE });
    orders.push(...result.items);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return orders;
}

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += DETAIL_CONCURRENCY) {
    results.push(...(await Promise.all(items.slice(start, start + DETAIL_CONCURRENCY).map(run))));
  }
  return results;
}

// Orders arrive newest first, so the first paid line seen per product wins.
export function paidStlCandidates(details: readonly OrderDetailReadDTO[]): OwnedStlFile[] {
  const byProduct = new Map<string, OwnedStlFile>();
  for (const order of details) {
    for (const line of order.lines) {
      if (line.product_type !== "stl" || !PAID_STL_STATUSES.has(line.fulfillment_status)) continue;
      if (byProduct.has(line.product_id)) continue;
      byProduct.set(line.product_id, {
        productId: line.product_id,
        name: line.name,
        imageUrl: line.image_url,
        status: line.fulfillment_status as OwnedStlFile["status"],
        deliveredAt: line.fulfilled_at,
        orderId: order.id,
        orderNumber: order.order_number,
        placedAt: order.placed_at,
      });
    }
  }
  return [...byProduct.values()];
}

async function listOwned(): Promise<OwnedStlFile[]> {
  const orders = (await allOrders()).filter((order) => CANDIDATE_ORDER_STATUSES.has(order.status));
  const details = await inBatches(orders, (order) => ordersApi.getMyOrder(order.id));
  const candidates = paidStlCandidates(details);
  const answers = await inBatches(candidates, (file) => ownership(file.productId));
  const owned = new Set(answers.filter((answer) => answer.owned).map((answer) => answer.product_id));
  return candidates.filter((file) => owned.has(file.productId));
}

export const stlFilesApi = { ownership, listOwned };

// Under the user-scoped ["orders"] root (userScopedQueries.ts), so it is
// dropped on logout and refreshed whenever the order caches are invalidated.
export const stlFilesKeys = {
  owned: () => ["orders", "stl-files"] as const,
};
