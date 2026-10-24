/* Design concept document: mock data, mock renderers and the choice panel.
   Everything is static and local — no network requests. */
(() => {
  'use strict';

  /* =================================================================
     Icons (stroke, 24×24)
     ================================================================= */
  const ICONS = {
    play: '<path d="M7 4.5v15l12-7.5z"/>',
    'skip-back': '<path d="M18 5v14L8 12z"/><path d="M6 5v14"/>',
    'skip-fwd': '<path d="M6 5v14l10-7z"/><path d="M18 5v14"/>',
    scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    unlink: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/><path d="M3 3l18 18"/>',
    merge: '<path d="M7 4v5c0 3 5 4 5 7v4M17 4v5c0 3-5 4-5 7"/>',
    wand: '<path d="m3 21 12-12M14 3v3M17.5 6.5 19.5 4.5M18 10h3M12.5 4.5l1 1"/>',
    sparkles: '<path d="M12 3l1.8 4.6 4.7 1.8-4.7 1.8L12 16l-1.8-4.8-4.7-1.8 4.7-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    'check-circle': '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
    alert: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.01"/>',
    'alert-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16v.01"/>',
    circle: '<circle cx="12" cy="12" r="9"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    type: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19a2 2 0 0 1 2-2h13"/>',
    gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/>',
    'arrow-right': '<path d="M5 12h14M13 6l6 6-6 6"/>',
    'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    wave: '<path d="M3 17l5-6 4 4 4-7 5 5"/>',
    magnet: '<path d="M6 3v8a6 6 0 0 0 12 0V3"/><path d="M6 7h4M14 7h4"/>',
    zoom: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M8 11h6M11 8v6"/>',
    shift: '<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
    subs: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 12h4M13 12h4M7 15.5h7"/>',
    columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14-5l-2 2M4 13a8 8 0 0 0 14 5l2-2"/><path d="M4 4v4h4M20 20v-4h-4"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  };

  const sprite = () =>
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICONS)
      .map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${v}</symbol>`)
      .join('')}</svg>`;
  const ic = (n, attrs = '') => `<svg class="i" ${attrs} aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const icFill = (n) => ic(n, 'style="fill:currentColor;stroke:none"');

  /* =================================================================
     Helpers
     ================================================================= */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  /** 00:19:40,596 */
  const tc = (s, ms = 3) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const ss = ms ? sec.toFixed(ms).padStart(3 + ms, '0').replace('.', ',') : pad(Math.floor(sec));
    return `${pad(h)}:${pad(m)}:${ss}`;
  };
  /** 19:40,6 */
  const short = (s) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))},${Math.floor((s % 1) * 10)}`;
  const mmss = (s) => `${Math.floor(s / 60)}:${pad(Math.round(s % 60) % 60)}`;
  /** Deterministic pseudo-random numbers so the mocks look the same on every render. */
  const rng = (seed) => () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /* =================================================================
     Real data: "How to Lose a Guy in 10 Days", 19:31–20:03.
     RU = time reference, FA = Persian (after sync), EN = local-model draft.
     ================================================================= */
  const RU = [
    { id: 270, s: 1173.080, e: 1175.309, t: ['- Привет.', '- Э-э...'] },
    { id: 271, s: 1176.008, e: 1177.289, t: ['- Здрасьте.'] },
    { id: 272, s: 1180.596, e: 1182.679, t: ['- Эдди Андерсон.', '- Бенжамин Берри.'] },
    { id: 273, s: 1183.148, e: 1184.660, t: ['- Классно.', '- Спасибо!'] },
    { id: 274, s: 1185.194, e: 1186.727, t: ['- Я про имя.'] },
    { id: 275, s: 1188.152, e: 1189.330, t: ['- Дважды спасибо.'] },
    { id: 276, s: 1189.961, e: 1192.058, t: ['- Ты один?', '- На данном этапе - да.'] },
    { id: 277, s: 1192.522, e: 1194.918, t: ['- Я тоже.', '- Ну, надо же.'] },
    { id: 278, s: 1195.804, e: 1200.647, t: ['- Ты - псих?', '- Иногда. Интересует?'] },
    { id: 279, s: 1201.895, e: 1202.938, t: ['- Возможно.'] },
  ];
  const FA = [
    { id: 347, s: 1173.092, e: 1174.843, t: ['سلام'] },
    { id: 348, s: 1174.928, e: 1176.553, t: ['- سلام', '- سلام'] },
    { id: 349, s: 1180.808, e: 1183.185, t: ['- «اندي اندرسون»', '- «بنجامين باري»'] },
    { id: 350, s: 1183.645, e: 1185.145, t: ['- چه بامزه', '- ممنون'] },
    { id: 351, s: 1185.230, e: 1186.522, t: ['منظورم اسمته'] },
    { id: 352, s: 1188.191, e: 1189.775, t: ['دو مرتبه ممنونم'] },
    { id: 353, s: 1189.859, e: 1192.402, t: ['- تنهايي؟', '- در حال حاضر'] },
    { id: 354, s: 1192.487, e: 1195.948, t: ['- منم همينطور', '- چه جالب'] },
    { id: 355, s: 1196.032, e: 1198.450, t: ['- رواني هستي؟', '- هميشه نه'] },
    { id: 356, s: 1200.078, e: 1203.247, t: ['- مجذوب شدي؟', '- شايد'] },
  ];
  const EN = {
    270: ['- Hi.', '- Uh...'], 271: ['- Hello.'], 272: ['- Andie Anderson.', '- Benjamin Barry.'], 273: ['- Cute.', '- Thanks!'],
    274: ['- I meant the name.'], 275: ['- Thanks twice, then.'], 276: ['- Are you here alone?', '- At the moment, yes.'],
    277: ['- Me too.', '- How about that.'], 278: ['- Are you crazy?', '- Sometimes. Interested?'], 279: ['- Maybe.'],
  };
  const EN_CUES = RU.map((c) => ({ ...c, t: EN[c.id] }));
  const LINKS = [
    [270, 347, 'ok'], [270, 348, 'warn'], [271, 348, 'warn'], [272, 349, 'ok'], [273, 350, 'ok'], [274, 351, 'ok'],
    [275, 352, 'ok'], [276, 353, 'ok'], [277, 354, 'warn'], [278, 355, 'ok'], [278, 356, 'warn'], [279, 356, 'warn'],
  ];
  const CUTS = [{ fa: 348, t: 1175.66 }, { fa: 356, t: 1201.27 }];
  const OVERS = [{ fa: 354, s: 1195.804, e: 1195.948 }];
  /** Pairs as the parallel-text view shows them (RU row → FA units). */
  const ROWS = [
    { ru: 270, fa: [[347, 'سلام'], ['348·1', '- سلام']], st: 'split' },
    { ru: 271, fa: [['348·2', '- سلام']], st: 'split' },
    { ru: 272, fa: [[349, '- «اندي اندرسون»'], [null, '- «بنجامين باري»']], st: 'ok', note: 'glossary' },
    { ru: 273, fa: [[350, '- چه بامزه'], [null, '- ممنون']], st: 'ok' },
    { ru: 274, fa: [[351, 'منظورم اسمته']], st: 'ok' },
    { ru: 275, fa: [[352, 'دو مرتبه ممنونم']], st: 'ok' },
    { ru: 276, fa: [[353, '- تنهايي؟'], [null, '- در حال حاضر']], st: 'ok' },
    { ru: 277, fa: [[354, '- منم همينطور'], [null, '- چه جالب']], st: 'over' },
    { ru: 278, fa: [[355, '- رواني هستي؟ - هميشه نه'], ['356·1', '- مجذوب شدي؟']], st: 'split' },
    { ru: 279, fa: [['356·2', '- شايد']], st: 'split' },
  ];
  const ruById = Object.fromEntries(RU.map((c) => [c.id, c]));
  const faById = Object.fromEntries(FA.map((c) => [c.id, c]));
  const FILM = 6680; // seconds, 1:51:20

  /** Problem markers over the whole film (deterministic). */
  const MARKS = (() => {
    const r = rng(7), m = [[1174.9, 'warn'], [1180.6, 'warn'], [1195.8, 'bad'], [1200.1, 'warn'], [1541, 'warn'], [2352, 'warn']];
    for (let i = 0; i < 32; i++) m.push([r() * FILM, r() < 0.25 ? 'bad' : 'warn']);
    return m;
  })();

  const ISSUES = [
    { k: 'warn', ic: 'scissors', t: 1174.9, title: 'FA #348 накрывает две русские реплики', sub: 'Разрезать по строкам' },
    { k: 'warn', ic: 'book', t: 1180.6, title: 'Глоссарий: «Эдди» → «Энди»', sub: 'RU #272, опечатка в имени' },
    { k: 'bad', ic: 'alert', t: 1195.8, title: 'Наложение 0,14 с', sub: 'FA #354 заходит на RU #278' },
    { k: 'warn', ic: 'scissors', t: 1200.1, title: 'FA #356 накрывает две реплики', sub: 'Разрезать по строкам' },
    { k: 'muted', ic: 'circle', t: 1541, title: 'RU #331 «(звучит музыка)»', sub: 'Нет пары — останется только русский' },
  ];

  /* =================================================================
     State (the reader's choices), persisted per browser
     ================================================================= */
  const STORE = 'substudio-design-choice-v1';
  const DEFAULT_T = { a: 'dark', b: 'light', c: 'light' };
  const VARIANTS = { a: 'A — Студия', b: 'B — Параллельный текст', c: 'C — Мастер по шагам' };
  const ACCENTS = [
    ['', 'Как в варианте', 'conic-gradient(#7c6cff 0 33%, #0f766e 0 66%, #ff5a3c 0)'],
    ['#7c6cff', 'Фиалка', '#7c6cff'], ['#14b8a6', 'Бирюза', '#14b8a6'], ['#3b82f6', 'Синий', '#3b82f6'],
    ['#ff5a3c', 'Коралл', '#ff5a3c'], ['#10b981', 'Изумруд', '#10b981'], ['#f59e0b', 'Янтарь', '#f59e0b'],
  ];
  const LOOKS = {
    stack: ['Стопкой внизу', 'Оба языка внизу кадра, одинаковым шрифтом'],
    split: ['Разнесены', 'Первый язык вверху кадра, второй — внизу'],
    accent: ['Акцент на первом', 'Второй язык ниже, жёлтым и чуть мельче'],
  };
  const THEMES = { auto: 'Как в системе', dark: 'Тёмная', light: 'Светлая' };
  const FONTS = { system: 'Системные (Segoe UI / Roboto / SF)', bundled: 'Встроенные: Inter + Vazirmatn + Noto' };

  const state = { variant: 'b', screensV: null, theme: 'auto', accent: '', density: 'normal', look: 'stack', order: 'fa', font: 'system', note: '' };
  const themeOverride = {}; // per mock group: a | b | c | screens → dark/light
  try { Object.assign(state, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch { /* private mode etc. */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* ignore */ } };

  const themeFor = (group, v) => themeOverride[group] || (state.theme === 'auto' ? DEFAULT_T[v] : state.theme);
  const screensV = () => state.screensV || state.variant;

  /* =================================================================
     Shared mock pieces
     ================================================================= */
  const brand = (name = 'SubConstructor') => `<div class="brand"><span class="logo">${ic('subs')}</span>${name}</div>`;
  const lang = (k) => `<span class="lang" style="--c:var(--${k})">${k.toUpperCase()}</span>`;
  const faLines = (arr) => arr.map((l) => `<span class="unit rtl" dir="rtl">${esc(l)}</span>`).join('');
  const ruLines = (arr) => arr.map((l) => `<span class="unit">${esc(l)}</span>`).join('');

  /** Video frame with merged subtitles, in the look/order the reader picked. */
  function stage({ fa = ruByIdFa(272), ru = ruById[272].t, t = 1180.9, look = state.look, order = state.order, code = true } = {}) {
    const faL = fa.map((l) => `<span class="ln rtl" dir="rtl">${esc(l)}</span>`).join('');
    const ruL = ru.map((l) => `<span class="ln">${esc(l)}</span>`).join('');
    const [first, second] = order === 'fa' ? [faL, ruL] : [ruL, faL];
    let subs;
    if (look === 'split') subs = `<div class="sub top">${first}</div><div class="sub bottom">${second}</div>`;
    else if (look === 'accent') subs = `<div class="sub bottom">${first}<span class="gap"></span><span class="alt">${second}</span></div>`;
    else subs = `<div class="sub bottom">${first}<span class="gap"></span>${second}</div>`;
    return `<div class="stage">${code ? `<span class="tcode">${tc(t, 1)}</span>` : ''}
      <span class="head" style="left:24%;bottom:57%;width:10%;height:18%"></span>
      <span class="head" style="right:25.5%;bottom:53%;width:9%;height:16%"></span>${subs}</div>`;
  }
  function ruByIdFa(ruId) { return ruId === 272 ? faById[349].t : []; }

  /** Whole-film overview with density and problem markers. */
  function overview(vp = [1171, 1204]) {
    const r = rng(3);
    let h = '';
    for (let i = 0; i < 150; i++) h += `<i class="dens" style="left:${((i / 150) * 100).toFixed(2)}%;height:${(20 + r() * 70).toFixed(0)}%"></i>`;
    MARKS.forEach(([t, k]) => { h += `<i class="mk${k === 'bad' ? ' bad' : ''}" style="left:${((t / FILM) * 100).toFixed(2)}%"></i>`; });
    const l = (vp[0] / FILM) * 100, w = Math.max(1.2, ((vp[1] - vp[0]) / FILM) * 100);
    return `<div class="ov">${h}<i class="vp" style="left:${l.toFixed(2)}%;width:${w.toFixed(2)}%"></i></div>`;
  }

  /** Multi-lane timeline; all sizes in px of the mock canvas. */
  function timeline(o) {
    const {
      width, labelW = 96, laneH = 46, linksH = 26, w0 = 1171, w1 = 1204, tracks = ['ru', 'fa', 'en'],
      sel = null, play = null, links = true, compactLabels = false, text = true,
    } = o;
    const tw = width - labelW, px = tw / (w1 - w0), X = (t) => (t - w0) * px, span = w1 - w0;
    const step = span > 20 ? 1 : 0.5, majorEvery = span > 20 ? 5 : 1;
    let ticks = '';
    for (let t = Math.ceil(w0 / step) * step; t <= w1 + 1e-6; t += step) {
      const major = Math.abs(t / majorEvery - Math.round(t / majorEvery)) < 1e-6;
      ticks += `<div class="tl-tick${major ? '' : ' minor'}" style="left:${X(t).toFixed(1)}px">${major ? `<span>${mmss(t)}</span>` : ''}</div>`;
    }
    const NAMES = { ru: 'Русский', fa: 'فارسی', en: 'English' };
    const label = (k, h) => `<div class="tl-label" style="height:${h}px">${lang(k)}${compactLabels ? '' : `<span class="ell">${NAMES[k]}</span>`}</div>`;
    const cues = (k) => {
      const list = k === 'ru' ? RU : k === 'fa' ? FA : EN_CUES;
      return list.map((c) => {
        const l = X(c.s), w = Math.max(6, X(c.e) - X(c.s));
        if (l > tw || l + w < 0) return '';
        const isSel = sel && sel[k] === c.id;
        return `<div class="tl-cue${k === 'fa' ? ' rtl-cue' : ''}${k === 'en' ? ' ai' : ''}${isSel ? ' sel' : ''}" style="--c:var(--${k});left:${l.toFixed(1)}px;width:${w.toFixed(1)}px"${k === 'fa' ? ' dir="rtl"' : ''}>${
          text ? `<span class="t">${esc(c.t.join(' '))}</span><span class="id">#${c.id}</span>` : ''}</div>`;
      }).join('');
    };
    const extras = (k) => k !== 'fa' ? '' :
      CUTS.map((c) => `<div class="tl-cut" style="left:${X(c.t).toFixed(1)}px"></div>`).join('') +
      OVERS.map((v) => `<div class="tl-over" style="left:${X(v.s).toFixed(1)}px;width:${Math.max(4, X(v.e) - X(v.s)).toFixed(1)}px"></div>`).join('');
    const linkSvg = () => {
      const h = linksH;
      const paths = LINKS.map(([r, f, st]) => {
        const rc = ruById[r], fc = faById[f];
        const x1 = (Math.max(0, X(rc.s)) + Math.min(tw, X(rc.e))) / 2, x2 = (Math.max(0, X(fc.s)) + Math.min(tw, X(fc.e))) / 2;
        if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > tw) return '';
        return `<path d="M${x1.toFixed(1)} 0 C ${x1.toFixed(1)} ${h * 0.6}, ${x2.toFixed(1)} ${h * 0.4}, ${x2.toFixed(1)} ${h}" style="stroke:var(--${st});stroke-width:1.7;fill:none;opacity:.95"/>
          <circle cx="${x1.toFixed(1)}" cy="1.5" r="2.2" style="fill:var(--${st})"/><circle cx="${x2.toFixed(1)}" cy="${h - 1.5}" r="2.2" style="fill:var(--${st})"/>`;
      }).join('');
      return `<svg viewBox="0 0 ${tw} ${h}" preserveAspectRatio="none">${paths}</svg>`;
    };
    let rows = `<div class="tl-row"><div class="tl-label tl-ruler" style="height:24px">${compactLabels ? '' : '<span class="faint">время</span>'}</div><div class="tl-track tl-ruler">${ticks}</div></div>`;
    tracks.forEach((k, i) => {
      rows += `<div class="tl-row">${label(k, laneH)}<div class="tl-track tl-lane" style="height:${laneH}px;--sec:${px.toFixed(2)}px">${cues(k)}${extras(k)}</div></div>`;
      if (links && k === 'ru' && tracks[i + 1] === 'fa') {
        rows += `<div class="tl-row"><div class="tl-label" style="height:${linksH}px"></div><div class="tl-track tl-links" style="height:${linksH}px">${linkSvg()}</div></div>`;
      }
    });
    const ph = play == null ? '' : `<div class="tl-playhead" style="left:${(labelW + X(play)).toFixed(1)}px"></div>`;
    return `<div class="tl" style="--tl-label:${labelW}px">${rows}${ph}</div>`;
  }

  /* =================================================================
     Variant A — Studio
     ================================================================= */
  function mockA() {
    const track = (k, name, meta, on) => `<div class="va-track${on ? ' on' : ''}"><span class="bar4" style="--c:var(--${k})"></span>
      <div class="grow"><b>${lang(k)} ${name}</b><small>${meta}</small></div><div class="row muted">${ic('eye')}${k === 'ru' ? ic('lock') : ''}</div></div>`;
    const issue = (it, i) => `<div class="va-issue${i === 1 ? ' sel' : ''}"><span style="color:var(--${it.k === 'muted' ? 'faint' : it.k})">${ic(it.ic)}</span>
      <div><div>${it.title}</div><div class="tc">${short(it.t)} · <span class="muted">${it.sub}</span></div></div></div>`;
    return `
    <div class="va-top">
      ${brand()}<div class="sep"></div>
      <div class="proj">How to Lose a Guy in 10 Days <small>· 3 дорожки · 1:51:20</small></div>
      <div class="seg" style="margin-left:10px"><span>Файлы</span><span>Синхронизация</span><span class="on">Сведение</span><span>Перевод</span><span>Проверка</span></div>
      <div class="grow"></div>
      <span class="chip ok">${ic('cpu')} Ollama · qwen2.5:14b</span>
      <span class="btn icon ghost">${ic('undo')}</span><span class="btn icon ghost">${ic('redo')}</span>
      <span class="btn primary">${ic('download')} Экспорт</span>
    </div>
    <div class="va-body">
      <aside class="va-left panel">
        <div class="panel-h">Дорожки<span class="grow"></span>${ic('plus')}</div>
        ${track('ru', 'Русский', 'эталон времени · 1 352 · cp1251', false)}
        ${track('fa', 'فارسی', 'справа налево · 1 306 · cp1256', true)}
        ${track('en', 'English', 'черновик ИИ · 1 352', false)}
        <div class="panel-h" style="margin-top:2px;border-top:1px solid var(--line)">Проблемы <span class="chip warn">38</span></div>
        <div class="row" style="padding:8px 12px 6px;gap:6px"><span class="chip on">Все</span><span class="chip">Разрезать 12</span><span class="chip">Наложения 9</span></div>
        ${ISSUES.slice(0, 4).map(issue).join('')}
      </aside>
      <div class="va-center">
        <div class="va-stagewrap"><div style="width:629px">${stage()}</div></div>
        <div class="va-transport">
          <span class="btn icon ghost">${ic('skip-back')}</span><span class="btn icon primary">${icFill('play')}</span><span class="btn icon ghost">${ic('skip-fwd')}</span>
          <span class="tc">00:19:40,596</span><span class="tc faint">/ 01:51:20</span>
          <div class="grow"></div>
          <div class="seg"><span class="on">FA + RU</span><span>RU</span><span>FA</span><span>EN</span></div>
          <span class="chip">${ic('refresh')} Петля по реплике</span>
        </div>
      </div>
      <aside class="va-right panel">
        <div class="panel-h">Пара · RU #272<span class="grow"></span><span class="chip ok">${ic('check')} совпадает</span></div>
        <div class="va-insp">
          <div class="tb"><div class="tb-h">${lang('ru')} Русский · эталон<span class="grow"></span><span class="ok-t" style="color:var(--ok)">15 симв/с</span></div>
            <div class="tb-b">- <span class="squiggle">Эдди</span> Андерсон.<br>- Бенжамин Берри.</div></div>
          <div class="tb focus"><div class="tb-h">${lang('fa')} فارسی · #349<span class="grow"></span><span style="color:var(--ok)">12 симв/с</span></div>
            <div class="tb-b rtl" dir="rtl">${esc('- «اندي اندرسون»')}<br>${esc('- «بنجامين باري»')}</div></div>
          <div class="tb"><div class="tb-h">${lang('en')} English · черновик ИИ<span class="grow"></span><span class="btn soft" style="height:22px;font-size:11px;padding:0 8px">${ic('check')} Принять</span></div>
            <div class="tb-b muted">- Andie Anderson.<br>- Benjamin Barry.</div></div>
          <div class="times"><div class="field tc">00:19:40,596</div><div class="field tc">00:19:42,679</div><div class="field tc">2,08 с</div></div>
          <div class="hint"><span style="color:var(--warn)">${ic('book')}</span><div class="grow">Глоссарий: «Эдди» → «Энди»</div><span class="btn soft" style="height:24px;font-size:11.5px">Исправить</span></div>
        </div>
      </aside>
      <section class="va-tl panel">
        <div class="va-tl-bar">
          <span class="btn soft">${ic('wand')} Свести автоматически</span>
          <span class="btn icon ghost" title="Разрезать">${ic('scissors')}</span><span class="btn icon ghost">${ic('merge')}</span>
          <span class="btn icon ghost">${ic('link')}</span><span class="btn icon ghost">${ic('unlink')}</span>
          <div class="sep"></div><span class="chip on">${ic('magnet')} Привязка к краям</span>
          <div class="grow"></div>
          <div style="width:330px">${overview()}</div>
          <span class="tc muted">19:31 – 20:04</span><span class="btn icon ghost">${ic('zoom')}</span>
        </div>
        ${timeline({ width: 1262, labelW: 112, laneH: 50, linksH: 24, sel: { ru: 272, fa: 349, en: 272 }, play: 1180.9 })}
      </section>
    </div>`;
  }

  function phoneA() {
    return `
    <div class="ph-top">${brand()}<span class="grow"></span><span class="chip warn">${ic('alert')} 38</span></div>
    <div style="padding:12px 12px 8px">${stage()}</div>
    <div class="row" style="padding:0 12px 10px"><span class="btn icon primary">${icFill('play')}</span><span class="tc" style="font-weight:700;font-size:14px">00:19:40,596</span><span class="grow"></span><span class="btn icon ghost">${ic('zoom')}</span></div>
    <div style="margin:0 12px;border:1px solid var(--line);border-radius:var(--r);overflow:hidden">
      ${timeline({ width: 364, labelW: 44, laneH: 38, linksH: 18, w0: 1179.4, w1: 1190.2, tracks: ['ru', 'fa'], sel: { ru: 272, fa: 349 }, play: 1180.9, compactLabels: true })}
    </div>
    <div class="ph-card" style="margin-top:10px">${lang('ru')}<div style="margin-top:6px">- <span class="squiggle">Эдди</span> Андерсон.<br>- Бенжамин Берри.</div>
      <div class="rtl" dir="rtl" style="margin-top:8px">${esc('- «اندي اندرسون»')}<br>${esc('- «بنجامين باري»')}</div></div>
    <div class="row" style="padding:0 12px;gap:8px"><span class="btn">${ic('scissors')} Разрезать</span><span class="btn">${ic('link')} Связать</span><span class="btn icon">${ic('merge')}</span></div>
    <div class="ph-tabs"><span>${ic('layers')}Дорожки</span><span class="on">${ic('link')}Сведение</span><span>${ic('film')}Превью</span><span>${ic('download')}Экспорт</span></div>`;
  }

  /* =================================================================
     Variant B — Parallel text
     ================================================================= */
  function gutter(st) {
    if (st === 'ok') return `<svg width="44" height="22" viewBox="0 0 44 22"><path d="M4 11h36" style="stroke:var(--ok);stroke-width:2"/><circle cx="4" cy="11" r="3" style="fill:var(--ok)"/><circle cx="40" cy="11" r="3" style="fill:var(--ok)"/></svg>`;
    if (st === 'split') return `<span style="color:var(--warn)">${ic('scissors')}</span>`;
    return `<span style="color:var(--bad);font:700 10px var(--mono)">${ic('alert')}</span>`;
  }
  function mockB() {
    const status = (st) => st === 'ok' ? `<span style="color:var(--ok)">${ic('check-circle')}</span>` : `<span style="color:var(--${st === 'over' ? 'bad' : 'warn'})">${ic('alert-circle')}</span>`;
    const rows = ROWS.map((r) => {
      const c = ruById[r.ru], sel = r.ru === 272;
      const fa = r.fa.map(([id, txt]) => `<span class="unit rtl" dir="rtl">${esc(txt)}${id ? `<small dir="ltr">#${id}</small>` : ''}</span>`).join('');
      const ruTxt = sel ? `<span class="unit">- <span class="squiggle">Эдди</span> Андерсон.</span><span class="unit">- Бенжамин Берри.</span>` : ruLines(c.t);
      const row = `<div class="vb-grid vb-r${sel ? ' sel' : ''}">
        <div class="num">${r.ru}</div><div class="tm">${short(c.s)}<br>${short(c.e)}</div>
        <div>${ruTxt}</div><div class="gut">${gutter(r.st)}</div><div>${fa}</div>
        <div class="en">${ruLines(EN[r.ru])}</div><div class="st">${status(r.st)}</div></div>`;
      const actions = sel ? `<div class="vb-actions">
        <span class="btn">${ic('scissors')} Разрезать</span><span class="btn">${ic('merge')} Склеить со следующей</span><span class="btn">${ic('shift')} Сдвинуть FA</span><span class="btn">${ic('unlink')} Отвязать</span>
        <div class="grow"></div><span class="chip warn">${ic('book')} «Эдди» → «Энди»</span><span class="btn soft">Исправить</span></div>` : '';
      return row + actions;
    }).join('');
    return `
    <div class="vb-top">
      ${brand()}<div class="sep"></div><div style="font-weight:600">How to Lose a Guy in 10 Days</div>
      <div class="vb-tabs" style="margin-left:12px"><span>Файлы</span><span>Синхронизация</span><span class="on">Сведение</span><span>Перевод</span><span>Проверка</span></div>
      <div class="grow"></div>
      <div class="vb-search">${ic('search')} Поиск по тексту и номерам…</div>
      <span class="btn primary">${ic('download')} Экспорт</span>
    </div>
    <div class="vb-ovwrap"><span class="label">Весь фильм</span>${overview()}<span class="chip warn">${ic('alert')} 38 мест</span><span class="tc muted">19:31–20:04</span></div>
    <div class="vb-body">
      <div class="vb-table">
        <div class="vb-grid vb-h"><div>№</div><div>Время</div><div>${lang('ru')} Русский · эталон</div><div></div><div>${lang('fa')} فارسی</div><div>${lang('en')} English · ИИ</div><div></div></div>
        ${rows}
      </div>
      <aside class="vb-side">
        <h6>Превью · 19:40,6</h6>
        ${stage()}
        <div class="row"><div class="seg"><span class="${state.order === 'fa' ? 'on' : ''}">فارسی сверху</span><span class="${state.order === 'ru' ? 'on' : ''}">Русский сверху</span></div><span class="grow"></span><span class="btn icon ghost">${icFill('play')}</span></div>
        <h6 style="margin-top:4px">Проблемы во фрагменте · 4</h6>
        <div>${ISSUES.slice(0, 4).map((it) => `<div class="vb-prob"><span style="color:var(--${it.k})">${ic(it.ic)}</span><div><b style="font-weight:600">${it.title}</b><div class="muted" style="font-size:11.5px"><span class="tc">${short(it.t)}</span> · ${it.sub}</div></div></div>`).join('')}</div>
      </aside>
    </div>
    <div class="vb-status"><span style="color:var(--ok)">● 1 285 пар</span><span>○ 46 без пары</span><span style="color:var(--warn)">▲ 38 проблем</span><div class="grow"></div><span>Автосохранение · 15:12</span><span>${ic('keyboard')}</span></div>`;
  }

  function phoneB() {
    const card = (r) => {
      const c = ruById[r.ru];
      const chip = r.st === 'ok' ? `<span class="chip ok">${ic('check')}</span>` : r.st === 'over' ? '<span class="chip bad">наложение</span>' : '<span class="chip warn">разрезать</span>';
      return `<div class="ph-card"><div class="row"><span class="mono faint" style="font-size:11px">#${r.ru}</span><span class="tc muted" style="font-size:11px">${short(c.s)}</span><span class="grow"></span>${chip}</div>
        <div style="margin-top:6px">${c.t.map(esc).join('<br>')}</div><div class="rtl" dir="rtl">${r.fa.map(([, t]) => esc(t)).join('<br>')}</div></div>`;
    };
    return `
    <div class="ph-top"><b style="font-size:16px">Сведение</b><span class="grow"></span><span class="btn icon ghost">${ic('search')}</span><span class="btn icon ghost">${ic('sliders')}</span></div>
    <div style="padding:10px 12px 8px">${overview()}</div>
    <div class="row" style="padding:0 12px 10px;gap:6px"><span class="chip on">Все</span><span class="chip warn">Проблемы 38</span><span class="chip">Без пары 46</span></div>
    ${ROWS.slice(0, 5).map(card).join('')}
    <div class="ph-tabs"><span>${ic('file')}Файлы</span><span class="on">${ic('columns')}Сведение</span><span>${ic('film')}Превью</span><span>${ic('download')}Экспорт</span></div>`;
  }

  /* =================================================================
     Variant C — Guided
     ================================================================= */
  const stepper = (cur) => {
    const names = ['Файлы', 'Синхронизация', 'Сведение', 'Проверка', 'Экспорт'];
    return names.map((n, i) => {
      const cls = i < cur ? 'done' : i === cur ? 'cur' : '';
      const step = `<div class="vc-step ${cls}"><span class="n">${i < cur ? ic('check') : i + 1}</span>${n}</div>`;
      return i ? `<div class="vc-step-line${i <= cur ? ' done' : ''}"></div>${step}` : step;
    }).join('');
  };
  function mockC() {
    const pair = (id, ru, fa) => `<div class="pair"><span class="mono faint" style="font-size:11px">#${id}</span><div>${ru}</div><div class="rtl" dir="rtl">${fa}</div></div>`;
    return `
    <div class="vc-top">${brand()}<div class="sep"></div><div style="font-weight:600">How to Lose a Guy in 10 Days</div><div class="grow"></div>
      <span class="chip ok">${ic('check')} Сохранено</span><span class="btn ghost">Справка</span></div>
    <div class="vc-steps">${stepper(2)}</div>
    <div class="vc-body">
      <div class="vc-main">
        <div class="vc-stats">
          <div class="vc-stat"><span class="ico" style="--c:var(--ok)">${ic('check-circle')}</span><div><b>1 279</b><span>пар сведены автоматически</span></div></div>
          <div class="vc-stat"><span class="ico" style="--c:var(--warn)">${ic('alert-circle')}</span><div><b>6</b><span>мест ждут вашего решения</span></div></div>
          <div class="vc-stat"><span class="ico" style="--c:var(--faint)">${ic('circle')}</span><div><b>46</b><span>реплик без пары — только русский</span></div></div>
        </div>
        <div class="vc-card">
          <div class="row"><span class="chip warn">Место 1 из 6</span><span class="tc muted">00:19:34,9</span><div class="grow"></div><span class="muted">Пропустить ${ic('arrow-right')}</span></div>
          <h4>Персидская реплика накрывает две русские</h4>
          <div class="muted">В реплике #348 две строки: первая звучит вместе с «Привет», вторая — со «Здрасьте». Предлагаю разрезать её по строкам.</div>
          <div class="mini">${timeline({ width: 702, labelW: 56, laneH: 48, linksH: 22, w0: 1172.6, w1: 1178, tracks: ['ru', 'fa'], compactLabels: true })}</div>
          <div class="vc-ba">
            <div class="box"><div class="label" style="margin-bottom:6px">Сейчас</div>${pair(270, '- Привет.<br>- Э-э...', `${esc('سلام')}<br><span class="faint" dir="ltr">#348:</span> ${esc('- سلام')} ${esc('- سلام')}`)}${pair(271, '- Здрасьте.', '<span class="faint">— (продолжение #348)</span>')}</div>
            <div class="box after"><div class="label" style="margin-bottom:6px;color:var(--ok)">После</div>${pair(270, '- Привет.<br>- Э-э...', `${esc('سلام')}<br>${esc('- سلام')}`)}${pair(271, '- Здрасьте.', esc('- سلام'))}</div>
          </div>
          <div class="row" style="gap:10px"><span class="btn primary lg">${ic('scissors')} Разрезать по строкам <span class="kbd" style="background:transparent;color:inherit;border-color:rgba(255,255,255,.4)">Enter</span></span>
            <span class="btn lg">Отдать целиком #270</span><span class="btn ghost lg">${ic('edit')} В редакторе</span></div>
        </div>
        <div class="vc-queue"><span class="label" style="align-self:center">Очередь</span>
          <span class="chip on">${ic('scissors')} 19:34</span><span class="chip">${ic('book')} 19:40</span><span class="chip">${ic('alert')} 19:55</span>
          <span class="chip">${ic('scissors')} 20:00</span><span class="chip">${ic('circle')} 25:41</span><span class="chip">${ic('circle')} 39:12</span>
        </div>
      </div>
      <aside class="vc-side">
        <div class="panel"><div class="row" style="margin-bottom:10px"><b>Так будет на экране</b><div class="grow"></div><span class="btn icon ghost">${icFill('play')}</span></div>
          ${stage({ fa: ['سلام', '- سلام'], ru: ['- Привет.', '- Э-э...'], t: 1174.9 })}
          <div class="row" style="margin-top:10px;gap:6px"><span class="chip on">${state.order === 'fa' ? 'فارسی сверху' : 'Русский сверху'}</span><span class="chip">${LOOKS[state.look][0]}</span></div></div>
        <div class="panel"><b>Подсказки</b>
          <div class="gs-kv" style="margin-top:8px"><span>Принять предложение</span><span class="kbd">Enter</span><span>Следующее / предыдущее место</span><span class="kbd">→ / ←</span><span>Проиграть фрагмент</span><span class="kbd">Пробел</span></div></div>
      </aside>
    </div>
    <div class="vc-foot"><span class="btn ghost lg">${ic('arrow-left')} Синхронизация</span><span class="muted">Шаг 3 из 5</span><span class="btn primary lg">Дальше: проверка ${ic('arrow-right')}</span></div>`;
  }

  function phoneC() {
    return `
    <div class="ph-top">${brand()}<span class="grow"></span><span class="faint">3 / 5</span></div>
    <div style="padding:14px 16px 4px"><div class="label">Шаг 3 · Сведение</div><div class="bar" style="margin-top:8px"><i style="width:58%"></i></div></div>
    <div class="ph-card" style="margin-top:12px;padding:14px">
      <div class="row"><span class="chip warn">Место 1 из 6</span><span class="tc muted" style="font-size:11px">19:34,9</span></div>
      <div style="font-size:17px;font-weight:700;margin:10px 0 6px;line-height:1.25">Персидская реплика накрывает две русские</div>
      <div class="muted" style="font-size:12.5px">Разрезать #348 по строкам: первая — к «Привет», вторая — к «Здрасьте».</div>
    </div>
    <div style="padding:0 12px">${stage({ fa: ['سلام', '- سلام'], ru: ['- Привет.', '- Э-э...'], t: 1174.9 })}</div>
    <div style="padding:14px 12px 18px;display:grid;gap:8px;margin-top:auto">
      <span class="btn primary lg" style="justify-content:center">${ic('scissors')} Разрезать по строкам</span>
      <span class="btn lg" style="justify-content:center">Другой вариант…</span>
      <span class="btn ghost" style="justify-content:center">Пропустить</span>
    </div>`;
  }

  /* =================================================================
     Chosen concept: B workspace + auto alignment + C disputes
     ================================================================= */
  /** Film start as the auto alignment sees it while the translators' ad is still there. */
  const START_ROWS = [
    { ru: 1, s: 20.800, e: 23.848, t: ['(надпись) "Компоже.', 'Полиция моды. Вы арестованы!"'], fa: [[1, 'ارائه اي از تيم ترجمه فارسي سابتايتل'], [null, '::.. WwW.FarsiSubtitle.CoM..::']], st: 'cause' },
    { ru: 2, s: 26.201, e: 29.079, t: ['"Сексуальные мальчики. Смотри на развороте".'], fa: [], note: '↑ продолжение #1', st: 'cause' },
    { ru: 3, s: 35.955, e: 39.556, t: ['"Как улучшить фигуру за 5 дней.', 'Cоветы от Энди Андерсон".'], fa: [[2, 'چگونه توي 5 روز يک بدن بهتر پيدا کنيد']], st: 'ok' },
    { ru: 4, s: 46.508, e: 49.401, t: ['"Тест для влюблённых: любовь, или увлечение".'], fa: [], st: 'none' },
    { ru: 5, s: 51.610, e: 54.257, t: ['"Фэн Шуй в квартире. Энди Андерсон".'], fa: [[3, 'چگونه آپارتمانتون رو فنگ شويي کنيد']], st: 'ok' },
    { ru: 7, s: 64.215, e: 67.812, t: ['- Знали бы Вы, какой был ужас!', 'Поймите, тот свин подрезал меня!'], fa: [[4, 'اگه ميدونستي چي شده ديگه اينکارو نمي کردي'], [5, '...اين پسره داشت جلوم راه ميرفت']], st: 'ok' },
    { ru: 8, s: 68.210, e: 71.601, t: ['А он несся, как ненормальный,', 'километров 100-120...'], fa: [[6, 'اونه که لايق جريمست مطئنم بر مي گرده']], st: 'ok' },
    { ru: 9, s: 72.079, e: 73.540, t: ['Я ехала оттуда, он ехал оттуда...'], fa: [[7, 'يه زن هيچ وقت سنش رو نمي گه']], st: 'ok' },
    { ru: 10, s: 74.163, e: 77.112, t: ['Я ни в чём не виновата!', 'Что я могла сделать в этой ситуации?'], fa: [], st: 'none' },
  ];

  function bcTop() {
    return `<div class="vb-top">
      ${brand()}<div class="sep"></div><div style="font-weight:600">How to Lose a Guy in 10 Days</div>
      <div class="vb-tabs" style="margin-left:12px"><span>Файлы</span><span class="on">Сведение</span><span>Перевод</span><span>Экспорт</span></div>
      <div class="grow"></div>
      <div class="vb-search">${ic('search')} Поиск по тексту и номерам…</div>
      <span class="btn">${ic('download')} Экспорт</span>
    </div>
    <div class="bc-banner">
      <span style="color:var(--ok)">${ic('check-circle')}</span><b>Сведено по ближайшему совпадению</b>
      <span class="chip ok">1 279 пар</span><span class="chip bad">${ic('alert')} 1 причина расхождения</span><span class="chip warn">6 спорных</span><span class="chip">46 без пары</span>
      <div class="grow"></div>
      <span class="btn">${ic('refresh')} Свести всё заново</span>
      <span class="btn primary">Разобрать спорные · 6 ${ic('arrow-right')}</span>
    </div>`;
  }

  function mockBC() {
    const gut = (s) => s === 'ok' ? gutter('ok') : s === 'cause' ? `<span style="color:var(--bad)">${ic('x')}</span>` : '<span class="faint">—</span>';
    const st = (s) => s === 'ok' ? `<span style="color:var(--ok)">${ic('check-circle')}</span>`
      : s === 'cause' ? `<span style="color:var(--bad)">${ic('alert-circle')}</span>` : `<span style="color:var(--faint)">${ic('circle')}</span>`;
    const rows = START_ROWS.map((r) => {
      const fa = r.fa.length
        ? r.fa.map(([id, t]) => `<span class="unit rtl" dir="rtl">${esc(t)}${id ? `<small dir="ltr">#${id}</small>` : ''}</span>`).join('')
        : `<span class="faint">${r.note || 'нет пары — останется только русский'}</span>`;
      const hot = r.st === 'cause' && r.fa.length ? ' style="background:color-mix(in srgb,var(--bad) 9%,transparent)"' : '';
      return `<div class="vb-grid2 vb-r${r.ru === 1 ? ' sel' : ''}"><div class="num">${r.ru}</div><div class="tm">${short(r.s)}<br>${short(r.e)}</div>
        <div>${ruLines(r.t)}</div><div class="gut">${gut(r.st)}</div><div${hot}>${fa}</div><div class="st">${st(r.st)}</div></div>`;
    }).join('');
    const cause = (k, icn, title, note, action) => `<div class="cause"><span style="color:var(--${k})">${ic(icn)}</span><div><b>${title}</b><span class="cause-note">${note}</span></div>${action}</div>`;
    return `${bcTop()}
    <div class="vb-ovwrap"><span class="label">Весь фильм</span>${overview([20, 78])}<span class="tc muted">0:20–1:18</span></div>
    <div class="vb-body">
      <div class="vb-table">
        <div class="vb-grid2 vb-h"><div>№</div><div>Время</div><div>${lang('ru')} Русский · эталон</div><div></div><div>${lang('fa')} فارسی</div><div></div></div>
        ${rows}
        <div class="ctx" style="left:574px;top:74px">
          <div class="it on">${ic('x')} Убрать как лишнюю и свести заново<small>Del</small></div>
          <div class="it">${ic('link')} Совпадает с выбранной русской → свести</div>
          <hr>
          <div class="it">${ic('scissors')} Разрезать по строкам</div>
          <div class="it">${ic('unlink')} Отвязать</div>
          <div class="it">${ic('edit')} Править текст<small>F2</small></div>
        </div>
      </div>
      <aside class="vb-side">
        <h6>Превью · 0:21,0</h6>
        ${stage({ fa: ['ارائه اي از تيم ترجمه فارسي سابتايتل', '::.. WwW.FarsiSubtitle.CoM..::'], ru: ['(надпись) "Компоже.', 'Полиция моды. Вы арестованы!"'], t: 21.0 })}
        <h6 style="margin-top:2px">Причины расхождения</h6>
        <div>
          ${cause('bad', 'alert', 'Лишняя реплика в начале · FA #1', 'реклама переводчиков 0:20–0:30, похожих русских нет', '<span class="btn primary" style="height:26px;font-size:11.5px">Убрать и свести</span>')}
          ${cause('ok', 'check-circle', 'Плавный уход до +1,9 с', 'учтён автоматически', '')}
          ${cause('ok', 'check-circle', 'Скачок −2,25 с · 19:29', 'на смене сцены, учтён', '')}
          ${cause('ok', 'check-circle', 'Скачок −0,86 с · 39:26', 'учтён', '')}
        </div>
        <div class="muted" style="font-size:11.5px">Видите лишнее? Правый клик по реплике → «Убрать как лишнюю и свести заново».</div>
      </aside>
    </div>
    <div class="vb-status"><span style="color:var(--ok)">● 1 279 пар</span><span>○ 46 без пары</span><span style="color:var(--warn)">▲ 6 спорных</span><div class="grow"></div><span>Автосохранение · 15:12</span><span>${ic('keyboard')}</span></div>`;
  }

  function mockDispute() {
    const pair = (id, ru, fa) => `<div class="pair"><span class="mono faint" style="font-size:11px">#${id}</span><div>${ru}</div><div class="rtl" dir="rtl">${fa}</div></div>`;
    const opt = (on, title, sub) => `<div class="opt"><span class="radio${on ? ' on' : ''}"></span><div><b style="font-weight:600">${title}</b>${sub ? `<div class="muted" style="font-size:11.5px">${sub}</div>` : ''}</div></div>`;
    return `${mockB()}
    <div class="bc-overlay"><div class="bc-sheet">
      <div class="bc-sheet-h"><b style="font-size:17px">Спорные места</b><span class="dots">${[0, 1, 2, 3, 4, 5].map((i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</span>
        <span class="muted">1 из 6 — здесь ближайшее совпадение неоднозначно</span><div class="grow"></div><span class="btn ghost">${ic('x')} К таблице</span></div>
      <div class="vc-card" style="box-shadow:none;border:1px solid var(--line);padding:16px 18px;gap:10px">
        <div class="row"><span class="chip warn">${ic('scissors')} Две подходящие реплики</span><span class="tc muted">00:19:34,9</span></div>
        <h4>Персидская реплика подходит сразу к двум русским</h4>
        <div class="muted">#348: первая строка ближе к «Привет» (19:33), вторая — к «Здрасьте» (19:36).</div>
        <div class="mini">${timeline({ width: 558, labelW: 56, laneH: 46, linksH: 22, w0: 1172.6, w1: 1178, tracks: ['ru', 'fa'], compactLabels: true })}</div>
        <div class="vc-ba">
          <div class="box"><div class="label" style="margin-bottom:6px">Сейчас</div>${pair(270, '- Привет.<br>- Э-э...', `${esc('سلام')}<br><span class="faint" dir="ltr">#348:</span> ${esc('- سلام')} ${esc('- سلام')}`)}${pair(271, '- Здрасьте.', '<span class="faint">—</span>')}</div>
          <div class="box after"><div class="label" style="margin-bottom:6px;color:var(--ok)">После</div>${pair(270, '- Привет.<br>- Э-э...', `${esc('سلام')}<br>${esc('- سلام')}`)}${pair(271, '- Здрасьте.', esc('- سلام'))}</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px">
        ${stage({ fa: ['سلام', '- سلام'], ru: ['- Привет.', '- Э-э...'], t: 1174.9 })}
        <div class="panel" style="padding:6px 12px">
          ${opt(true, 'Разрезать по строкам', 'рекомендую: каждая строка к своей реплике')}
          ${opt(false, 'Целиком к #270 «Привет»', '')}
          ${opt(false, 'Целиком к #271 «Здрасьте»', '')}
          <div class="opt"><span class="toggle on"></span><div><b style="font-weight:600">Так же в похожих местах</b><div class="muted" style="font-size:11.5px">ещё 11 таких случаев решатся сами</div></div></div>
        </div>
        <div class="row" style="gap:8px"><span class="btn primary lg grow" style="justify-content:center">${ic('check')} Применить <span class="kbd" style="background:transparent;color:inherit;border-color:rgba(255,255,255,.45)">Enter</span></span><span class="btn lg">Пропустить</span></div>
      </div>
    </div></div>`;
  }

  /** Document-level schematic: an extra cue at the start shifts everything after it. */
  function causeDiagram(after) {
    const W = 560, ruY = 30, faY = 102, h = 26, w = 50, shift = after ? 0 : 58;
    const RUX = [120, 200, 280, 360, 440, 520];
    const id = `hatch-${after ? 'a' : 'b'}`;
    let s = `<defs><pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="#ef4444" fill-opacity=".45"/></pattern></defs>
      <text x="4" y="${ruY + 17}">RU</text><text x="4" y="${faY + 17}">FA</text>`;
    RUX.forEach((x) => { s += `<rect x="${x - w / 2}" y="${ruY}" width="${w}" height="${h}" rx="5" fill="#3b82f6" fill-opacity=".2" stroke="#3b82f6"/>`; });
    s += after
      ? `<rect x="36" y="${faY}" width="50" height="${h}" rx="5" fill="none" stroke="#9ca3af" stroke-dasharray="4 3"/><text x="61" y="${faY + h + 16}" text-anchor="middle">убрана</text>`
      : `<rect x="36" y="${faY}" width="50" height="${h}" rx="5" fill="url(#${id})" stroke="#ef4444"/><text x="61" y="${faY + h + 16}" text-anchor="middle" style="fill:#ef4444">лишняя</text>`;
    RUX.forEach((x, i) => {
      const fx = x + shift + (i % 2 ? 3 : -3);
      if (fx + w / 2 > W) return;
      const c = after ? '#22c55e' : '#ef4444';
      s += `<path d="M${x} ${ruY + h} C ${x} ${ruY + h + 24}, ${fx} ${faY - 24}, ${fx} ${faY}" fill="none" stroke="${c}" stroke-width="2"/>`;
      s += `<rect x="${fx - w / 2}" y="${faY}" width="${w}" height="${h}" rx="5" fill="#f59e0b" fill-opacity=".22" stroke="#f59e0b"/>`;
    });
    if (!after) s += `<path d="M120 ${faY + h + 10} H${120 + shift}" stroke="#ef4444" stroke-width="1.5" marker-end="url(#arr-b)"/><text x="${120 + shift + 8}" y="${faY + h + 14}" style="fill:#ef4444">сдвиг = длительность лишней реплики</text>`;
    return `<svg viewBox="0 0 ${W} 150" role="img" aria-label="${after ? 'После: пары ровные' : 'До: всё съехало'}"><defs><marker id="arr-b" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="#ef4444"/></marker></defs>${s}</svg>`;
  }

  /* =================================================================
     Generic screens (palette follows the chosen variant)
     ================================================================= */
  function shell(active, body, cols) {
    const tabs = ['Файлы', 'Синхронизация', 'Сведение', 'Перевод', 'Проверка', 'Экспорт'];
    return `<div class="gs-top">${brand()}<div class="sep"></div><div style="font-weight:600">How to Lose a Guy in 10 Days</div>
      <div class="seg" style="margin-left:10px">${tabs.map((t) => `<span class="${t === active ? 'on' : ''}">${t}</span>`).join('')}</div>
      <div class="grow"></div><span class="chip ok">${ic('cpu')} Ollama</span><span class="btn primary">${ic('download')} Экспорт</span></div>
      <div class="gs-body" style="grid-template-columns:${cols}">${body}</div>`;
  }

  function screenImport() {
    const row = (name, k, lname, enc, conf, n, dur, role, st) => `<tr>
      <td><div class="row">${ic('file')}<span class="ell" style="max-width:250px">${name}</span></div></td>
      <td><div class="row">${lang(k)}<span>${lname}</span></div></td>
      <td>${enc ? `<div class="row"><span class="field" style="padding:3px 8px">${enc} ${ic('chevron-down')}</span><span class="faint" style="font-size:11px">${conf}</span></div>` : '<span class="faint">—</span>'}</td>
      <td class="tc">${n}</td><td class="tc">${dur}</td><td>${role}</td><td>${st}</td></tr>`;
    const notice = (k, icn, text, actions) => `<div class="row panel" style="padding:10px 12px;gap:10px;border-color:color-mix(in srgb,var(--${k}) 35%,var(--line))">
      <span style="color:var(--${k})">${ic(icn)}</span><div class="grow">${text}</div>${actions}</div>`;
    return shell('Файлы', `
      <div style="display:grid;gap:14px;grid-template-rows:1fr auto auto">
        <div class="gs-drop"><span class="big">${ic('upload')}</span><b style="font-size:15px">Перетащите файлы сюда</b><span class="muted">или выберите на компьютере</span>
          <div class="row" style="flex-wrap:wrap;justify-content:center;gap:6px;margin-top:6px"><span class="chip">SRT</span><span class="chip">VTT</span><span class="chip">ASS / SSA</span><span class="chip">SUB</span><span class="chip">TXT</span><span class="chip">+ видео MP4 / WebM</span></div></div>
        <div class="panel" style="padding:14px"><div class="row" style="margin-bottom:6px"><span style="color:var(--accent)">${ic('sparkles')}</span><b>Нет нужного языка?</b></div>
          <div class="muted" style="font-size:12.5px">Создайте дорожку переводом локальной моделью — например, английскую из русской и персидской.</div>
          <span class="btn soft" style="margin-top:10px">${ic('globe')} Перевести…</span></div>
        <div class="panel" style="padding:14px"><div class="row" style="margin-bottom:6px">${ic('film')}<b>Видео (необязательно)</b></div>
          <div class="ell" style="font-size:12.5px">Kak.Otdelatsya…HELLYWOOD.avi</div>
          <div class="row" style="margin-top:6px"><span class="chip warn">AVI / XviD</span><span class="muted" style="font-size:11.5px">встроенный плеер не откроет</span></div>
          <div class="muted" style="font-size:11.5px;margin-top:6px">Превью будет на нейтральном фоне. Для живого видео подойдёт MP4 или WebM.</div></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div><div class="gs-h">Файлы проекта</div><div class="gs-sub">Язык, кодировка и направление письма определены автоматически — проверьте и поправьте, если нужно.</div></div>
        <div class="panel"><table class="gs-table">
          <tr><th>Файл</th><th>Язык</th><th>Кодировка</th><th>Реплик</th><th>Длит.</th><th>Роль</th><th></th></tr>
          ${row('Kak.Otdelatsya.Ot.Parnya.Za.10.Dney…HELLYWOOD.RUS.srt', 'ru', 'Русский', 'Windows-1251', '99%', '1 332', '1:50:55', `<span class="chip on">★ Эталон времени</span>`, `<span style="color:var(--ok)">${ic('check-circle')}</span>`)}
          ${row('How.To.Lose.A.Guy.In.10.Days…sUN.srt', 'fa', 'فارسی · RTL', 'Windows-1256', '97%', '1 724', '1:51:19', '<span class="chip">Дорожка</span>', `<span style="color:var(--warn)">${ic('alert-circle')}</span>`)}
          ${row('English — будет создан переводом', 'en', 'English', '', '', '—', '—', '<span class="chip">Перевод</span>', `<span style="color:var(--accent)">${ic('sparkles')}</span>`)}
        </table></div>
        ${notice('warn', 'alert', 'В персидском файле 6 рекламных реплик переводчиков (FarsiSubtitle.com, имена, e-mail).', '<span class="btn soft">Убрать</span><span class="btn ghost">Оставить</span>')}
        ${notice('warn', 'type', 'У фарси тире в диалогах стоят в конце строки — так файл подготовлен для плееров без поддержки RTL.', '<span class="btn soft">Исправить</span>')}
        ${notice('ok', 'check-circle', 'Русский выбран эталоном: под его время подгоняются остальные дорожки.', '<span class="btn ghost">Сменить</span>')}
        <div class="grow"></div>
        <div class="row" style="justify-content:flex-end"><span class="btn ghost lg">Отмена</span><span class="btn primary lg">Дальше: синхронизация ${ic('arrow-right')}</span></div>
      </div>`, '300px 1fr');
  }

  function offsetGraph(W = 860, H = 330) {
    const L = 44, R = 14, T = 18, B = 30, pw = W - L - R, ph = H - T - B, y0 = -0.8, y1 = 2.4;
    const X = (t) => L + (t / FILM) * pw, Y = (o) => T + ((y1 - o) / (y1 - y0)) * ph;
    const SEGS = [
      [[20, 0.11], [321, 0.21], [623, 1.11], [926, 1.64], [1165, 1.92]],
      [[1173, -0.33], [1563, 0.14], [1864, 0.48], [2172, 0.82], [2363, 1.12]],
      [[2367, 0.26], [2779, 0.56], [3384, 0.85], [3986, 0.93], [4590, 1.18], [4893, 0.87], [5525, 1.10], [5829, 1.33], [6438, 1.19], [6670, 1.14]],
    ];
    const interp = (seg, t) => {
      for (let i = 1; i < seg.length; i++) if (t <= seg[i][0]) { const [a, b] = [seg[i - 1], seg[i]]; return a[1] + ((t - a[0]) / (b[0] - a[0])) * (b[1] - a[1]); }
      return seg[seg.length - 1][1];
    };
    const r = rng(11);
    let g = '';
    [-0.5, 0, 0.5, 1, 1.5, 2].forEach((o) => {
      g += `<line x1="${L}" x2="${W - R}" y1="${Y(o)}" y2="${Y(o)}" style="stroke:var(--line);stroke-width:${o === 0 ? 1.6 : 1}"/>
        <text x="${L - 8}" y="${Y(o) + 3.5}" text-anchor="end" style="fill:var(--faint);font:10px var(--mono)">${o > 0 ? '+' : ''}${String(o).replace('.', ',')}</text>`;
    });
    for (let t = 0; t <= FILM; t += 900) g += `<text x="${X(t)}" y="${H - 9}" text-anchor="middle" style="fill:var(--faint);font:10px var(--mono)">${Math.floor(t / 3600)}:${pad(Math.floor((t % 3600) / 60))}</text>`;
    let dots = '';
    SEGS.forEach((seg) => {
      const n = Math.round(((seg[seg.length - 1][0] - seg[0][0]) / FILM) * 260);
      for (let i = 0; i < n; i++) {
        const t = seg[0][0] + r() * (seg[seg.length - 1][0] - seg[0][0]);
        const outlier = r() < 0.07;
        const o = interp(seg, t) + (outlier ? (r() < 0.5 ? -1 : 1) * (1 + r()) : (r() + r() + r() - 1.5) * 0.32);
        if (o < y0 || o > y1) continue;
        dots += `<circle cx="${X(t).toFixed(1)}" cy="${Y(o).toFixed(1)}" r="2.1" style="fill:var(--fa);opacity:${outlier ? 0.25 : 0.45}"/>`;
      }
    });
    const lines = SEGS.map((seg) => `<polyline points="${seg.map(([t, o]) => `${X(t).toFixed(1)},${Y(o).toFixed(1)}`).join(' ')}" style="fill:none;stroke:var(--accent);stroke-width:2.6;stroke-linejoin:round"/>`).join('');
    const jump = (t, label) => `<line x1="${X(t)}" x2="${X(t)}" y1="${T}" y2="${T + ph}" style="stroke:var(--warn);stroke-width:1.4;stroke-dasharray:4 4"/>
      <rect x="${X(t) + 6}" y="${T + 2}" width="${label.length * 5.9 + 12}" height="18" rx="5" style="fill:var(--surface);stroke:var(--warn)"/>
      <text x="${X(t) + 12}" y="${T + 15}" style="fill:var(--fg);font:600 10.5px system-ui">${label}</text>`;
    const anchor = (t, o) => `<path d="M${X(t)} ${Y(o) - 7} l7 7 -7 7 -7 -7z" style="fill:var(--surface);stroke:var(--fg);stroke-width:1.6"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${g}${dots}${lines}${jump(1169, '−2,25 с · 19:29')}${jump(2365, '−0,86 с · 39:26')}${anchor(3718, 0.9)}${anchor(5416, 1.1)}</svg>`;
  }

  function screenSync() {
    const seg = (n, range, val, note) => `<div style="padding:9px 0;border-bottom:1px solid var(--line)"><div class="row"><span class="chip on">${n}</span><span class="tc" style="font-size:12px">${range}</span></div>
      <div class="row" style="margin-top:4px"><b class="tc" style="font-size:13px">${val}</b><span class="muted" style="font-size:11.5px">${note}</span></div></div>`;
    return shell('Синхронизация', `
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div class="row"><div><div class="gs-h">Синхронизация: ${lang('fa')} по ${lang('ru')}</div><div class="gs-sub">Найдено автоматически по ритму реплик — без нейросети. Любой участок можно поправить вручную.</div></div></div>
        <div class="row" style="gap:6px"><div class="seg"><span class="on">${ic('wand')} Авто</span><span>Сдвиг</span><span>Растянуть</span><span>Кадры 23,976 ↔ 25</span><span>По опорным точкам</span></div></div>
        <div class="panel" style="padding:12px 14px 6px">
          <div class="row" style="margin-bottom:4px"><b>Сдвиг фарси относительно русского, секунды</b><div class="grow"></div>
            <span class="row muted" style="font-size:11.5px;gap:14px"><span class="row" style="gap:5px"><span class="dot" style="--c:var(--fa)"></span>совпавшие реплики</span>
            <span class="row" style="gap:5px"><span style="width:16px;height:3px;background:var(--accent);border-radius:2px"></span>поправка</span>
            <span class="row" style="gap:5px"><span style="width:14px;border-top:2px dashed var(--warn)"></span>скачок</span>
            <span class="row" style="gap:5px">◇ опорная точка</span></span></div>
          ${offsetGraph()}
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">
          <div class="panel" style="padding:12px 14px"><div class="label">Начала реплик совпадают (±0,3 с)</div><div class="row" style="margin-top:6px"><b class="tc" style="font-size:20px">13%</b>${ic('arrow-right')}<b class="tc" style="font-size:20px;color:var(--ok)">43%</b></div></div>
          <div class="panel" style="padding:12px 14px"><div class="label">Один общий сдвиг дал бы</div><b class="tc" style="font-size:20px;display:block;margin-top:6px">29%</b></div>
          <div class="panel" style="padding:12px 14px"><div class="label">Найдено</div><b style="font-size:20px;display:block;margin-top:6px">3 участка · 2 скачка</b></div>
        </div>
      </div>
      <aside class="panel" style="padding:4px 16px 16px;display:flex;flex-direction:column">
        <div class="panel-h" style="padding:0;margin-bottom:2px">Участки</div>
        ${seg(1, '0:00:20 – 0:19:27', '+0,1 → +1,9 с', 'плавно уходит')}
        ${seg(2, '0:19:33 – 0:39:25', '−0,3 → +1,1 с', 'плавно уходит')}
        ${seg(3, '0:39:27 – 1:51:20', '+0,3 → +1,1 с', 'почти ровно')}
        <div class="panel-h" style="padding:0;margin-top:10px">Опорные точки · вручную</div>
        <div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">◇<span class="tc">1:01:58</span><b class="tc">+0,90 с</b><div class="grow"></div><span class="faint">${ic('x')}</span></div>
        <div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">◇<span class="tc">1:30:16</span><b class="tc">+1,10 с</b><div class="grow"></div><span class="faint">${ic('x')}</span></div>
        <span class="btn soft" style="margin-top:10px">${ic('target')} Точка на текущем кадре</span>
        <div class="grow"></div>
        <div class="row" style="gap:8px;margin-top:12px"><span class="btn ghost lg">Отменить</span><div class="grow"></div><span class="btn primary lg">${ic('check')} Применить</span></div>
      </aside>`, '1fr 300px');
  }

  function screenExport() {
    const look = (k) => `<div class="radio-card${state.look === k ? ' on' : ''}">${stage({ look: k, code: false })}<b>${LOOKS[k][0]}</b></div>`;
    const check = (on, title, sub) => `<div class="row" style="padding:7px 0;align-items:flex-start"><span style="width:16px;height:16px;border-radius:4px;flex:none;margin-top:1px;display:grid;place-items:center;${on ? 'background:var(--accent);color:var(--on-accent)' : 'border:1.5px solid var(--line)'}">${on ? ic('check', 'style="width:12px;height:12px;stroke-width:3"') : ''}</span>
      <div><div style="font-weight:600">${title}</div><div class="muted" style="font-size:11.5px">${sub}</div></div></div>`;
    return shell('Экспорт', `
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div><div class="gs-h">Превью и экспорт</div><div class="gs-sub">Так объединённые субтитры лягут на кадр. Наведите на таймлайн, чтобы проверить любое место.</div></div>
        <div style="background:#000;border-radius:var(--r);padding:12px;display:flex;align-items:center;flex:1;min-height:0"><div style="width:100%">${stage({ t: 1180.9 })}</div></div>
        <div class="row" style="gap:16px">
          <span class="btn icon primary">${icFill('play')}</span><span class="tc" style="font-weight:600">00:19:40,596</span>
          <div class="grow">${overview()}</div>
          <span class="chip ok">${ic('check')} Наложений: 0</span><span class="chip">1 352 реплики</span><span class="chip">46 только RU</span>
        </div>
      </div>
      <aside class="panel" style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;overflow:hidden">
        <div class="label">Вид</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${look('stack')}${look('split')}${look('accent')}</div>
        <div class="row"><span class="label grow">Порядок</span><div class="seg"><span class="${state.order === 'fa' ? 'on' : ''}">فارسی сверху</span><span class="${state.order === 'ru' ? 'on' : ''}">Русский сверху</span></div></div>
        <div class="row"><span class="label grow">Размер текста</span><span class="field tc" style="padding:3px 10px">100%</span><span class="label">Плашка</span><span class="toggle"></span></div>
        <div style="border-top:1px solid var(--line);padding-top:8px">
          <div class="label">Файлы</div>
          ${check(true, 'Объединённый SRT', 'оба языка в одной реплике — для любого плеера')}
          ${check(true, 'ASS', 'каждый язык своим стилем, цветом и местом на экране')}
          ${check(true, 'Раздельные SRT', 'общая сетка времени: у каждой реплики пара')}
          ${check(false, 'WebVTT', 'для веб-плееров')}
        </div>
        <div class="row"><span class="label grow">Кодировка</span><span class="field" style="padding:3px 10px">UTF-8 с BOM ${ic('chevron-down')}</span></div>
        <div class="field" style="font-size:11.5px"><div class="ell">Kak.Otdelatsya…HELLYWOOD.RUS-FA.srt</div><div class="muted">плеер подхватит сам, если положить рядом с видео</div></div>
        <span class="btn primary lg" style="justify-content:center;margin-top:auto">${ic('download')} Скачать 3 файла</span>
      </aside>`, '1fr 380px');
  }

  function screenTranslate() {
    const prov = (n, on) => `<div class="row" style="padding:8px 10px;border-radius:calc(var(--r) - 2px);${on ? 'background:var(--accent-soft);color:var(--accent);font-weight:600' : ''}"><span class="dot" style="--c:${on ? 'var(--ok)' : 'var(--line)'}"></span>${n}</div>`;
    const tgl = (on, t) => `<div class="row" style="padding:6px 0"><span class="toggle${on ? ' on' : ''}"></span><span>${t}</span></div>`;
    const line = (t, src, draft, note, act = true) => `<tr><td class="tc muted" style="white-space:nowrap">${t}</td><td>${src}</td><td>${draft}${note ? `<div style="margin-top:3px">${note}</div>` : ''}</td>
      <td style="white-space:nowrap">${act ? `<span class="btn icon soft">${ic('check')}</span> <span class="btn icon ghost">${ic('edit')}</span> <span class="btn icon ghost">${ic('refresh')}</span>` : ''}</td></tr>`;
    return shell('Перевод', `
      <aside class="panel" style="padding:14px 16px;display:flex;flex-direction:column;gap:8px;overflow:hidden">
        <div class="label">Локальная модель</div>
        <div>${prov('Ollama', true)}${prov('LM Studio')}${prov('llama.cpp server')}${prov('Любой OpenAI-совместимый')}</div>
        <div class="field mono" style="font-size:12px">http://localhost:11434</div>
        <div class="field row" style="font-size:12.5px">qwen2.5:14b-instruct<span class="grow"></span>${ic('chevron-down')}</div>
        <div class="row"><span class="chip ok">${ic('check')} Подключено</span><span class="muted" style="font-size:11.5px">ответ ~38 токенов/с</span></div>
        <div class="row" style="font-size:11.5px;color:var(--muted);align-items:flex-start">${ic('shield')}<span>Работает без интернета: текст субтитров не покидает компьютер.</span></div>
        <div style="border-top:1px solid var(--line);padding-top:8px" class="label">Задание</div>
        <div class="row" style="flex-wrap:wrap;gap:6px"><span class="muted">С</span>${lang('ru')}${lang('fa')}<span class="muted">→ на</span>${lang('en')}<span>English</span></div>
        <div class="seg" style="align-self:flex-start"><span>Недостающие</span><span class="on">Всю дорожку</span><span>Улучшить</span></div>
        ${tgl(true, 'Учитывать соседние реплики (±3)')}${tgl(true, 'Держать длину строки ≤ 42')}${tgl(true, 'Глоссарий имён и названий')}
      </aside>
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div class="row"><div class="grow"><div class="gs-h">Перевод на английский</div><div class="gs-sub">Черновик проверяется построчно: принять, поправить или перевести заново.</div></div>
          <span class="btn ghost">${ic('pause')} Пауза</span><span class="btn primary">${ic('check')} Принять проверенные</span></div>
        <div class="panel" style="padding:12px 14px"><div class="row"><b class="tc">214 / 1 352</b><span class="muted">реплик · осталось ≈ 6 мин</span></div><div class="bar" style="margin-top:8px"><i style="width:16%"></i></div></div>
        <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:12px;min-height:0">
          <div class="panel"><div class="panel-h">${ic('book')} Глоссарий<span class="grow"></span>${ic('plus')}</div>
            <table class="gs-table"><tr><th>Русский</th><th>فارسی</th><th>English</th></tr>
              <tr><td>Энди</td><td class="rtl" dir="rtl">${esc('اندي')}</td><td>Andie</td></tr>
              <tr><td>Бен, Бенжамин</td><td class="rtl" dir="rtl">${esc('بن، بنجامين')}</td><td>Ben, Benjamin</td></tr>
              <tr><td>«Компоже»</td><td class="rtl" dir="rtl">${esc('کامپوژر')}</td><td>Composure</td></tr>
              <tr><td>«Делауэр»</td><td class="rtl" dir="rtl">${esc('دلاور')}</td><td>Delaware</td></tr></table></div>
          <div class="panel"><div class="panel-h">${ic('edit')} Улучшение русского · 2 предложения</div>
            <div style="padding:10px 12px;font-size:12.5px;display:grid;gap:10px">
              <div><span class="tc muted">19:40,6</span> - <span class="diff-del">Эдди</span><span class="diff-add">Энди</span> Андерсон.<div class="muted" style="font-size:11.5px">по глоссарию: в фарси «اندي», в английском «Andie»</div></div>
              <div><span class="tc muted">41:46,2</span> - Ужин <span class="diff-del">в духовке с пяти, в восемь можем садиться</span> <span class="diff-add">через пять минут, а игра — минут через восемь</span>.<div class="muted" style="font-size:11.5px">в фарси: «ужин через 5 минут, игра начнётся примерно через 8»</div></div>
              <div class="row" style="gap:6px"><span class="btn soft">Принять</span><span class="btn ghost">Отклонить</span></div>
            </div></div>
        </div>
        <div class="panel"><table class="gs-table">
          <tr><th>Время</th><th>Исходник (RU)</th><th>Черновик (EN)</th><th></th></tr>
          ${line('19:40,6', '- Эдди Андерсон.<br>- Бенжамин Берри.', '- Andie Anderson.<br>- Benjamin Barry.', '<span class="chip warn">глоссарий: Эдди → Andie</span>')}
          ${line('19:43,1', '- Классно.<br>- Спасибо!', '- Cute.<br>- Thanks!')}
          ${line('19:49,9', '- Ты один?<br>- На данном этапе - да.', '- Are you here alone?<br>- At the moment, yes.')}
        </table></div>
      </div>`, '330px 1fr');
  }

  function screenCheck() {
    const rule = (t, v) => `<div class="gs-rule"><span>${t}</span><span class="field">${v}</span></div>`;
    const tgl = (on, t) => `<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)"><span class="toggle${on ? ' on' : ''}"></span><span>${t}</span></div>`;
    const item = (time, k, prob, before, after) => `<tr><td class="tc muted">${time}</td><td>${lang(k)}</td><td><span class="chip warn">${prob}</span></td>
      <td class="${k === 'fa' ? 'rtl' : ''}" ${k === 'fa' ? 'dir="rtl"' : ''}>${before}</td><td style="color:var(--ok)">${after}</td><td><span class="btn icon soft">${ic('check')}</span></td></tr>`;
    return shell('Проверка', `
      <aside class="panel" style="padding:12px 16px;overflow:hidden">
        <div class="row" style="margin-bottom:6px"><b>Правила</b><div class="grow"></div><div class="seg"><span>Строгие</span><span class="on">Обычные</span><span>Свои</span></div></div>
        ${rule('Символов в строке, не больше', '42')}${rule('Строк в реплике', '2')}${rule('Скорость чтения, симв/с', '17')}
        ${rule('Минимальная длительность, с', '0,8')}${rule('Максимальная длительность, с', '7,0')}${rule('Пауза между репликами, мс', '84')}
        ${tgl(true, 'Исправлять RTL-пунктуацию (фарси, арабский, иврит)')}${tgl(true, 'Убирать рекламу и подписи переводчиков')}${tgl(false, 'Склеивать повторы («Психотерапия!» ×4)')}
      </aside>
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div class="row"><div class="grow"><div class="gs-h">Проверка качества</div><div class="gs-sub">Нарушения правил по всем дорожкам. Автоисправление показывает, что изменится, — ничего не меняется без вашего согласия.</div></div>
          <span class="btn ghost">${ic('columns')} В редакторе</span><span class="btn primary">${ic('wand')} Исправить всё (61)</span></div>
        <div class="row" style="gap:8px;flex-wrap:wrap"><span class="chip on">Все · 61</span><span class="chip">Быстрое чтение · 23</span><span class="chip">Длинные строки · 18</span><span class="chip">Короткие · 9</span><span class="chip">Много строк · 11</span><span class="chip ok">${ic('check')} Наложений нет</span></div>
        <div class="panel"><table class="gs-table">
          <tr><th>Время</th><th></th><th>Проблема</th><th>Сейчас</th><th>Станет</th><th></th></tr>
          ${item('19:55,8', 'ru', '21 симв/с', '- Ты - псих?<br>- Иногда. Интересует?', 'конец 20:00,9 (+0,3 с) → 17 симв/с')}
          ${item('1:02:19', 'ru', '3 строки', 'Поесть? Давай доиграем…<br>Ну-ка, по доллару…<br>- Играем в холдем.', '3-я строка — отдельной репликой')}
          ${item('19:33,1', 'fa', 'RTL: тире в конце', esc('سلام -'), `<span class="rtl" dir="rtl">${esc('- سلام')}</span> <span class="muted">тире в начале (справа)</span>`)}
          ${item('33:15,4', 'fa', '5 строк', esc('بازوهات رو به کار بگير…'), 'сжать до 2 строк')}
          ${item('46:12,2', 'ru', '62 символа', '(ТВ): - Разворот Джексона… Джексон бросает… И матч окончен.', 'перенос по смыслу на 2 строки')}
        </table></div>
      </div>`, '360px 1fr');
  }

  /* =================================================================
     Rendering & interactions
     ================================================================= */
  const MOCKS = {
    'bc-main': { group: 'b', v: () => 'b', build: mockBC },
    'bc-dispute': { group: 'b', v: () => 'b', build: mockDispute },
    'a-main': { group: 'a', v: () => 'a', build: mockA },
    'a-phone': { group: 'a', v: () => 'a', build: phoneA },
    'b-main': { group: 'b', v: () => 'b', build: mockB },
    'b-phone': { group: 'b', v: () => 'b', build: phoneB },
    'c-main': { group: 'c', v: () => 'c', build: mockC },
    'c-phone': { group: 'c', v: () => 'c', build: phoneC },
    's-import': { group: 'screens', v: screensV, build: screenImport },
    's-sync': { group: 'screens', v: screensV, build: screenSync },
    's-export': { group: 'screens', v: screensV, build: screenExport },
    's-translate': { group: 'screens', v: screensV, build: screenTranslate },
    's-check': { group: 'screens', v: screensV, build: screenCheck },
  };

  const appAttrs = (v, t, extraStyle = '') => {
    const style = [state.accent ? `--accent:${state.accent}` : '', extraStyle].filter(Boolean).join(';');
    return `class="app${state.density === 'compact' ? ' compact' : ''}" data-v="${v}" data-t="${t}"${style ? ` style="${style}"` : ''}`;
  };

  function renderMocks() {
    document.querySelectorAll('[data-mock]').forEach((el) => {
      const m = MOCKS[el.dataset.mock];
      if (!m) return;
      const v = m.v();
      el.innerHTML = `<div ${appAttrs(v, themeFor(m.group, v))}>${m.build()}</div>`;
    });
    // Mini stages in the "look" cards follow the chosen variant's palette.
    document.querySelectorAll('[data-look-preview]').forEach((el) => {
      const v = state.variant;
      el.innerHTML = `<div ${appAttrs(v, themeFor(v, v), 'display:block;background:transparent')}>${stage({ look: el.dataset.lookPreview, code: false })}</div>`;
    });
    fit();
  }

  function fit() {
    document.querySelectorAll('.mock').forEach((m) => {
      const mw = parseFloat(m.style.getPropertyValue('--mw')), mh = parseFloat(m.style.getPropertyValue('--mh'));
      const s = Math.min(m.clientWidth / mw, m.clientHeight / mh);
      if (s > 0) m.style.setProperty('--s', s.toFixed(4));
    });
  }

  function pressed(sel, isOn) {
    document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(isOn(b))));
  }

  function renderControls() {
    pressed('[data-pick-variant]', (b) => b.dataset.pickVariant === state.variant);
    pressed('[data-theme-group]', (b) => themeFor(b.dataset.themeGroup, b.dataset.themeGroup === 'screens' ? screensV() : b.dataset.themeGroup) === b.dataset.themeValue);
    pressed('[data-screens-v]', (b) => b.dataset.screensV === screensV());
    pressed('[data-accent]', (b) => b.dataset.accent === state.accent);
    pressed('[data-theme-choice]', (b) => b.dataset.themeChoice === state.theme);
    pressed('[data-density]', (b) => b.dataset.density === state.density);
    pressed('[data-look]', (b) => b.dataset.look === state.look);
    pressed('[data-order]', (b) => b.dataset.order === state.order);
    pressed('[data-font]', (b) => b.dataset.font === state.font);
    const accentName = (ACCENTS.find(([c]) => c === state.accent) || ACCENTS[0])[1];
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('sum-variant', VARIANTS[state.variant]);
    set('sum-theme', THEMES[state.theme]);
    set('sum-accent', accentName);
    set('sum-density', state.density === 'compact' ? 'Компактная' : 'Обычная');
    set('sum-look', `${LOOKS[state.look][0]}, ${state.order === 'fa' ? 'фарси сверху' : 'русский сверху'}`);
    set('sum-font', FONTS[state.font]);
    const note = document.getElementById('note');
    if (note && note.value !== state.note) note.value = state.note;
  }

  function summaryText() {
    const accentName = (ACCENTS.find(([c]) => c === state.accent) || ACCENTS[0])[1];
    return [
      'Выбор дизайна — SubConstructor',
      '- Концепция: B — основной экран, C — спорные места, «Свести всё» по ближайшему совпадению',
      `- Палитра и раскладка: ${VARIANTS[state.variant]}`,
      `- Тема по умолчанию: ${THEMES[state.theme]}`,
      `- Акцентный цвет: ${accentName}${state.accent ? ` (${state.accent})` : ''}`,
      `- Плотность: ${state.density === 'compact' ? 'компактная' : 'обычная'}`,
      `- Объединённые субтитры: ${LOOKS[state.look][0].toLowerCase()}, ${state.order === 'fa' ? 'фарси сверху' : 'русский сверху'}`,
      `- Шрифты: ${FONTS[state.font]}`,
      state.note.trim() ? `Комментарий: ${state.note.trim()}` : '',
    ].filter(Boolean).join('\n');
  }

  function update({ mocks = true } = {}) {
    save();
    if (mocks) renderMocks();
    renderControls();
  }

  function bind() {
    document.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      if (d.pickVariant) { state.variant = d.pickVariant; update(); }
      else if (d.themeGroup) { themeOverride[d.themeGroup] = d.themeValue; update(); }
      else if (d.screensV) { state.screensV = d.screensV === state.variant ? null : d.screensV; update(); }
      else if (d.accent !== undefined && b.classList.contains('swatch')) { state.accent = d.accent; update(); }
      else if (d.themeChoice) { state.theme = d.themeChoice; Object.keys(themeOverride).forEach((k) => delete themeOverride[k]); update(); }
      else if (d.density) { state.density = d.density; update(); }
      else if (d.look) { state.look = d.look; update(); }
      else if (d.order) { state.order = d.order; update(); }
      else if (d.font) { state.font = d.font; update({ mocks: false }); }
      else if (d.tab) {
        document.querySelectorAll('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === b)));
        document.querySelectorAll('.screen-panel').forEach((p) => { p.hidden = p.id !== d.tab; });
        fit();
      } else if (b.id === 'copy') copySummary();
      else if (b.id === 'doc-theme') toggleDocTheme();
    });
    const note = document.getElementById('note');
    if (note) note.addEventListener('input', () => { state.note = note.value; save(); });
    if ('ResizeObserver' in window) new ResizeObserver(fit).observe(document.body);
    window.addEventListener('resize', fit);
  }

  async function copySummary() {
    const text = summaryText();
    const done = () => { const m = document.getElementById('copied'); if (m) { m.classList.add('show'); setTimeout(() => m.classList.remove('show'), 1800); } };
    try { await navigator.clipboard.writeText(text); done(); return; } catch { /* fall back below */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch { /* nothing else to try */ }
    ta.remove();
  }

  function toggleDocTheme() {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem(STORE + ':doc-theme', root.dataset.theme); } catch { /* ignore */ }
  }

  /* Static pieces of the document built from data */
  function renderStatic() {
    const sw = document.getElementById('accent-swatches');
    if (sw) sw.innerHTML = ACCENTS.map(([c, name, bg]) => `<button type="button" class="swatch" data-accent="${c}"><i style="background:${bg}"></i>${name}</button>`).join('');
    document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = `<svg class="i" aria-hidden="true"><use href="#i-${el.dataset.icon}"/></svg>`; });
    document.querySelectorAll('[data-diagram]').forEach((el) => { el.innerHTML = causeDiagram(el.dataset.diagram === 'after'); });
  }

  document.body.insertAdjacentHTML('afterbegin', sprite());
  try { const t = localStorage.getItem(STORE + ':doc-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* ignore */ }
  renderStatic();
  bind();
  update();
})();
