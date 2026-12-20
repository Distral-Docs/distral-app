import { createContext, useContext } from 'react';
import { modeCopy, type ModeCopy } from '../ui/mode-copy';

/**
 * Whether the signed-in person sees Developer mode. App provides it; anything rendered
 * outside the app (tests, previews) gets Developer mode, which is how the UI looked before
 * Simple mode existed.
 */
export const DeveloperModeContext = createContext<boolean>(true);

export function useDeveloperMode(): boolean {
  return useContext(DeveloperModeContext);
}

export function useModeCopy(): ModeCopy {
  return modeCopy(useContext(DeveloperModeContext));
}
