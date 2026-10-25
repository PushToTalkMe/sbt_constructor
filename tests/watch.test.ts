import { describe, expect, it } from 'vitest';
import type { GridRow } from '../src/core/merge/grid';
import { isVideoFile, rowBefore, rowsAt } from '../src/features/watch/store';

const row = (n: number, start: number, end: number): GridRow => ({ key: `r:${n}`, start, end, cells: {}, status: 'ok' });

describe('watching a video', () => {
  const rows = [row(1, 10, 12), row(2, 12.08, 15), row(3, 14.5, 16), row(4, 30, 33)];

  it('finds the lines on screen at a moment', () => {
    expect(rowsAt(rows, 9.9)).toEqual([]);
    expect(rowsAt(rows, 10)).toEqual([0]);
    expect(rowsAt(rows, 12.04)).toEqual([]);
    expect(rowsAt(rows, 14.7)).toEqual([1, 2]);
    expect(rowsAt(rows, 20)).toEqual([]);
    expect(rowsAt(rows, 32)).toEqual([3]);
    expect(rowsAt([], 5)).toEqual([]);
  });

  it('knows the last line that started (for previous / next)', () => {
    expect(rowBefore(rows, 5)).toBe(-1);
    expect(rowBefore(rows, 13)).toBe(1);
    expect(rowBefore(rows, 100)).toBe(3);
  });

  it('accepts video files by type or extension', () => {
    expect(isVideoFile(new File([], 'Movie.2003.mkv'))).toBe(true);
    expect(isVideoFile(new File([], 'clip', { type: 'video/mp4' }))).toBe(true);
    expect(isVideoFile(new File([], 'subs.srt'))).toBe(false);
  });
});
