import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assToText, parseAss } from '../src/core/formats/ass';
import { parseSubtitles } from '../src/core/formats';
import { normalizeTags, stripTags, styledLines } from '../src/core/formats/tags';
import { bytesSource, extractedName, extractSubtitles, MediaError, probeMedia, type EmbeddedTrack } from '../src/core/media';

// ------------------------------------------------------------------ a tiny Matroska writer

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Array<Uint8Array | number[]>) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const vint = (n: number) => {
  for (let len = 1; len <= 8; len++) {
    if (n >= 2 ** (7 * len) - 1) continue;
    const out = new Uint8Array(len);
    let v = n;
    for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
    out[0] |= 0x80 >> (len - 1);
    return out;
  }
  throw new Error('too big');
};
const idOf = (id: number) => { const hex = id.toString(16); return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))); };
const el = (id: number, ...content: Uint8Array[]) => { const body = cat(...content); return cat(idOf(id), vint(body.length), body); };
const open = (id: number, ...content: Uint8Array[]) => cat(idOf(id), [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], ...content);
const num = (id: number, v: number) => { const b: number[] = []; do { b.unshift(v % 256); v = Math.floor(v / 256); } while (v); return el(id, Uint8Array.from(b)); };
const txt = (id: number, s: string) => el(id, utf8(s));
const block = (track: number, rel: number, data: Uint8Array) => cat(vint(track), [(rel >> 8) & 0xff, rel & 0xff, 0x80], data);

const ASS_HEADER = '[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';

function trackEntry(n: number, type: number, codec: string, extra: Uint8Array[] = []) {
  return el(0xae, num(0xd7, n), num(0x83, type), txt(0x86, codec), ...extra);
}

/** Two clusters (the second of unknown size); optionally an index of the first subtitle track. */
function makeMkv(withIndex: boolean): Uint8Array {
  const tracks = el(0x1654ae6b,
    trackEntry(1, 1, 'V_MPEG4/ISO/AVC'),
    // Russian SubRip, zlib-compressed frames.
    trackEntry(2, 0x11, 'S_TEXT/UTF8', [txt(0x22b59c, 'rus'), txt(0x536e, 'Полные'), el(0x6d80, el(0x6240, el(0x5034, num(0x4254, 0))))]),
    // English ASS, not default.
    trackEntry(3, 0x11, 'S_TEXT/ASS', [txt(0x22b59c, 'eng'), num(0x88, 0), el(0x63a2, utf8(ASS_HEADER))]),
    // Blu-ray pictures.
    trackEntry(4, 0x11, 'S_HDMV/PGS', [txt(0x22b59c, 'ger')]),
    // Header stripping: every frame starts with "<i>", which the file leaves out.
    trackEntry(5, 0x11, 'S_TEXT/UTF8', [txt(0x22b59c, 'per'), num(0x55aa, 1), el(0x6d80, el(0x6240, el(0x5034, num(0x4254, 3), el(0x4255, utf8('<i>')))))]),
  );
  const info = el(0x1549a966, num(0x2ad7b1, 1_000_000), el(0x4489, Uint8Array.from([0x46, 0x9c, 0x40, 0x00]))); // 20000 ms
  const c1Parts = [
    num(0xe7, 0),
    el(0xa3, block(1, 0, new Uint8Array(3000))),
    el(0xa0, el(0xa1, block(2, 1000, deflateSync(utf8('Привет!\nКак дела?')))), num(0x9b, 2000)),
    el(0xa3, block(3, 1500, utf8('0,0,Default,,0,0,0,,Hi {\\i1}there{\\i0}!'))),
    el(0xa3, block(1, 40, new Uint8Array(2000))),
  ];
  const c2Parts = [
    num(0xe7, 10000),
    el(0xa0, el(0xa1, block(2, 0, deflateSync(utf8('Пока. <\\i>')))), num(0x9b, 1500)),
    el(0xa0, el(0xa1, block(5, 500, utf8('سلام</i>'))), num(0x9b, 1000)),
    el(0xa3, block(3, 2000, utf8('1,0,Default,,0,0,0,,{\\p1}m 0 0 l 1 1{\\p0}'))),
  ];
  const cluster1 = el(0x1f43b675, ...c1Parts);
  const cluster2 = open(0x1f43b675, ...c2Parts);
  const before = cat(tracks, info);
  let cues = new Uint8Array(0);
  if (withIndex) {
    // The index before the clusters (as ffmpeg can write it). Positions count from the segment's content,
    // relative positions from the cluster's content; the index's own size moves the clusters, so it is built twice.
    const rel1 = c1Parts[0].length + c1Parts[1].length;
    const rel2 = c2Parts[0].length;
    const point = (time: number, cluster: number, rel: number) =>
      el(0xbb, num(0xb3, time), el(0xb7, num(0xf7, 2), num(0xf1, cluster), num(0xf0, rel)));
    for (let k = 0; k < 2; k++) {
      const c1At = before.length + cues.length;
      cues = el(0x1c53bb6b, point(1000, c1At, rel1), point(10000, c1At + cluster1.length, rel2));
    }
  }
  const segment = open(0x18538067, before, cues, cluster1, cluster2);
  return cat(el(0x1a45dfa3, txt(0x4282, 'matroska')), segment);
}

