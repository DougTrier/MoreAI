// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * EasySwarmIcon.tsx — Easy Button Local Swarm Icon
 * =================================================
 * 24×24 SVG React component. Visual: stylized bee sitting on a
 * house roofline, inside a red circle border.
 *
 * - House: roof triangle + rectangular body, stroke-only, no fill
 * - Bee: oval body + 2 wing shapes, amber fill (#f59e0b), black stripes
 * - Circle border: #CC0000, 2px stroke
 *
 * Designed to remain legible at both 36px (toolbar) and 16px (menu).
 */

import React from 'react';

interface EasySwarmIconProps {
  size?: number;
  className?: string;
}

const EasySwarmIcon: React.FC<EasySwarmIconProps> = ({
  size = 24,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={className}
  >
    {/* ── Red circle border ──────────────────────────────────────────── */}
    <circle cx="12" cy="12" r="11" stroke="#CC0000" strokeWidth="2" />

    {/* ── House: roof triangle ────────────────────────────────────────── */}
    <polyline
      points="5,13 12,7 19,13"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />

    {/* ── House: body ─────────────────────────────────────────────────── */}
    <rect
      x="7.5"
      y="13"
      width="9"
      height="6"
      rx="0.5"
      stroke="currentColor"
      strokeWidth="1.4"
    />

    {/* ── Bee: left wing (translucent amber) ──────────────────────────── */}
    <ellipse
      cx="10.2"
      cy="10.2"
      rx="2.2"
      ry="1.0"
      transform="rotate(-35 10.2 10.2)"
      fill="#f59e0b"
      fillOpacity="0.6"
    />

    {/* ── Bee: right wing ─────────────────────────────────────────────── */}
    <ellipse
      cx="13.8"
      cy="10.2"
      rx="2.2"
      ry="1.0"
      transform="rotate(35 13.8 10.2)"
      fill="#f59e0b"
      fillOpacity="0.6"
    />

    {/* ── Bee: body ────────────────────────────────────────────────────── */}
    <ellipse
      cx="12"
      cy="11.5"
      rx="1.7"
      ry="2.3"
      fill="#f59e0b"
    />

    {/* ── Bee: black stripes ───────────────────────────────────────────── */}
    <line
      x1="10.35"
      y1="11.0"
      x2="13.65"
      y2="11.0"
      stroke="#1a1a1a"
      strokeWidth="0.8"
    />
    <line
      x1="10.5"
      y1="12.2"
      x2="13.5"
      y2="12.2"
      stroke="#1a1a1a"
      strokeWidth="0.8"
    />

    {/* ── Bee: head ────────────────────────────────────────────────────── */}
    <circle cx="12" cy="9.4" r="1.1" fill="#1a1a1a" />
  </svg>
);

export default EasySwarmIcon;
