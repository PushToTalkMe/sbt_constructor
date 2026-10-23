import './style.css';
import { SECTIONS, FIELDS } from './data/caprini.js';
import { calcScore } from './score.js';
import { t, has, getLang, setLang, applyI18n, ptsWord, locale } from './i18n.js';
import { icon, hydrateIcons } from './icons.js';
import { loadDraft, saveDraft, clearDraft, loadTheme, saveTheme } from './storage.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fieldById = Object.fromEntries(FIELDS.map((f) => [f.id, f]));

// Android app (Tauri WebView) has no print dialog.
const isAndroidApp = '__TAURI_INTERNALS__' in window && /Android/i.test(navigator.userAgent);
document.documentElement.classList.toggle('android-app', isAndroidApp);

let values = migrateDraft(loadDraft());

/** Drafts saved by earlier versions: the medical profile is gone, surgery >2 h became its own option. */
function migrateDraft(v) {
  if (v.profile === 'medical') v.profile = 'surgical';
  if (v.long && v.surgery === 'major') v.surgery = 'majorLong';
  delete v.long;
  if (v.fracture && v.trauma) delete v.trauma;
  return v;
}
let score = calcScore(values);

/* ============ Form rendering ============ */

// Keys whose interpretation also carries the document's "Other risk factors" group note.
const OTHER_KEYS = new Set([...FIELDS.filter((f) => f.other).map((f) => `f.${f.id}`), 'o.bmi.b40', 'f.long']);

// Options made of several document factors: their interpretation lists each factor under its own title.
const COMPOSITE_INFO = {
  'f.bmi': ['o.bmi.b25', 'o.bmi.b40'],
  'o.surgery.majorLong': ['o.surgery.major', 'f.long'],
};

const infoTitle = (base) => t(has(`${base}.full`) ? `${base}.full` : base);

/** Interpretation for a text key base (f.<id> or o.<id>.<value>) as [{ title?, text }] blocks, all from the docs. */
function infoBlocks(base) {
  if (COMPOSITE_INFO[base]) {
    return COMPOSITE_INFO[base].flatMap((part) => infoBlocks(part).map((b, i) => (i ? b : { title: infoTitle(part), ...b })));
  }
  const blocks = has(`${base}.i`) ? [{ text: t(`${base}.i`) }] : [];
  if (OTHER_KEYS.has(base)) blocks.push({ title: t('doc.other'), text: t('doc.other.i') });
  return blocks;
}

// Interpretation button; rendered only when the documentation has an interpretation for the key.
const infoBtn = (base, pts) =>
  infoBlocks(base).length
    ? `<button type="button" class="info-btn" data-info="${base}" data-pts="${esc(pts)}" aria-label="${esc(t('common.more'))}: ${esc(infoTitle(base))}">${icon('info', 19)}</button>`
    : '';

const desc = (key, hint) => (has(key) ? `<span class="desc${hint ? ' hint' : ''}">${esc(t(key))}</span>` : '');

const optRange = (f) => {
  const pts = f.options.map((o) => o.pts || 0);
  return `${Math.min(...pts)}–${Math.max(...pts)}`;
};

function renderSeg(f) {
  // Long labels get a short form; the selected option widens and shows the full word.
  const compact = f.options.some((o) => has(`o.${f.id}.${o.v}.short`));
  const opts = f.options
    .map((o) => {
      const pts = f.score === false ? '' : `<small>${o.pts ? `+${o.pts}` : '0'}</small>`;
      const full = esc(t(`o.${f.id}.${o.v}`));
      const text = compact ? `<b class="seg-full">${full}</b><b class="seg-short" aria-hidden="true">${esc(t(`o.${f.id}.${o.v}.short`))}</b>` : full;
      return `<label class="seg-opt">
        <input type="radio" name="${f.id}" value="${o.v}" ${values[f.id] === o.v ? 'checked' : ''} ${compact ? `aria-label="${full}"` : ''} />
        <span>${text}${pts}</span>
      </label>`;
    })
    .join('');
  return `<div class="field-label"><span id="lbl-${f.id}">${esc(t(`f.${f.id}`))}</span>${f.score === false ? '' : infoBtn(`f.${f.id}`, optRange(f))}</div>
    <div class="seg${compact ? ' seg-compact' : ''}" role="radiogroup" aria-labelledby="lbl-${f.id}">${opts}</div>`;
}

