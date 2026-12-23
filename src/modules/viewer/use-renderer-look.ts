import { useRef } from 'react';

import { useSearch } from '@tanstack/react-router';

import type { RendererLook } from '../../renderer/look';

/** The `look` of the page URL; the game look when it has none. Read once: the look is fixed for the lifetime of a view. */
export function useRendererLook(): RendererLook {
  return useRef(useSearch({ strict: false }).look ?? 'game').current;
}

/** The part of a page's search that keeps the look. Only the classic look needs it; the game look is the default, so its URLs stay as they are. */
export function lookSearch(look: RendererLook): { look?: 'classic' } {
  return look === 'classic' ? { look } : {};
}
