import { useCallback, useMemo } from 'react';
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  addEdge,
  Connection,
  Edge,
  Node,
  MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useTranslation } from '../i18n';

interface Claim {
  claim: string;
  basis: string;
  confidence: number;
  source_models: string[];
}

interface Snippet {
  model_id: string;
  text: string;
}

interface Divergence {
  topic: string;
  snippets: Snippet[];
  resolution: string;
  overriding_model: string;
}

interface ConsensusResult {
  consensus_score: number;
  verdict: string;
  consensus_claims?: Claim[];
  divergences?: Divergence[];
}

export interface ReasoningGraphUIProps {
  result: ConsensusResult;
  onUpdateResult?: (newResult: ConsensusResult) => void;
}

export default function ReasoningGraphUI({ result }: ReasoningGraphUIProps) {
  const { t } = useTranslation();
  const initialNodes: Node[] = useMemo(() => {
    const nodes: Node[] = [];
    let yOffset = 50;

    // Source Models (Top Level)
    const allSources = new Set<string>();
    result.consensus_claims?.forEach(c => c.source_models?.forEach(s => allSources.add(s)));
    result.divergences?.forEach(d => d.snippets?.forEach(s => allSources.add(s.model_id)));

    let xOffset = 50;
    Array.from(allSources).forEach(source => {
      nodes.push({
        id: `source-${source}`,
        position: { x: xOffset, y: yOffset },
        data: { label: `🤖 ${source}` },
        style: { background: '#1e293b', color: '#38bdf8', border: '1px solid #3b82f6', borderRadius: '8px', padding: '10px', fontSize: '12px' }
      });
      xOffset += 200;
    });

    yOffset += 150;

    // Claims (Mid Level)
    xOffset = 50;
    result.consensus_claims?.forEach((claim, idx) => {
      nodes.push({
        id: `claim-${idx}`,
        position: { x: xOffset, y: yOffset },
        data: { label: `${t('rgui.claim', 'Claim')}: ${claim.claim}\n\n${t('rgui.conf', 'Conf')}: ${Math.round(claim.confidence * 100)}%` },
        style: { background: '#0f172a', color: '#e2e8f0', border: '1px solid #4ade80', borderRadius: '8px', padding: '10px', fontSize: '11px', width: 180 }
      });
      xOffset += 220;
    });

    // Divergences (Bottom Level)
    if (result.divergences && result.divergences.length > 0) {
      yOffset += 200;
      xOffset = 50;
      result.divergences.forEach((div, idx) => {
        nodes.push({
          id: `div-${idx}`,
          position: { x: xOffset, y: yOffset },
          data: { label: `${t('rgui.conflict', 'Conflict')}: ${div.topic}\n${t('rgui.res', 'Res')}: ${div.resolution}` },
          style: { background: '#450a0a', color: '#fca5a5', border: '1px solid #f87171', borderRadius: '8px', padding: '10px', fontSize: '11px', width: 220 }
        });
        xOffset += 260;
      });
    }

    return nodes;
  }, [result, t]);

  const initialEdges: Edge[] = useMemo(() => {
    const edges: Edge[] = [];

    // Edges from Source Models to Claims (Supports)
    result.consensus_claims?.forEach((claim, idx) => {
      claim.source_models?.forEach(source => {
        edges.push({
          id: `edge-supp-${source}-${idx}`,
          source: `source-${source}`,
          target: `claim-${idx}`,
          label: t('rgui.supports', 'Supports'),
          animated: true,
          style: { stroke: '#4ade80' },
          labelStyle: { fill: '#4ade80', fontSize: 10 },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#4ade80' },
        });
      });
    });

    // Edges from Source Models to Divergences (Contradicts)
    result.divergences?.forEach((div, idx) => {
      div.snippets?.forEach(snip => {
        const isWinner = snip.model_id === div.overriding_model;
        edges.push({
          id: `edge-cont-${snip.model_id}-${idx}`,
          source: `source-${snip.model_id}`,
          target: `div-${idx}`,
          label: isWinner ? t('rgui.refinesWinner', 'Refines (Winner)') : t('rgui.contradicts', 'Contradicts'),
          animated: !isWinner,
          style: { stroke: isWinner ? '#38bdf8' : '#f87171' },
          labelStyle: { fill: isWinner ? '#38bdf8' : '#f87171', fontSize: 10 },
          markerEnd: { type: MarkerType.ArrowClosed, color: isWinner ? '#38bdf8' : '#f87171' },
        });
      });
    });

    return edges;
  }, [result, t]);

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  const onConnect = useCallback((params: Connection) => setEdges((eds) => addEdge(params, eds)), [setEdges]);

  // "Prune branches" or "Force-merge" logic
  const handleEdgeClick = (_event: React.MouseEvent, edge: Edge) => {
    if (edge.label === t('rgui.contradicts', 'Contradicts')) {
      const confirmed = window.confirm(`${t('rgui.pruneConfirm', 'Prune branch / contradiction from')} ${edge.source} to ${edge.target}?`);
      if (confirmed) {
        setEdges(eds => eds.filter(e => e.id !== edge.id));
        // In a real app we'd update the `result` state to remove the contradicted branch
      }
    }
  };

  const handleNodeDoubleClick = (_event: React.MouseEvent, node: Node) => {
    if (node.id.startsWith('claim-') || node.id.startsWith('div-')) {
      const newLabel = window.prompt(t('rgui.editPrompt', 'Force-merge / edit this node text:'), node.data.label as string);
      if (newLabel) {
        setNodes(nds => nds.map(n => n.id === node.id ? { ...n, data: { ...n.data, label: newLabel } } : n));
      }
    }
  };

  return (
    <div style={{ width: '100%', height: 400, background: '#020617', border: '1px solid #1e293b', borderRadius: '8px' }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onEdgeClick={handleEdgeClick}
        onNodeDoubleClick={handleNodeDoubleClick}
        fitView
      >
        <Controls style={{ display: 'flex', flexDirection: 'column' }} />
        <MiniMap nodeStrokeColor="#475569" nodeColor="#1e293b" maskColor="rgba(0,0,0,0.5)" style={{ background: '#0f172a' }} />
        <Background gap={16} size={1} color="#334155" />
      </ReactFlow>
    </div>
  );
}
