// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export type RiskLevel = 'low' | 'medium' | 'high' | 'test';

export type AllowedAction = 
  | 'suggest'
  | 'draft'
  | 'summarize'
  | 'review'
  | 'verify'
  | 'mark_complete'
  | 'modify_files'
  | 'participate_in_chain';

export interface TrustPolicy {
  risk_level: RiskLevel;
  allowed_actions: AllowedAction[];
  can_mark_tasks_complete: boolean;
  requires_verifier: boolean;
}

export interface ModelTrustConfig {
  version: number;
  default_policy: TrustPolicy;
  source_class_policies: Record<string, TrustPolicy>;
  model_overrides: Record<string, TrustPolicy>;
}

export function evaluateTrustPolicy(modelId: string, sourceClass: string, config: ModelTrustConfig): TrustPolicy {
  if (config.model_overrides[modelId]) {
    return config.model_overrides[modelId];
  }
  if (config.source_class_policies[sourceClass]) {
    return config.source_class_policies[sourceClass];
  }
  return config.default_policy;
}
