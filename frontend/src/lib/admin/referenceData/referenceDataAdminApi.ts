import { apiClient } from "@/lib/api/apiClient";
import { adminRequest } from "@/lib/admin/adminRequest";
import type {
  ReferenceDataCreateInput,
  ReferenceDataResource,
  ReferenceDataUpdateInput,
  RawReferenceDetail,
  RawReferencePage,
} from "./referenceDataAdminTypes";

// P1-5 — one generic client parameterized by resource, since the three
// endpoint families are byte-for-byte identical apart from the path
// segment and whether `slug` is a valid field (categories only).
function basePath(resource: ReferenceDataResource): string {
  return `/api/v1/admin/${resource}`;
}

async function list(resource: ReferenceDataResource, includeDeleted = false, cursor?: string): Promise<RawReferencePage> {
  const search = new URLSearchParams();
  search.set("limit", "100");
  if (includeDeleted) search.set("include_deleted", "true");
  if (cursor) search.set("cursor", cursor);
  return adminRequest(() => apiClient.get<RawReferencePage>(`${basePath(resource)}?${search.toString()}`));
}

function buildWriteBody(resource: ReferenceDataResource, input: ReferenceDataCreateInput | ReferenceDataUpdateInput) {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  if (resource === "categories" && input.slug !== undefined) body.slug = input.slug;
  if (input.isActive !== undefined) body.is_active = input.isActive;
  return body;
}

async function create(resource: ReferenceDataResource, input: ReferenceDataCreateInput): Promise<RawReferenceDetail> {
  return adminRequest(() =>
    apiClient.post<RawReferenceDetail>(basePath(resource), buildWriteBody(resource, input), { csrf: true })
  );
}

async function update(
  resource: ReferenceDataResource,
  id: string,
  input: ReferenceDataUpdateInput
): Promise<RawReferenceDetail> {
  return adminRequest(() =>
    apiClient.patch<RawReferenceDetail>(
      `${basePath(resource)}/${encodeURIComponent(id)}`,
      buildWriteBody(resource, input),
      { csrf: true }
    )
  );
}

// Archive (DELETE, 204, no body); `restore` is its only way back.
async function archive(resource: ReferenceDataResource, id: string): Promise<void> {
  await adminRequest(() => apiClient.del(`${basePath(resource)}/${encodeURIComponent(id)}`, { csrf: true }));
}

// NEW-01 (backend ADR-054): POST .../{id}/restore brings an archived row back
// disabled. `rename` is the new slug (categories) or name (materials,
// colours), sent only when the old one was taken (409 SLUG_CONFLICT).
async function restore(resource: ReferenceDataResource, id: string, rename?: string): Promise<RawReferenceDetail> {
  const body: Record<string, string> = {};
  if (rename) body[resource === "categories" ? "slug" : "name"] = rename;
  return adminRequest(() =>
    apiClient.post<RawReferenceDetail>(`${basePath(resource)}/${encodeURIComponent(id)}/restore`, body, { csrf: true })
  );
}

export const referenceDataAdminApi = { list, create, update, archive, restore };

export const referenceDataAdminKeys = {
  root: (resource: ReferenceDataResource) => ["admin", resource] as const,
  list: (resource: ReferenceDataResource) => ["admin", resource, "list"] as const,
};
