import { describe, expect, it } from 'vitest';
import { formatShortTime, parseSrt, parseTimestamp, parseVtt, serializeSrt, serializeVtt } from '../src/core/formats';
import { splitLinesKeepingItalics } from '../src/core/formats/tags';

describe('timestamps', () => {
  it('parses SRT, VTT and short forms', () => {
    expect(parseTimestamp('00:01:02,345')).toBeCloseTo(62.345);
    expect(parseTimestamp('01:02.5')).toBeCloseTo(62.5);
    expect(parseTimestamp('1:00:00.04')).toBeCloseTo(3600.04);
    expect(Number.isNaN(parseTimestamp('nope'))).toBe(true);
  });
  it('formats for the UI', () => {
    expect(formatShortTime(1180.596)).toBe('19:40,5');
    expect(formatShortTime(3739.2)).toBe('1:02:19,2');
  });
});

describe('SRT', () => {
  const sample = '﻿1\r\n00:00:20,980 --> 00:00:30,980\r\nFirst line\r\nSecond line\r\n\r\n\r\n2\r\n00:00:36,981 --> 00:00:40,981\r\n<i>Italic</i>\r\n';
  it('reads cues with CRLF, BOM and extra blank lines', () => {
    const cues = parseSrt(sample);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ id: 1, start: 20.98, end: 30.98, text: 'First line\nSecond line' });
    expect(cues[1].text).toBe('<i>Italic</i>');
  });
  it('survives a missing blank line between cues', () => {
    const cues = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nA\n2\n00:00:03,000 --> 00:00:04,000\nB\n');
    expect(cues.map((c) => c.text)).toEqual(['A', 'B']);
  });
  it('round-trips', () => {
    const cues = parseSrt(sample);
    expect(parseSrt(serializeSrt(cues))).toEqual(cues);
  });
});

describe('WebVTT', () => {
  it('skips header, notes and cue settings', () => {
    const cues = parseVtt('WEBVTT\n\nNOTE hello\n\nid1\n00:01.000 --> 00:02.500 align:start\nHi\n\n00:00:03.000 --> 00:00:04.000\nThere\n');
    expect(cues).toEqual([
      { id: 1, start: 1, end: 2.5, text: 'Hi' },
      { id: 2, start: 3, end: 4, text: 'There' },
    ]);
    expect(parseVtt(serializeVtt(cues))).toEqual(cues);
  });
});

describe('italics when cutting a cue by lines', () => {
  it('keeps every line italic', () => {
    expect(splitLinesKeepingItalics('<i>one\ntwo</i>\nthree')).toEqual(['<i>one</i>', '<i>two</i>', 'three']);
  });
});