function renderBmi(f) {
  return `${renderSeg(f)}
    <div class="bmi-calc">
      <label class="num"><span>${esc(t('bmi.height'))}</span>
        <input type="number" inputmode="decimal" min="50" max="250" step="1" data-bmi="bmiH" value="${esc(values.bmiH ?? '')}" placeholder="170" />
      </label>
      <label class="num"><span>${esc(t('bmi.weight'))}</span>
        <input type="number" inputmode="decimal" min="10" max="400" step="0.1" data-bmi="bmiW" value="${esc(values.bmiW ?? '')}" placeholder="70" />
      </label>
      <output class="bmi-out" id="bmi-out"></output>
    </div>`;
}

function renderChoice(f) {
  const rows = f.options
    .map((o) => {
      const base = `o.${f.id}.${o.v}`;
      const pts = o.pts ? `+${o.pts}` : '0';
      return `<div class="item">
        <label class="row opt-row">
          <input type="radio" class="vh" name="${f.id}" value="${o.v}" ${values[f.id] === o.v ? 'checked' : ''} />
          <span class="mark radio" aria-hidden="true"></span>
          <span class="txt"><span class="lbl">${esc(t(base))}</span>${desc(`${base}.d`, o.hint)}</span>
          <span class="pts">${pts}</span>
        </label>${infoBtn(base, pts)}
      </div>`;
    })
    .join('');
  return `<div class="field-label pad"><span id="lbl-${f.id}">${esc(t(`f.${f.id}`))}</span></div>
    <div class="rows" role="radiogroup" aria-labelledby="lbl-${f.id}">${rows}</div>`;
}

function renderCheck(f) {
  return `<div class="item${f.nested ? ' nested' : ''}">
    <label class="row">
      <input type="checkbox" class="vh" data-check="${f.id}" ${values[f.id] ? 'checked' : ''} />
      <span class="mark box" aria-hidden="true">${icon('check', 15)}</span>
      <span class="txt"><span class="lbl">${esc(t(`f.${f.id}`))}</span>${desc(`f.${f.id}.d`)}</span>
      <span class="pts">+${f.pts}</span>
    </label>${infoBtn(f.infoBase || `f.${f.id}`, `+${f.pts}`)}
  </div>`;
}

function renderCount(f) {
  const n = Number(values[f.id]) || 0;
  return `<div class="item count${n ? ' on' : ''}" data-count="${f.id}">
    <div class="row">
      <span class="txt"><span class="lbl" id="lbl-${f.id}">${esc(t(`f.${f.id}`))}</span>${desc(`f.${f.id}.d`)}
        <span class="pts pts-inline">${esc(t('pts.each', { n: f.pts }))}</span></span>
      <span class="stepper" role="group" aria-labelledby="lbl-${f.id}">
        <button type="button" data-step="-1" aria-label="${esc(t('common.minus'))}" ${n === 0 ? 'disabled' : ''}>${icon('minus', 18)}</button>
        <output aria-live="polite">${n}</output>
        <button type="button" data-step="1" aria-label="${esc(t('common.plus'))}" ${n >= f.max ? 'disabled' : ''}>${icon('plus', 18)}</button>
      </span>
    </div>${infoBtn(`f.${f.id}`, t('pts.each', { n: f.pts }))}
  </div>`;
}

const renderers = { seg: renderSeg, bmi: renderBmi, choice: renderChoice, check: renderCheck, count: renderCount };

function renderField(f) {
  const cls = f.type === 'seg' || f.type === 'bmi' ? 'field field-seg' : 'field';
  return `<div class="${cls}" data-field="${f.id}">${renderers[f.type](f)}</div>`;
}

function renderForm() {
  $('#form').innerHTML = SECTIONS.map(
    (s) => `<section class="card" id="sec-${s.id}" data-section="${s.id}" aria-labelledby="h-${s.id}">
      <header class="card-head">
        <span class="card-ico">${icon(s.icon, 19)}</span>
        <div class="card-title">
          <h2 id="h-${s.id}">${esc(t(`sec.${s.id}.title`))}</h2>
          <p>${esc(t(`sec.${s.id}.sub`))}</p>
        </div>
        <span class="card-pts" data-sec-pts></span>
      </header>
      <div class="card-body">${s.fields.map(renderField).join('')}</div>
    </section>`,
  ).join('');

  $('#sec-nav').innerHTML = SECTIONS.map(
    (s) => `<a href="#sec-${s.id}" class="chip" data-nav="${s.id}">${esc(t(`sec.${s.id}.title`))}<span class="chip-n"></span></a>`,
  ).join('');
}

