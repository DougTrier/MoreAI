// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * FullSwarmIcon.tsx — Full Swarm (Local + Online) Icon
 * =====================================================
 * 24×24 SVG React component. Visual: stylized bee sitting on top of
 * a globe, inside a shield boundary.
 *
 * - Globe: circle + 2 latitude arcs + 1 longitude arc, stroke-only
 * - Bee: same amber body + wings as EasySwarmIcon
 * - Shield outline: accent blue (#5b6ef5)
 *
 * Designed to remain legible at both 36px (toolbar) and 16px (menu).
 */

import React from 'react';

interface FullSwarmIconProps {
  size?: number;
  className?: string;
}

const FullSwarmIcon: React.FC<FullSwarmIconProps> = ({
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
    {/* ── Shield outline (accent blue) ─────────────────────────────────── */}
    <path
      d="M12 2 L21 5.5 V13 C21 17.5 16.5 21 12 22 C7.5 21 3 17.5 3 13 V5.5 Z"
      stroke="#5b6ef5"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />

    {/* ── Globe: main circle ───────────────────────────────────────────── */}
    <circle
      cx="12"
      cy="16"
      r="4.5"
      stroke="currentColor"
      strokeWidth="1.2"
    />

    {/* ── Globe: longitude arc (vertical center) ──────────────────────── */}
    <path
      d="M12 11.5 Q13.8 16 12 20.5 Q10.2 16 12 11.5"
      stroke="currentColor"
      strokeWidth="1.0"
    />

    {/* ── Globe: upper latitude arc ───────────────────────────────────── */}
    <path
      d="M7.8 14.5 Q12 13.5 16.2 14.5"
      stroke="currentColor"
      strokeWidth="1.0"
    />

    {/* ── Globe: lower latitude arc ───────────────────────────────────── */}
    <path
      d="M7.8 17.5 Q12 18.5 16.2 17.5"
      stroke="currentColor"
      strokeWidth="1.0"
    />

    {/* ── Bee: left wing ───────────────────────────────────────────────── */}
    <ellipse
      cx="10.2"
      cy="9.5"
      rx="2.0"
      ry="0.9"
      transform="rotate(-35 10.2 9.5)"
      fill="#f59e0b"
      fillOpacity="0.6"
    />

    {/* ── Bee: right wing ──────────────────────────────────────────────── */}
    <ellipse
      cx="13.8"
      cy="9.5"
      rx="2.0"
      ry="0.9"
      transform="rotate(35 13.8 9.5)"
      fill="#f59e0b"
      fillOpacity="0.6"
    />

    {/* ── Bee: body ────────────────────────────────────────────────────── */}
    <ellipse
      cx="12"
      cy="10.8"
      rx="1.6"
      ry="2.1"
      fill="#f59e0b"
    />

    {/* ── Bee: black stripes ───────────────────────────────────────────── */}
    <line
      x1="10.45"
      y1="10.3"
      x2="13.55"
      y2="10.3"
      stroke="#1a1a1a"
      strokeWidth="0.75"
    />
    <line
      x1="10.6"
      y1="11.4"
      x2="13.4"
      y2="11.4"
      stroke="#1a1a1a"
      strokeWidth="0.75"
    />

    {/* ── Bee: head ────────────────────────────────────────────────────── */}
    <circle cx="12" cy="8.8" r="1.0" fill="#1a1a1a" />
  </svg>
);

export default FullSwarmIcon;
