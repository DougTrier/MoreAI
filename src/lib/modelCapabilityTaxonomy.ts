export const CANONICAL_MODEL_CAPABILITIES = [
  'chat',
  'code_chat',
  'code_refactor',
  'structured_json',
  'native_tool_calling',
  'multi_tool_calling',
  'printed_tool_fallback',
  'agent_loop',
  'planning',
  'repository_audit',
  'document_chat',
  'document_understanding',
  'vision',
  'image_generation',
  'audio_generation',
  'voice_assistant',
  'video_generation',
  'rag',
  'long_context',
  'swarm_participation',
] as const;

export type CanonicalModelCapability = typeof CANONICAL_MODEL_CAPABILITIES[number];

export const MODEL_CAPABILITY_LABELS: Record<string, string> = {
  chat: 'Chat',
  code_chat: 'Code chat',
  code_refactor: 'Code refactor',
  structured_json: 'Structured JSON',
  native_tool_calling: 'Tool calls',
  multi_tool_calling: 'Multi-tool chains',
  printed_tool_fallback: 'Guarded tool fallback',
  agent_loop: 'Agent loop',
  planning: 'Planning',
  repository_audit: 'Repository audit',
  document_chat: 'Documents',
  document_understanding: 'Document understanding',
  vision: 'Vision',
  image_generation: 'Image',
  audio_generation: 'Audio',
  voice_assistant: 'Voice assistant',
  video_generation: 'Video',
  rag: 'Knowledge search',
  long_context: 'Long context',
  swarm_participation: 'Swarm work',
};

export const MODEL_CAPABILITY_BEGINNER_LABELS: Record<string, string> = {
  chat: 'answers questions and writes text',
  code_chat: 'can write code in chat',
  code_refactor: 'can help improve code',
  structured_json: 'can follow strict formats',
  native_tool_calling: 'can use tools directly',
  multi_tool_calling: 'can use several tools in a row',
  printed_tool_fallback: 'can follow a guarded code-action format',
  agent_loop: 'can work step by step',
  planning: 'can make a plan before acting',
  repository_audit: 'can review a code project',
  document_chat: 'can write and summarize documents',
  document_understanding: 'can read document content',
  vision: 'can understand images',
  image_generation: 'can create pictures',
  audio_generation: 'can create audio or music',
  voice_assistant: 'can be used in voice flows',
  video_generation: 'can create short videos',
  rag: 'can use local knowledge',
  long_context: 'can handle longer conversations',
  swarm_participation: 'can work with other agents',
};

export const MODEL_CAPABILITY_SURFACES: Record<string, string[]> = {
  chat: ['Chat', 'DugBee'],
  code_chat: ['IDE', 'Chat', 'DugBee'],
  code_refactor: ['IDE'],
  structured_json: ['IDE', 'Documents', 'DugBee'],
  native_tool_calling: ['IDE', 'DugBee'],
  multi_tool_calling: ['IDE', 'Swarm'],
  printed_tool_fallback: ['IDE'],
  agent_loop: ['IDE'],
  planning: ['IDE', 'Swarm', 'Orchestra'],
  repository_audit: ['IDE'],
  document_chat: ['Documents', 'Chat', 'DugBee'],
  document_understanding: ['Documents'],
  vision: ['Chat', 'DugBee'],
  image_generation: ['Picture'],
  audio_generation: ['Music'],
  voice_assistant: ['Voice', 'DugBee'],
  video_generation: ['Video'],
  rag: ['Chat', 'Documents'],
  long_context: ['Chat', 'IDE', 'Documents'],
  swarm_participation: ['Swarm', 'Orchestra'],
};

export const BEGINNER_HIDDEN_MODEL_TERMS = [
  'GGUF',
  'Q4',
  'Q8',
  'quantization',
  'context window',
  'VRAM',
  'runtime',
  'provider',
];

export const IDE_MODEL_MODE_LABELS: Record<string, string> = {
  chat_only: 'Chat Coding',
  printed_tool_fallback: 'Guarded Tool Fallback',
  native_tool_calling: 'Native Tool Agent',
  certified_native_tool_agent: 'Certified Native Tool Agent',
  not_applicable: 'Not an IDE agent model',
  unknown: 'Unknown tool mode',
};

export function modelCapabilityLabel(key: string): string {
  return MODEL_CAPABILITY_LABELS[key] ?? key.replace(/_/g, ' ');
}

export function modelCapabilityBeginnerLabel(key: string): string {
  return MODEL_CAPABILITY_BEGINNER_LABELS[key] ?? modelCapabilityLabel(key);
}

export function modelCapabilitySurfaces(key: string): string[] {
  return MODEL_CAPABILITY_SURFACES[key] ?? [];
}