/* ============ Update cycle ============ */

function update() {
  score = calcScore(values);

  for (const s of SECTIONS) {
    const shown = !s.showIf || s.showIf(values);
    $(`#sec-${s.id}`).hidden = !shown;
    $(`[data-nav="${s.id}"]`).hidden = !shown;
    for (const f of s.fields) {
      if (f.showIf) $(`[data-field="${f.id}"]`).hidden = !f.showIf(values);
    }
    const pts = score.items.filter((i) => i.section === s.id).reduce((a, i) => a + i.pts, 0);
    const badge = $(`#sec-${s.id} [data-sec-pts]`);
    badge.textContent = `+${pts}`;
    badge.classList.toggle('on', pts > 0);
    $(`[data-nav="${s.id}"] .chip-n`).textContent = pts ? `+${pts}` : '';
  }

  for (const el of document.querySelectorAll('[data-count]')) {
    const f = fieldById[el.dataset.count];
    const n = Number(values[f.id]) || 0;
    el.classList.toggle('on', n > 0);
    el.querySelector('output').textContent = n;
    el.querySelector('[data-step="-1"]').disabled = n === 0;
    el.querySelector('[data-step="1"]').disabled = n >= f.max;
  }

  updateBmiOut();
  renderResult();
  saveDraft(values);
}

// The document's wording for a scored item.
function factorLabel(item) {
  if (item.option) return infoTitle(`o.${item.id}.${item.option}`);
  const base = t(`f.${item.id}`);
  return item.n > 1 ? `${base} ×${item.n}` : base;
}

// Text key base whose interpretation applies to a scored item, or null when the document gives none.
function factorInfoBase(item) {
  const base = item.option ? `o.${item.id}.${item.option}` : fieldById[item.id]?.infoBase || `f.${item.id}`;
  return infoBlocks(base).length ? base : null;
}

// The risk group's name as written in the document (e.g. "Высокий риск").
const groupName = (group) => t(`${group.key}.name`);

/** A group's recommendation lines from the document; lines starting with "- " are shown as a list. */
function linesHtml(keys) {
  let html = '';
  let inList = false;
  for (const key of keys) {
    const text = t(key);
    const item = text.startsWith('- ');
    if (item !== inList) html += item ? '<ul class="dash-list">' : '</ul>';
    inList = item;
    html += item ? `<li>${esc(text)}</li>` : `<p>${esc(text)}</p>`;
  }
  return inList ? `${html}</ul>` : html;
}

function conclusionHtml() {
  const { group } = score;
  const k = group.key;
  const lines = Array.from({ length: group.lines }, (_, i) => `${k}.${i + 1}`);
  // The BMI >40 block applies to this patient when BMI >40 is selected; it is shown either way.
  const bmi = group.bmi
    ? `<div class="sub-block${values.bmi === 'b40' ? ' applies' : ''}"><p><b>${esc(t(`${k}.bmi`))}</b></p><p>${esc(t(`${k}.bmi.1`))}</p></div>`
    : '';
  const note = group.note ? `<p class="doc-note">${esc(t(`${k}.note`))}</p>` : '';
  const title = score.profile === 'surgical' ? `<p class="doc-title">${esc(t('s.title'))}</p>` : '';
  return `${title}<p class="range">${esc(t(`${k}.range`))} — <b>${esc(groupName(group))}</b></p>${linesHtml(lines)}${note}${bmi}`;
}

function renderResult() {
  const { total, items, warnings, group, notes, profile } = score;
  const word = ptsWord(total);
  // Plastic / reconstructive patients get the risk group straight away, without the score.
  const plastic = profile === 'plastic';

  document.body.dataset.level = group.level;
  document.body.classList.toggle('no-score', plastic);
  $('#r-caption').textContent = t(plastic ? 'result.captionPlastic' : 'result.caption');
  $('#r-total').textContent = total;
  $('#r-pts').textContent = word;
  $('#r-group').textContent = groupName(group);

  $('#r-warnings').innerHTML = warnings.map((w) => `<li>${icon('alert', 16)}<span>${esc(t(w))}</span></li>`).join('');

  $('#r-conclusion').innerHTML = conclusionHtml();
  $('#r-notes-block').hidden = notes.length === 0;
  $('#r-notes').innerHTML = notes.map((n) => `<p>${esc(t(n))}</p>`).join('');

  $('#r-factors').innerHTML = items.length
    ? items
        .map((i) => {
          const base = factorInfoBase(i);
          const label = `<span>${esc(factorLabel(i))}</span><span class="pts on">+${i.pts}</span>`;
          return base
            ? `<li><button type="button" class="factor-btn" data-info="${base}" data-pts="+${i.pts}">${label}${icon('info', 16, 'factor-info')}</button></li>`
            : `<li><div class="factor-row">${label}</div></li>`;
        })
        .join('')
    : `<li class="empty">${esc(t('result.noFactors'))}</li>`;

  $('#bb-num').innerHTML = plastic ? icon('shield', 24) : String(total);
  $('#bb-cat').textContent = groupName(group);
  $('#bb-sub').textContent = t('bar.factors', { n: items.length });
}

