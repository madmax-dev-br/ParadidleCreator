import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface HelpTooltipProps {
  text: string;
  title?: string;
}

/**
 * Compact matte `(?)` help indicator with portal-rendered popover so tooltips
 * never get clipped by modal or sidebar overflow containers.
 */
export const HelpTooltip: React.FC<HelpTooltipProps> = ({ text, title }) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'top' | 'bottom' }>({
    top: 0,
    left: 0,
    placement: 'top',
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);

  const updatePos = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const tooltipW = 248;
    const margin = 10;
    const center = rect.left + rect.width / 2;
    const left = Math.max(margin, Math.min(window.innerWidth - tooltipW - margin, center - tooltipW / 2));
    const showBelow = rect.top < 140;
    setCoords({
      top: showBelow ? rect.bottom + 8 : rect.top - 8,
      left,
      placement: showBelow ? 'bottom' : 'top',
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onScrollOrResize = () => updatePos();
    const onDocDown = (e: MouseEvent) => {
      if (btnRef.current && !btnRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    document.addEventListener('mousedown', onDocDown);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('mousedown', onDocDown);
    };
  }, [open, updatePos]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={title ? `Ajuda sobre ${title}` : 'Mais informações'}
        onMouseEnter={() => {
          updatePos();
          setOpen(true);
        }}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => {
          updatePos();
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          updatePos();
          setOpen((v) => !v);
        }}
        className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-[#1c1c22] border border-white/[0.15] text-[9px] font-mono font-bold text-zinc-400 hover:text-zinc-100 hover:border-white/35 transition shrink-0 align-middle"
      >
        ?
      </button>

      {open &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: 248,
              transform: coords.placement === 'top' ? 'translateY(-100%)' : 'none',
            }}
            className="z-[100] pointer-events-none rounded-lg bg-[#16161b] border border-white/[0.14] shadow-[0_12px_32px_rgba(0,0,0,0.75)] px-3 py-2.5 text-[11px] leading-relaxed text-zinc-300 normal-case tracking-normal font-sans font-normal"
          >
            {title && <div className="font-semibold text-zinc-100 mb-1 text-[11px]">{title}</div>}
            <div>{text}</div>
          </div>,
          document.body,
        )}
    </>
  );
};
