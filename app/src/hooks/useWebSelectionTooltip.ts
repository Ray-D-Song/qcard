import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, type View } from 'react-native';
import {
  deduplicateNearbyImages,
  normalizeDocumentImageUrl,
  type NearbyDocumentImage,
} from '~/lib/selection-images';

export interface SelectionTooltipPosition {
  text: string;
  images: NearbyDocumentImage[];
  left: number;
  top: number;
}

/**
 * Tracks browser text selection inside `contentRef` and computes floating tooltip
 * coordinates relative to `overlayRef` (Web only; no-op on Native).
 */
export function useWebSelectionTooltip(options: {
  enabled: boolean;
  overlayRef: React.RefObject<React.ComponentRef<typeof View> | null>;
  contentRef: React.RefObject<React.ComponentRef<typeof View> | null>;
}) {
  const { enabled, overlayRef, contentRef } = options;
  const pointerDownRef = useRef(false);
  const tooltipWidthRef = useRef(132);
  const [tooltip, setTooltip] = useState<SelectionTooltipPosition | null>(null);

  const evaluateSelection = useCallback(() => {
    if (Platform.OS !== 'web' || !enabled || typeof window === 'undefined') {
      setTooltip(null);
      return;
    }
    const overlayEl = overlayRef.current as unknown as HTMLElement | null;
    const contentEl = contentRef.current as unknown as HTMLElement | null;
    if (!overlayEl || !contentEl) {
      setTooltip(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setTooltip(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!contentEl.contains(range.startContainer) || !contentEl.contains(range.endContainer)) {
      setTooltip(null);
      return;
    }
    const raw = sel.toString().replace(/\u00a0/g, ' ').trim();
    if (raw.replace(/\s+/g, '').length < 2) {
      setTooltip(null);
      return;
    }
    const hostRect = overlayEl.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    if (
      hostRect.width <= 0 ||
      (rangeRect.width <= 0 && rangeRect.height <= 0) ||
      rangeRect.bottom < hostRect.top + 8 ||
      rangeRect.top > hostRect.bottom - 8
    ) {
      setTooltip(null);
      return;
    }

    const tooltipW = tooltipWidthRef.current;
    const centerX = rangeRect.left + rangeRect.width / 2 - hostRect.left;
    const relTop = rangeRect.top - hostRect.top;
    const relBottom = rangeRect.bottom - hostRect.top;
    const top =
      relTop >= 52
        ? relTop - 44
        : Math.max(8, Math.min(hostRect.height - 44, relBottom + 10));
    const left = Math.max(12, Math.min(hostRect.width - tooltipW - 12, centerX - tooltipW / 2));

    let images: NearbyDocumentImage[] = [];
    try {
      const fragment = range.cloneContents();
      const imgEls = Array.from(fragment.querySelectorAll('img'));
      images = deduplicateNearbyImages(
        imgEls.map((img) => ({
          url: normalizeDocumentImageUrl(
            img.getAttribute('data-raw-src') || img.getAttribute('src') || ''
          ),
          alt: (img.getAttribute('alt') || '').trim(),
        }))
      );
    } catch {
      images = [];
    }

    setTooltip({ text: raw, images, left, top });
  }, [enabled, overlayRef, contentRef]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled || typeof document === 'undefined') {
      setTooltip(null);
      return;
    }

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-selection-tooltip="true"]')) return;
      pointerDownRef.current = true;
    };
    const handlePointerUp = () => {
      pointerDownRef.current = false;
      requestAnimationFrame(evaluateSelection);
    };
    const handleKeyUp = () => {
      requestAnimationFrame(evaluateSelection);
    };
    const handleSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setTooltip(null);
        return;
      }
      if (!pointerDownRef.current) {
        requestAnimationFrame(evaluateSelection);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointerup', handlePointerUp, true);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('pointerup', handlePointerUp, true);
      document.removeEventListener('keyup', handleKeyUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [enabled, evaluateSelection]);

  const clearSelection = useCallback(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.getSelection()?.removeAllRanges();
    }
    setTooltip(null);
  }, []);

  return {
    tooltip,
    setTooltipWidth: (w: number) => {
      if (w > 0) tooltipWidthRef.current = w;
    },
    evaluateSelection,
    clearSelection,
  };
}
