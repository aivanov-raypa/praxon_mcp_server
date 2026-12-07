import { Sphere } from './aura.jsx';
import { useChatIfAny } from './chat-context.jsx';

/**
 * Praxon's small sphere. It shows what Praxon is doing wherever it is placed (side menu, page titles): it only moves while Praxon
 * is listening, thinking or speaking, and otherwise it is a still picture of its state. Outside the chat provider it just rests.
 */
const ACTIVE = ['listening', 'thinking', 'speaking'];

export default function PraxonOrb({ className = '' }) {
  const chat = useChatIfAny();
  const mode = chat?.mode ?? 'idle';
  return <Sphere mode={mode} level={chat?.level} className={`pointer-events-none ${className}`} maxFps={30} still={!ACTIVE.includes(mode)} />;
}