// ------------------------------------------------------------------ a tiny MP4 writer

const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const box = (type: string, ...content: Array<Uint8Array | number[]>) => { const body = cat(...content); return cat(u32(body.length + 8), utf8(type), body); };
const full = (type: string, ...content: Array<Uint8Array | number[]>) => box(type, [0, 0, 0, 0], ...content);
const lang = (s: string) => u16([...s].reduce((v, c) => (v << 5) | (c.charCodeAt(0) - 0x60), 0));

function tx3g(text: string, italic?: [number, number]) {
  const t = utf8(text);
  const styl = italic ? box('styl', u16(1), u16(italic[0]), u16(italic[1]), u16(1), [2, 18], [255, 255, 255, 255]) : new Uint8Array(0);
  return cat(u16(t.length), t, styl);
}

function makeMp4(): Uint8Array {
  const samples = [tx3g(''), tx3g('Привет, мир', [0, 6]), tx3g(''), tx3g('Two\nlines')];
  const durations = [1000, 2000, 500, 1500];
  const build = (mdatAt: number) => {
    const stbl = box('stbl',
      full('stsd', u32(1), box('tx3g', new Uint8Array(30))),
      full('stts', u32(durations.length), ...durations.flatMap((d) => [u32(1), u32(d)])),
      full('stsc', u32(1), u32(1), u32(samples.length), u32(1)),
      full('stsz', u32(0), u32(samples.length), ...samples.map((s) => u32(s.length))),
      full('stco', u32(1), u32(mdatAt)),
    );
    const trak = box('trak',
      full('tkhd', u32(0), u32(0), u32(7), new Uint8Array(68)),
      box('edts', full('elst', u32(1), u32(500), u32(0xffffffff), u32(0x10000))),
      box('mdia',
        full('mdhd', u32(0), u32(0), u32(1000), u32(5000), lang('rus'), u16(0)),
        full('hdlr', u32(0), utf8('sbtl'), new Uint8Array(12), utf8('Russian SDH\0')),
        box('minf', stbl)),
    );
    const moov = box('moov', full('mvhd', u32(0), u32(0), u32(1000), u32(5500), new Uint8Array(80)), trak);
    return moov;
  };
  const ftyp = box('ftyp', utf8('isom'), u32(512), utf8('isommp42'));
  const size = build(0).length;
  const moov = build(ftyp.length + size + 8);
  return cat(ftyp, moov, box('mdat', ...samples));
}

// ------------------------------------------------------------------ tests

