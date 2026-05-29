// COE-3-1: AI Cursor — transparent full-screen overlay
// Renders a single animated bee cursor that points the user to UI elements.
// pointer-events: none so it never intercepts clicks.

import { useState, useEffect, useRef } from 'react';

interface Props {
  pos: { x: number; y: number } | null;
  target: string | null;
}

export default function AiCursor({ pos, target }: Props) {
  const [visible, setVisible]       = useState(false);
  const [displayPos, setDisplayPos] = useState({ x: 0, y: 0 });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!pos) {
      setVisible(false);
      return;
    }
    setDisplayPos(pos);
    setVisible(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setVisible(false), 3000);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [pos]);

  if (!visible && !pos) return null;

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 99999,
        overflow: 'hidden',
      }}
    >
      {/* Ripple ring */}
      {visible && (
        <div
          style={{
            position: 'absolute',
            left: displayPos.x,
            top: displayPos.y,
            transform: 'translate(-50%, -50%)',
            width: 48,
            height: 48,
            borderRadius: '50%',
            border: '2px solid rgba(251,191,36,0.6)',
            animation: 'coe-cursor-ripple 1.2s ease-out infinite',
            pointerEvents: 'none',
          }}
        />
      )}
      {/* Bee glow cursor */}
      <div
        title={target ?? undefined}
        style={{
          position: 'absolute',
          left: displayPos.x,
          top: displayPos.y,
          transform: 'translate(-50%, -50%)',
          transition: 'left 0.3s ease, top 0.3s ease, opacity 0.4s ease',
          opacity: visible ? 1 : 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 36,
          height: 36,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(251,191,36,0.4) 0%, rgba(251,191,36,0) 70%)',
          boxShadow: '0 0 18px 8px rgba(251,191,36,0.35)',
          pointerEvents: 'none',
        }}
      >
        <span style={{ fontSize: 18, lineHeight: 1, userSelect: 'none' }}>🐝</span>
      </div>
    </div>
  );
}
