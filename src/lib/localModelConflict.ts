// Local model conflict detection.
// Ollama and BitNet each run one model at a time. If a local model is already
// the voice Spokesperson (actively synthesising), adding it to an inference lane
// (Chat, IDE, Collaborate, Swarm) will cause resource contention. Warn the user.

export type LocalModelJob = 'chat' | 'ide' | 'p2p' | 'spokesperson';

const JOB_LABELS: Record<LocalModelJob, string> = {
  chat:        'Chat',
  ide:         'IDE',
  p2p:         'Collaborate',
  spokesperson: 'voice Spokesperson',
};

/**
 * Returns the conflicting job if this local model is already the Spokesperson
 * and user is trying to add it to an inference lane, or vice versa.
 * Returns null when there is no conflict.
 */
export function findLocalModelConflict(
  modelId: string,
  intendedJob: LocalModelJob,
): LocalModelJob | null {
  try {
    const spokeId = localStorage.getItem('chat_spokesperson_model_id');

    // Adding to inference: warn if it's the active Spokesperson
    if (intendedJob !== 'spokesperson' && spokeId === modelId) {
      return 'spokesperson';
    }

    // Setting as Spokesperson: warn if it's already selected in the Chat inference lane
    if (intendedJob === 'spokesperson') {
      const chatIds: string[] = JSON.parse(localStorage.getItem('chat_local_model_ids') ?? '[]');
      if (chatIds.includes(modelId)) return 'chat';
    }
  } catch {}
  return null;
}

export function localConflictMessage(currentJob: LocalModelJob): string {
  return (
    `This local model is already your ${JOB_LABELS[currentJob]}. ` +
    `Local LLM can only perform one job at a time. ` +
    `Select another local model (BitNet or Ollama) or use an API AI Agent if you have one.`
  );
}