describe('subtitles inside Matroska', () => {
  it('lists the subtitle tracks with language, name and flags', async () => {
    const info = await probeMedia(bytesSource(makeMkv(false)));
    expect(info.container).toBe('matroska');
    expect(info.duration).toBeCloseTo(20);
    expect(info.tracks.map((t) => [t.number, t.kind, t.lang, t.name, t.isDefault, t.forced, t.unreadable])).toEqual([
      [2, 'srt', 'ru', 'Полные', true, false, undefined],
      [3, 'ass', 'en', '', false, false, undefined],
      // Blu-ray pictures: their text is recognized on request.
      [4, 'image', 'de', '', true, false, undefined],
      [5, 'srt', 'fa', '', true, true, undefined],
    ]);
    expect(info.tracks[2].pictures).toBe('pgs');
  });

  it('takes out text: compressed frames, stripped headers, a cluster of unknown size, frames without a duration', async () => {
    const src = bytesSource(makeMkv(false));
    const info = await probeMedia(src);
    const got = await extractSubtitles(src, info, [2, 3, 4, 5]);
    expect(got.map((g) => g.number)).toEqual([2, 3, 4, 5]);
    // The picture track has no frames here: no pictures, no text.
    expect(got[2]).toMatchObject({ cues: [], pictures: [] });
    expect(got[0].via).toBe('scan');
    expect(got[0].cues).toEqual([
      { id: 1, start: 1, end: 3, text: 'Привет!\nКак дела?' },
      // "<\i>" is no tag a player knows: repaired on the way out (here: dropped, nothing was open).
      { id: 2, start: 10, end: 11.5, text: 'Пока.' },
    ]);
    // ASS: the drawing is no text; a frame with no duration lasts until the next one, at most 4 s.
    expect(got[1].cues).toEqual([{ id: 1, start: 1.5, end: 5.5, text: 'Hi <i>there</i>!' }]);
    expect(got[1].script).toContain('[V4+ Styles]');
    expect(got[1].script).toContain('Dialogue: 0,0:00:01.50,0:00:05.50,Default,,0,0,0,,Hi {\\i1}there{\\i0}!');
    expect(got[1].script).toContain('{\\p1}m 0 0 l 1 1{\\p0}');
    expect(got[3].cues).toEqual([{ id: 1, start: 10.5, end: 11.5, text: '<i>سلام</i>' }]);
  });

  it('uses the index when it lists every chosen track, and reads the whole file when it does not', async () => {
    const src = bytesSource(makeMkv(true));
    const info = await probeMedia(src);
    const indexed = await extractSubtitles(src, info, [2]);
    expect(indexed[0].via).toBe('index');
    const scanned = await extractSubtitles(src, info, [2], undefined, undefined, 'scan');
    expect(scanned[0].via).toBe('scan');
    expect(indexed[0].cues).toEqual(scanned[0].cues);
    // Track 3 is not in the index: everything is read.
    const both = await extractSubtitles(src, info, [2, 3]);
    expect(both.map((g) => g.via)).toEqual(['scan', 'scan']);
    expect(both[0].cues).toEqual(indexed[0].cues);
  });

  it('stops when cancelled', async () => {
    const src = bytesSource(makeMkv(false));
    const info = await probeMedia(src);
    const stop = new AbortController();
    stop.abort();
    await expect(extractSubtitles(src, info, [2], undefined, stop.signal)).rejects.toThrow('cancelled');
  });
});

describe('subtitles inside MP4', () => {
  it('reads timed text with italics, gaps and the edit list delay', async () => {
    const src = bytesSource(makeMp4());
    const info = await probeMedia(src);
    expect(info.container).toBe('mp4');
    expect(info.tracks.map((t) => [t.number, t.kind, t.lang, t.name])).toEqual([[7, 'tx3g', 'ru', 'Russian SDH']]);
    const [got] = await extractSubtitles(src, info, [7]);
    expect(got.cues).toEqual([
      { id: 1, start: 1.5, end: 3.5, text: '<i>Привет</i>, мир' },
      { id: 2, start: 4, end: 5.5, text: 'Two\nlines' },
    ]);
  });
});