function updateBmiOut() {
  const out = $('#bmi-out');
  const bmi = calcBmi(values.bmiH, values.bmiW);
  out.textContent = bmi ? t('bmi.value', { v: bmi.toLocaleString(locale(), { maximumFractionDigits: 1 }) }) : '';
}

function calcBmi(h, w) {
  h = Number(h);
  w = Number(w);
  if (!(h >= 50 && h <= 250 && w >= 10 && w <= 400)) return null;
  return Math.round((w / (h / 100) ** 2) * 10) / 10;
}

/* ============ Events ============ */

function setRadio(name, value) {
  if (value === undefined) delete values[name];
  else values[name] = value;
  for (const input of document.querySelectorAll(`input[type="radio"][name="${name}"]`)) input.checked = input.value === value;
}

const form = $('#form');

// Radios: a second tap on the selected option clears it (useful for undoing a mis-tap).
// The state is captured on pointerdown, because by the time `click` fires the browser has already checked it.
let tapOnSelected = null;
form.addEventListener('pointerdown', (e) => {
  const input = e.target.closest('label')?.querySelector('input[type="radio"]');
  tapOnSelected = input && !fieldById[input.name]?.required && values[input.name] === input.value ? input : null;
});

form.addEventListener('click', (e) => {
  const input = e.target.closest('input[type="radio"]');
  if (input) {
    setRadio(input.name, tapOnSelected === input ? undefined : input.value);
    tapOnSelected = null;
    update();
    return;
  }

  const step = e.target.closest('[data-step]');
  if (step) {
    const id = step.closest('[data-count]').dataset.count;
    const f = fieldById[id];
    values[id] = Math.min(f.max, Math.max(0, (Number(values[id]) || 0) + Number(step.dataset.step)));
    update();
  }
});

form.addEventListener('change', (e) => {
  const input = e.target;
  if (input.dataset.check) {
    const f = fieldById[input.dataset.check];
    values[f.id] = input.checked;
    // Mutually exclusive factors (fracture vs multiple trauma): ticking one clears the other.
    if (input.checked && f.excludes && values[f.excludes]) {
      values[f.excludes] = false;
      form.querySelector(`[data-check="${f.excludes}"]`).checked = false;
    }
    update();
  }
});

form.addEventListener('input', (e) => {
  const key = e.target.dataset.bmi;
  if (!key) return;
  values[key] = e.target.value;
  const bmi = calcBmi(values.bmiH, values.bmiW);
  if (bmi) setRadio('bmi', bmi > 40 ? 'b40' : bmi > 25 ? 'b25' : 'b0');
  update();
});

// Interpretation sheet — from the form and from the result's factor list.
document.addEventListener('click', (e) => {
  const info = e.target.closest('[data-info]');
  if (info) openInfo(info.dataset.info, info.dataset.pts);
});

/* ============ Section nav ============ */

$('#sec-nav').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-nav]');
  if (!chip) return;
  e.preventDefault();
  $(`#sec-${chip.dataset.nav}`).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});

// Highlight the chip of the section currently in view.
const io = new IntersectionObserver(
  (entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const id = en.target.dataset.section;
      for (const c of document.querySelectorAll('[data-nav]')) c.classList.toggle('active', c.dataset.nav === id);
      const chip = $(`[data-nav="${id}"]`);
      const nav = $('#sec-nav');
      nav.scrollTo({ left: chip.offsetLeft - nav.clientWidth / 2 + chip.clientWidth / 2, behavior: 'smooth' });
    }
  },
  { rootMargin: '-30% 0px -65% 0px' },
);
const observeSections = () => {
  io.disconnect();
  for (const s of document.querySelectorAll('[data-section]')) io.observe(s);
};

