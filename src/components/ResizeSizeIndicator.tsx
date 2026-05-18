// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useRef } from 'react';

export default function ResizeSizeIndicator() {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => {
      setSize({ w: window.innerWidth, h: window.innerHeight });
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setSize(null), 900);
    };

    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  if (!size) return null;

  return (
    <div style={{
      position: 'fixed',
      bottom: 60,
      left: '50%',
      transform: 'translateX(-50%)',
      background: 'rgba(0, 0, 0, 0.78)',
      color: '#e2e8f0',
      fontFamily: 'monospace',
      fontSize: 13,
      fontWeight: 600,
      padding: '5px 12px',
      borderRadius: 6,
      border: '1px solid rgba(255,255,255,0.15)',
      pointerEvents: 'none',
      zIndex: 99999,
      letterSpacing: '0.05em',
      whiteSpace: 'nowrap',
      boxShadow: '0 2px 10px rgba(0,0,0,0.6)',
    }}>
      {size.w} × {size.h}
    </div>
  );
}
