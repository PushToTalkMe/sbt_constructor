import { useEffect, useRef } from 'react';
import type { GridRow } from '@core/merge/grid';
import s from './AlignScreen.module.css';

interface OverviewProps {
  rows: GridRow[];
  /** Visible time range of the table. */
  view: [number, number] | null;
  onJump: (time: number) => void;
  /** Rows with a cause of mismatch: drawn as thick red marks. */
  marks?: GridRow[];
}

const cssVar = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

/** The whole film in one strip: grey density of lines, coloured marks where attention is needed. */
export function Overview({ rows, view, onJump, marks = [] }: OverviewProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const end = rows.length ? Math.max(...rows.map((r) => r.end)) : 1;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d')!;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const bins = Math.max(1, Math.floor(w / 3));
      const density = new Array<number>(bins).fill(0);
      for (const r of rows) density[Math.min(bins - 1, Math.floor((r.start / end) * bins))]++;
      const max = Math.max(1, ...density);
      ctx.fillStyle = cssVar(canvas, '--track-1');
      ctx.globalAlpha = 0.35;
      density.forEach((d, i) => { const bh = (d / max) * (h - 4); ctx.fillRect(i * 3, h - bh, 2, bh); });
      ctx.globalAlpha = 1;
      const mark = (r: GridRow, color: string, top: number, height: number, width = 2) => {
        ctx.fillStyle = color;
        ctx.fillRect(Math.round((r.start / end) * w), top, width, height);
      };
      for (const r of rows) {
        if (r.status === 'dispute') mark(r, cssVar(canvas, '--bad'), 2, h - 4);
        else if (r.status === 'own') mark(r, cssVar(canvas, '--warn'), 2, 10);
      }
      for (const r of marks) mark(r, cssVar(canvas, '--bad'), 0, h, 3);
      if (view) {
        const x0 = (view[0] / end) * w, x1 = Math.max(x0 + 4, (view[1] / end) * w);
        ctx.strokeStyle = cssVar(canvas, '--accent');
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 1, 1, x1 - x0 - 2, h - 2);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [rows, view, end, marks]);

  return (
    <canvas
      ref={ref}
      className={s.overview}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onJump(((e.clientX - rect.left) / rect.width) * end);
      }}
    />
  );
}
