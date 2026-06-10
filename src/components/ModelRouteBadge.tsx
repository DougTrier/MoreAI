// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ModelRouteBadge.tsx — Token routing source badge
 * =================================================
 * Shows where a model's tokens are routed: Direct | OpenRouter | Local | Peer
 * Used in every model list across the app so the user always knows which
 * provider their tokens bill to.
 */

import type { ModelRecord } from '../types/models';
import { getModelRouteInfo } from '../lib/modelUtils';

interface Props {
  model: ModelRecord;
  /** Show as a compact chip (default) or a wider pill with more text */
  size?: 'compact' | 'pill';
}

export default function ModelRouteBadge({ model, size = 'compact' }: Props) {
  const info = getModelRouteInfo(model);
  return (
    <span
      className={`route-badge ${info.cssClass}${size === 'pill' ? ' route-badge--pill' : ''}`}
      title={info.title}
    >
      {info.label}
    </span>
  );
}