/* ============ Result view (mobile) ============ */

const isResultView = () => location.hash === '#result';
let savedScroll = 0;

function syncView() {
  const show = isResultView();
  const was = document.body.classList.contains('show-result');
  document.body.classList.toggle('show-result', show);
  if (show !== was) window.scrollTo(0, show ? 0 : savedScroll);
}

$('#bb-open').addEventListener('click', () => {
  savedScroll = window.scrollY;
  location.hash = 'result';
});
const backToForm = () => (isResultView() ? history.back() : null);
$('#result-back').addEventListener('click', backToForm);
$('#edit-btn').addEventListener('click', backToForm);
window.addEventListener('hashchange', syncView);

/* ============ Info sheet ============ */

const dialog = $('#info-dialog');
function openInfo(base, pts) {
  $('#info-title').textContent = infoTitle(base);
  $('#info-pts').textContent = pts || '';
  $('#info-pts').hidden = !pts;
  $('#info-text').innerHTML = infoBlocks(base)
    .map((b) => `<section>${b.title ? `<h3>${esc(b.title)}</h3>` : ''}<p>${esc(b.text)}</p></section>`)
    .join('');
  lockScroll(true);
  dialog.showModal();
  dialog.querySelector('.sheet-body').scrollTop = 0;
}
// The page behind a sheet must not scroll (touch scrolling passes through <dialog> on mobile).
function lockScroll(on) {
  document.documentElement.classList.toggle('scroll-locked', on);
}
dialog.addEventListener('close', () => lockScroll(false));
$('#info-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close();
});

/* ============ Actions ============ */

function summaryText() {
  const { total, items, profile, group, notes } = score;
  // Same conclusion text as on screen, flattened to lines.
  const tmp = document.createElement('div');
  tmp.innerHTML = conclusionHtml();
  const conclusion = [...tmp.querySelectorAll('p, li')].map((el) => el.textContent);
  return [
    t('summary.title'),
    t('summary.profile', { p: t(`o.profile.${profile}`) }),
    ...(profile === 'plastic' ? [] : [t('summary.score', { n: `${total} ${ptsWord(total)}` })]),
    t('summary.group', { g: groupName(group) }),
    '',
    t('summary.factors') + (items.length ? '' : ` ${t('summary.none')}`),
    ...items.map((i) => `• ${factorLabel(i)} (+${i.pts})`),
    '',
    t('summary.conclusion'),
    ...conclusion,
    ...notes.map((n) => t(n)),
    '',
    t('summary.date', { date: new Date().toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) }),
  ].join('\n');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    return ok;
  }
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

$('#copy-btn').addEventListener('click', async () => {
  toast(t((await copyText(summaryText())) ? 'result.copied' : 'result.copyFailed'));
});
$('#print-btn').addEventListener('click', () => window.print());

$('#reset-btn').addEventListener('click', () => {
  if (!confirm(t('reset.confirm'))) return;
  values = {};
  clearDraft();
  renderAll();
  if (isResultView()) history.back();
  savedScroll = 0;
  window.scrollTo(0, 0);
});

/* ============ Language & theme ============ */

function syncLangButtons() {
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === getLang()));
}
$('.lang-switch').addEventListener('click', (e) => {
  const b = e.target.closest('[data-lang]');
  if (!b || b.dataset.lang === getLang()) return;
  setLang(b.dataset.lang);
  renderAll();
});

const darkMq = matchMedia('(prefers-color-scheme: dark)');
const effectiveTheme = () => document.documentElement.dataset.theme || (darkMq.matches ? 'dark' : 'light');
function syncThemeButton() {
  $('#theme-btn').innerHTML = icon(effectiveTheme() === 'dark' ? 'sun' : 'moon', 19);
}
$('#theme-btn').addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  // Back to "follow the system" when the choice matches it.
  const matchesSystem = (next === 'dark') === darkMq.matches;
  if (matchesSystem) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  saveTheme(matchesSystem ? null : next);
  syncThemeButton();
});
darkMq.addEventListener('change', syncThemeButton);

/* ============ Boot ============ */

function renderAll() {
  values.profile ??= 'surgical';
  renderForm();
  applyI18n();
  syncLangButtons();
  observeSections();
  update();
}

if (!loadTheme()) delete document.documentElement.dataset.theme;
hydrateIcons();
syncThemeButton();
renderAll();
syncView();
