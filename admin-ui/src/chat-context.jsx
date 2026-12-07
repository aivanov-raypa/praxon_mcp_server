import { createContext, useContext } from 'react';
import { useChat } from './chat.js';

/**
 * One chat for the whole console: the assistant page and the side menu read the same state, so the small sphere next to
 * "Asistente" lives, thinks and speaks exactly like the big one. Leaving the page stops the microphone and the voice (see Chat.jsx).
 */
const ChatContext = createContext(null);

export function ChatProvider({ children }) {
  return <ChatContext.Provider value={useChat()}>{children}</ChatContext.Provider>;
}

/** Same as useChatContext but without failing outside the provider (decorations that can live anywhere). */
export const useChatIfAny = () => useContext(ChatContext);

export function useChatContext() {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error('useChatContext necesita un ChatProvider.');
  return chat;
}
