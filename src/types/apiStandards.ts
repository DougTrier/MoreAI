// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// apiStandards.ts — Codex API Standards: Route-aware model types
// ==============================================================
// Types for the normalized catalog schema (Phase 3 migration 0300).
// These are used by the new ModelSelectorV2 and status badge components.

/** A vendor from the vendors table. */
export interface VendorRecord {
  vendor_id: string;
  vendor_name: string;
  vendor_slug: string;
  homepage_url: string | null;
  docs_url: string | null;
  pricing_url: string | null;
}

/** A provider account (user-configured credential scope). */
export interface ProviderAccount {
  account_id: string;
  vendor_id: string | null;
  marketplace_id: string | null;
  account_label: string;
  account_type: 'direct_vendor' | 'marketplace' | 'local_runtime' | 'remote_runtime' | 'studio_service';
  enabled: boolean;
  route_count?: number;
  offering_count?: number;
}

/** A route (endpoint + transport + credential account). */
export interface RouteRecord {
  route_id: string;
  provider_account_id: string;
  route_kind: 'direct_vendor' | 'marketplace' | 'local_runtime' | 'remote_runtime' | 'studio_service';
  transport_adapter: string;
  base_url: string;
  credential_ref_id: string | null;
  locality: 'local' | 'lan' | 'cloud';
  billing_class: 'free_local' | 'vendor_metered' | 'marketplace_metered' | 'unknown';
  enabled: boolean;
}

/** A model offering (callable route-specific model identity). */
export interface ModelOffering {
  offering_id: string;
  route_id: string;
  upstream_model_id: string;
  canonical_definition_id: string | null;
  display_name: string;
  modality_class: 'text' | 'multimodal' | 'embedding' | 'reranker' | 'image_gen' | 'audio_gen' | 'video_gen' | 'other';
  enabled: boolean;
  availability_status: 'available' | 'deprecated' | 'preview' | 'unavailable' | 'unknown';
  deprecated_at: string | null;
  replacement_offering_id: string | null;
  description: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;

  // Denormalized from route
  route_kind?: string;
  transport_adapter?: string;
  locality?: string;
  billing_class?: string;

  // Probe results
  credential_status?: string;
  catalog_access_status?: string;
  offering_access_status?: string;
  liveness_status?: string;
  selection_status?: 'selectable' | 'hidden' | 'blocked' | 'temporarily_unavailable';

  // Price facts
  input_price_per_mtok?: number;
  output_price_per_mtok?: number;
  cost_tier?: number;

  // Capability facts
  capabilities?: string[];
  max_context_tokens?: number;
  max_output_tokens?: number;
}

/** Status badge props for a single dimension. */
export interface StatusBadge {
  label: string;
  status: 'valid' | 'invalid' | 'missing' | 'healthy' | 'error' | 'timeout' | 'offline' |
          'blocked' | 'rate_limited' | 'payment_required' | 'forbidden' | 'not_found' |
          'unknown' | 'warning' | 'deprecated' | 'preview';
  tooltip?: string;
}

/** Group of offerings under a shared provider account. */
export interface AccountGroup {
  account: ProviderAccount;
  vendor: VendorRecord | null;
  routes: RouteRecord[];
  offerings: ModelOffering[];
}

/** Top-level grouping for the model selector. */
export type SelectorSection = 'direct_apis' | 'openrouter' | 'local_runtimes' | 'studio_media';

export const SECTION_LABELS: Record<SelectorSection, string> = {
  direct_apis: 'Direct APIs',
  openrouter: 'OpenRouter',
  local_runtimes: 'Local Runtimes',
  studio_media: 'Studio / Media Services',
};

/** Derive selector section from route_kind. */
export function sectionForRouteKind(kind: string): SelectorSection {
  switch (kind) {
    case 'direct_vendor': return 'direct_apis';
    case 'marketplace': return 'openrouter';
    case 'local_runtime': return 'local_runtimes';
    case 'remote_runtime': return 'local_runtimes';
    case 'studio_service': return 'studio_media';
    default: return 'direct_apis';
  }
}

/** Group offerings by account and section. */
export function groupOfferings(
  offerings: ModelOffering[],
  accounts: ProviderAccount[],
  routes: RouteRecord[],
  vendors: VendorRecord[],
): { sections: SelectorSection[]; groups: Record<SelectorSection, AccountGroup[]> } {
  const routeMap = new Map(routes.map(r => [r.route_id, r]));
  const accountMap = new Map(accounts.map(a => [a.account_id, a]));
  const vendorMap = new Map(vendors.map(v => [v.vendor_id, v]));

  const groups: Record<string, AccountGroup> = {};

  for (const o of offerings) {
    const route = routeMap.get(o.route_id);
    if (!route) continue;

    const account = accountMap.get(route.provider_account_id);
    if (!account) continue;

    const key = account.account_id;
    if (!groups[key]) {
      groups[key] = {
        account,
        vendor: account.vendor_id ? vendorMap.get(account.vendor_id) ?? null : null,
        routes: [],
        offerings: [],
      };
    }

    if (!groups[key].routes.find(r => r.route_id === route.route_id)) {
      groups[key].routes.push(route);
    }
    groups[key].offerings.push(o);
  }

  const result: Record<SelectorSection, AccountGroup[]> = {
    direct_apis: [],
    openrouter: [],
    local_runtimes: [],
    studio_media: [],
  };

  for (const group of Object.values(groups)) {
    const section = sectionForRouteKind(group.account.account_type);
    result[section].push(group);
  }

  return {
    sections: Object.keys(result) as SelectorSection[],
    groups: result,
  };
}