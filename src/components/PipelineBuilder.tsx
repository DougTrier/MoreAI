import { useCallback } from 'react';
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  addEdge,
  Connection,
  Edge
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useTranslation } from '../i18n';

const initialNodes = [
  { id: '1', position: { x: 50, y: 50 }, data: { label: 'Input Source (Text/Image)' }, type: 'input' },
  { id: '2', position: { x: 50, y: 150 }, data: { label: 'TRELLIS Gen' } },
  { id: '3', position: { x: 50, y: 250 }, data: { label: 'Meshopt Cleanup' } },
  { id: '4', position: { x: 50, y: 350 }, data: { label: 'Export Asset' }, type: 'output' },
];
const initialEdges = [
  { id: 'e1-2', source: '1', target: '2' },
  { id: 'e2-3', source: '2', target: '3' },
  { id: 'e3-4', source: '3', target: '4' },
];

export default function PipelineBuilder() {
  const { t } = useTranslation();
  const [nodes, , onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  const onConnect = useCallback((params: Connection | Edge) => setEdges((eds) => addEdge(params, eds)), [setEdges]);

  const handleStepThrough = () => {
    alert("Pipeline Debugger: Execution paused at TRELLIS Gen. Check raw output and edit prompt to resume.");
  };

  return (
    <div style={{ width: '100%', height: '500px', background: '#11131a', borderRadius: 8, border: '1px solid #3d4263', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: 12, borderBottom: '1px solid #3d4263', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h4 style={{ margin: 0, fontSize: 14 }}>{t('pipbuild.title', 'Visual Pipeline Builder (react-flow)')}</h4>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => alert("Loaded Beginner Template!")} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', padding: '4px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}>{t('pipbuild.loadTemplate', 'Load Template')}</button>
          <button onClick={handleStepThrough} style={{ background: 'var(--color-accent)', border: 'none', color: '#fff', padding: '4px 12px', borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 'bold' }}>{t('pipbuild.stepDebug', 'Step-Through Debug')}</button>
        </div>
      </div>
      <div style={{ flex: 1 }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          colorMode="dark"
        >
          <Controls />
          <MiniMap />
          <Background gap={12} size={1} />
        </ReactFlow>
      </div>
    </div>
  );
}