describe('other files', () => {
  it('says why broken and unknown files have nothing to give', async () => {
    const avi = cat(utf8('RIFF'), u32(1000), utf8('AVI LIST'), new Uint8Array(400));
    await expect(probeMedia(bytesSource(avi))).rejects.toEqual(new MediaError('damaged'));
    await expect(probeMedia(bytesSource(new Uint8Array(500)))).rejects.toEqual(new MediaError('unknownContainer'));
  });

  it('names the files after the video, language and track name', () => {
    const t = (over: Partial<EmbeddedTrack>): EmbeddedTrack => ({ number: 3, codec: 'S_TEXT/UTF8', kind: 'srt', lang: 'ru', name: '', isDefault: true, forced: false, hearingImpaired: false, ...over });
    const used = new Set<string>();
    expect(extractedName('Film.2003.mkv', t({}), 'srt', used)).toBe('Film.2003.ru.srt');
    expect(extractedName('Film.2003.mkv', t({ number: 4 }), 'srt', used)).toBe('Film.2003.ru.track4.srt');
    expect(extractedName('Film.2003.mkv', t({ name: 'Forced: signs', forced: true, lang: 'en' }), 'srt', used)).toBe('Film.2003.en.Forced signs.srt');
    expect(extractedName('Film.mkv', t({ lang: '', forced: true }), 'ass', used)).toBe('Film.und.forced.ass');
  });
});

describe('ASS files', () => {
  it('turns overrides into SubRip tags and drops drawings and comments', () => {
    expect(assToText('{\\an8}Top {\\i1}line{\\i0}\\Nsecond')).toBe('{\\an8}Top <i>line</i>\nsecond');
    expect(assToText('{\\b700}Bold{\\b0} and {\\u1}under{\\r}lined')).toBe('<b>Bold</b> and <u>under</u>lined');
    expect(assToText('{\\p1}m 0 0 l 10 10{\\p0}')).toBe('');
    expect(assToText('{a comment}Text\\hhere\\nsoft')).toBe('Text here soft');
    expect(assToText('{\\a6}Old SSA top')).toBe('{\\an8}Old SSA top');
  });

  it('reads the events of a script, with commas in the text and any field order', () => {
    const script = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:02.00,0:00:03.00,Default,Second, with a comma\nComment: 0,0:00:01.00,0:00:02.00,Default,skip\nDialogue: 0,0:00:01.00,0:00:02.50,Default,First\n';
    expect(parseAss(script)).toEqual([
      { id: 1, start: 1, end: 2.5, text: 'First' },
      { id: 2, start: 2, end: 3, text: 'Second, with a comma' },
    ]);
    expect(parseSubtitles('film.ass', script).format).toBe('ass');
  });
});

describe('careless tags', () => {
  it('are written properly', () => {
    expect(normalizeTags('Here.<\\i>')).toBe('Here.');
    expect(normalizeTags('<i>Here.<\\i>')).toBe('<i>Here.</i>');
    expect(normalizeTags('< I >a</ i >')).toBe('<i>a</i>');
    expect(normalizeTags('<font color>Hi</font>')).toBe('Hi');
    expect(normalizeTags('<font color=#ffff00>Hi</FONT>')).toBe('<font color=#ffff00>Hi</FONT>');
    expect(normalizeTags('{\\an8}{\\i1}Top{\\i0}')).toBe('{\\an8}<i>Top</i>');
    expect(normalizeTags('<v Bob><c.yellow>Hi</c></v>')).toBe('Hi');
    expect(normalizeTags('<i></i>Hi <b> </b>there')).toBe('Hi  there');
    expect(normalizeTags('<i>open\nline')).toBe('<i>open\nline</i>');
  });

  it('are never shown', () => {
    expect(stripTags('{\\an8}<\\i>Hi< /i ><font color>!</font>')).toBe('Hi!');
    expect(styledLines('<i>one\ntwo<\\i>\nthree')).toEqual([{ text: 'one', italic: true }, { text: 'two', italic: true }, { text: 'three', italic: false }]);
  });
});
