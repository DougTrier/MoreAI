// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I3 — Execution Topology Map Panel

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface TopologyNode {
  id: string;
  node_type: string;
  label: string;
  state: string;    // active|waiting|blocked|idle
  trust_domain: string;
  metadata_json: string;
  updated_at: string;
}

interface TopologyEdge {
  id: string;
  source_node_id: string;
  target_node_id: string;
  edge_type: string;
  state: string;    // active|idle|blocked
  payload_preview: string | null;
  updated_at: string;
}

interface Topology {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  snapshot_at: string;
}

const STATE_COLORS: Record<string, string> = {
  active: '#4ade80',
  waiting: '#fbbf24',
  blocked: '#f87171',
  idle: '#475569',
};

export default function TopologyMapPanel() {
  const [topology, setTopology] = useState<Topology | null>(null);
  const [selected, setSelected] = useState<TopologyNode | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const t = await invoke<Topology>('get_current_topology');
      setTopology(t);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [autoRefresh, load]);

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }

  const nodes = topology?.nodes ?? [];
  const edges = topology?.edges ?? [];

  // Compute simple adjacency for display
  const edgesBySource: Record<string, TopologyEdge[]> = {};
  edges.forEach(e => {
    if (!edgesBySource[e.source_node_id]) edgesBySource[e.source_node_id] = [];
    edgesBySource[e.source_node_id].push(e);
  });

  const nodeMap: Record<string, TopologyNode> = {};
  nodes.forEach(n => { nodeMap[n.id] = n; });

  return (
    <div>
      <div className="exec-panel">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>🗺 Execution Topology Map</h3>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={load} disabled={loading}>
            {loading ? '…' : '↺ Refresh'}
          </button>
          <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)} />
            Auto (3s)
          </label>
          <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: '#475569' }}>
            {nodes.length} nodes · {edges.length} edges
          </span>
        </div>

        {/* Legend */}
        <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
          {Object.entries(STATE_COLORS).map(([state, color]) => (
            <span key={state} style={{ fontSize: '0.72rem', color, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block' }} />
              {state}
            </span>
          ))}
        </div>

        {err && <p style={{ color: '#f87171', fontSize: '0.8rem' }}>{err}</p>}

        {nodes.length === 0 && !loading && (
          <p style={{ color: '#64748b', fontSize: '0.8rem' }}>
            No topology data yet. Nodes appear as CLI commands, agents, and models execute.
          </p>
        )}

        {/* Node list */}
        {nodes.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8 }}>
            {nodes.map(n => (
              <div
                key={n.id}
                onClick={() => setSelected(selected?.id === n.id ? null : n)}
                style={{
                  padding: '8px 12px',
                  background: selected?.id === n.id ? '#1e3a5f' : '#1e293b',
                  border: `1px solid ${STATE_COLORS[n.state] || '#334155'}`,
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: STATE_COLORS[n.state] || '#475569', flexShrink: 0 }} />
                  <span style={{ fontSize: '0.78rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.label}</span>
                </div>
                <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: 2 }}>{n.node_type} · {n.trust_domain}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Selected node detail */}
      {selected && (
        <div className="exec-panel">
          <h3>Node: {selected.label}</h3>
          <table className="exec-table">
            <tbody>
              <tr><td>ID</td><td style={{ fontFamily: 'monospace', fontSize: '0.72rem' }}>{selected.id}</td></tr>
              <tr><td>Type</td><td>{selected.node_type}</td></tr>
              <tr><td>State</td><td><span style={{ color: STATE_COLORS[selected.state] }}>{selected.state}</span></td></tr>
              <tr><td>Trust Domain</td><td>{selected.trust_domain}</td></tr>
              <tr><td>Updated</td><td style={{ fontSize: '0.72rem' }}>{fmtDate(selected.updated_at)}</td></tr>
            </tbody>
          </table>

          {edgesBySource[selected.id]?.length > 0 && (
            <>
              <h3 style={{ marginTop: 12, fontSize: '0.8rem' }}>Outbound Edges</h3>
              <table className="exec-table">
                <thead><tr><th>To</th><th>Type</th><th>State</th><th>Preview</th></tr></thead>
                <tbody>
                  {edgesBySource[selected.id].map(e => (
                    <tr key={e.id}>
                      <td>{nodeMap[e.target_node_id]?.label ?? e.target_node_id.slice(0, 8)}</td>
                      <td>{e.edge_type}</td>
                      <td><span style={{ color: STATE_COLORS[e.state] }}>{e.state}</span></td>
                      <td style={{ fontSize: '0.7rem', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {e.payload_preview ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
