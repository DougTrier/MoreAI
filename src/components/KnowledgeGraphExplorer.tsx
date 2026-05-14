// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * KnowledgeGraphExplorer.tsx — Knowledge Graph Node & Edge Browser
 * ================================================================
 * Browses kg_nodes and kg_edges from the local knowledge graph.
 * Supports filtering by node type, viewing neighbors, and inspecting
 * node properties. Read-only view — nodes are populated by agents.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   list_kg_nodes          — browse all nodes
 *   query_kg_by_type       — filter by node type
 *   get_related_kg_nodes   — expand neighbors of a selected node
 *   get_kg_stats           — summary counts
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './KnowledgeGraphExplorer.css';

interface KgNode {
  id: string;
  node_type: string;
  label: string;
  properties: string;
  source_session_id?: string;
  confidence: number;
  created_at: string;
  updated_at: string;
}

interface KgEdge {
  id: string;
  from_node_id: string;
  to_node_id: string;
  relation_type: string;
  weight: number;
  properties: string;
  source_session_id?: string;
  created_at: string;
}

interface KgNeighborhood {
  origin_id: string;
  nodes: KgNode[];
  edges: KgEdge[];
}

interface KgStats {
  node_count: number;
  edge_count: number;
}

const TYPE_COLORS: Record<string, string> = {
  concept: 'var(--color-accent)',
  entity: 'var(--color-success)',
  skill: 'var(--color-streaming)',
  model: 'var(--color-warning)',
  workflow: '#a78bfa',
  task: '#fb923c',
};

function typeColor(nodeType: string): string {
  return TYPE_COLORS[nodeType] ?? 'var(--color-text-secondary)';
}

function confidenceColor(c: number): string {
  if (c >= 0.8) return 'var(--color-success)';
  if (c >= 0.5) return 'var(--color-warning)';
  return 'var(--color-error)';
}

export default function KnowledgeGraphExplorer() {
  const { t } = useTranslation();
  const [nodes, setNodes] = useState<KgNode[]>([]);
  const [stats, setStats] = useState<KgStats | null>(null);
  const [selected, setSelected] = useState<KgNode | null>(null);
  const [neighborhood, setNeighborhood] = useState<KgNeighborhood | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState('');

  const loadStats = useCallback(async () => {
    try {
      const s = await invoke<KgStats>('get_kg_stats');
      setStats(s);
    } catch {}
  }, []);

  const loadNodes = useCallback(async (type?: string) => {
    setLoading(true);
    try {
      let result: KgNode[];
      if (type) {
        result = await invoke<KgNode[]>('query_kg_by_type', { nodeType: type, limit: 100 });
      } else {
        result = await invoke<KgNode[]>('list_kg_nodes', { limit: 100 });
      }
      setNodes(result);
    } catch {}
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    loadStats();
    loadNodes();
  }, [loadNodes, loadStats]);

  const selectNode = useCallback(async (node: KgNode) => {
    setSelected(node);
    try {
      const nb = await invoke<KgNeighborhood>('get_related_kg_nodes', { nodeId: node.id });
      setNeighborhood(nb);
    } catch {
      setNeighborhood(null);
    }
  }, []);

  const applyTypeFilter = useCallback((type: string) => {
    setTypeFilter(type);
    setSelected(null);
    setNeighborhood(null);
    loadNodes(type || undefined);
  }, [loadNodes]);

  const filtered = searchText
    ? nodes.filter(n => n.label.toLowerCase().includes(searchText.toLowerCase()) || n.node_type.includes(searchText))
    : nodes;

  const uniqueTypes = Array.from(new Set(nodes.map(n => n.node_type)));

  return (
    <div className="kge-root">
      <div className="kge-header">
        <span className="kge-title">{t('kgraph.title', 'Knowledge Graph')}</span>
        {stats && (
          <div className="kge-stats">
            <span>{stats.node_count} {t('kgraph.nodes', 'nodes')}</span>
            <span>{stats.edge_count} {t('kgraph.edges', 'edges')}</span>
          </div>
        )}
        <button className="kge-btn" onClick={() => { loadStats(); loadNodes(typeFilter || undefined); }} disabled={loading}>
          {loading ? '…' : t('kgraph.refresh', 'Refresh')}
        </button>
      </div>

      <div className="kge-toolbar">
        <input
          className="kge-search"
          placeholder={t('kgraph.searchPlaceholder', 'Search labels…')}
          value={searchText}
          onChange={e => setSearchText(e.target.value)}
        />
        <div className="kge-type-pills">
          <button className={`kge-pill ${typeFilter === '' ? 'kge-pill-active' : ''}`} onClick={() => applyTypeFilter('')}>{t('kgraph.all', 'All')}</button>
          {uniqueTypes.map(nodeType => (
            <button
              key={nodeType}
              className={`kge-pill ${typeFilter === nodeType ? 'kge-pill-active' : ''}`}
              style={typeFilter === nodeType ? { borderColor: typeColor(nodeType), color: typeColor(nodeType) } : {}}
              onClick={() => applyTypeFilter(nodeType)}
            >
              {nodeType}
            </button>
          ))}
        </div>
      </div>

      <div className="kge-body">
        <div className="kge-node-list">
          {filtered.length === 0 && !loading && (
            <div className="kge-empty">{t('kgraph.empty', 'No nodes found. Add documents to the knowledge base to populate the graph.')}</div>
          )}
          {filtered.map(node => (
            <div
              key={node.id}
              className={`kge-node-row ${selected?.id === node.id ? 'kge-node-selected' : ''}`}
              onClick={() => selectNode(node)}
            >
              <span className="kge-node-type-badge" style={{ color: typeColor(node.node_type), borderColor: typeColor(node.node_type) }}>
                {node.node_type}
              </span>
              <span className="kge-node-label">{node.label}</span>
              <span className="kge-node-conf" style={{ color: confidenceColor(node.confidence) }}>
                {(node.confidence * 100).toFixed(0)}%
              </span>
            </div>
          ))}
        </div>

        {selected && (
          <div className="kge-detail">
            <div className="kge-detail-header">
              <span className="kge-detail-label">{selected.label}</span>
              <span className="kge-node-type-badge" style={{ color: typeColor(selected.node_type), borderColor: typeColor(selected.node_type) }}>
                {selected.node_type}
              </span>
            </div>

            {selected.source_session_id && (
              <div className="kge-detail-meta">{t('kgraph.sourceSession', 'Source session:')} {selected.source_session_id.slice(0, 12)}…</div>
            )}
            <div className="kge-detail-meta">{t('kgraph.added', 'Added:')} {selected.created_at.slice(0, 10)}</div>

            {neighborhood && neighborhood.edges.length > 0 && (
              <div className="kge-relations">
                <div className="kge-relations-title">{t('kgraph.relations', 'Relations')} ({neighborhood.edges.length})</div>
                {neighborhood.edges.map(edge => {
                  const targetNode = neighborhood.nodes.find(n => n.id === edge.to_node_id);
                  return (
                    <div key={edge.id} className="kge-edge-row">
                      <span className="kge-edge-rel">{edge.relation_type}</span>
                      <span className="kge-edge-arrow">→</span>
                      <span className="kge-edge-target" onClick={() => targetNode && selectNode(targetNode)}>
                        {targetNode?.label ?? edge.to_node_id.slice(0, 12)}
                      </span>
                      <span className="kge-edge-weight">{edge.weight.toFixed(1)}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {neighborhood && neighborhood.edges.length === 0 && (
              <div className="kge-no-relations">{t('kgraph.noRelations', 'No outgoing relations from this node.')}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
