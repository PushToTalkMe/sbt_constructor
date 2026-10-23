// UI localization: English, Русский.
// Static markup uses data-i18n / data-i18n-aria / data-i18n-title; code uses t('key', { param }).
// Medical texts (risk factors, interpretations, conclusions) are not written here: they come verbatim
// from the project documentation — data/doc-ru.js (generated from docs/*.odt) and its translation data/doc-en.js.
import docRu from './data/doc-ru.js';
import docEn from './data/doc-en.js';

export const LANGUAGES = {
  en: { label: 'EN', name: 'English', locale: 'en-US' },
  ru: { label: 'RU', name: 'Русский', locale: 'ru-RU' },
};
const STORAGE_KEY = 'caprini.lang';

const ui = {
  en: {
    'app.title': 'Caprini Score',
    'app.sub': 'VTE risk assessment · 2013',
    'lang.label': 'Language',
    'theme.toggle': 'Toggle theme',
    'reset': 'New patient',
    'reset.confirm': 'Clear all answers and start a new assessment?',
    'nav.label': 'Sections',
    'common.close': 'Close',
    'common.minus': 'Decrease',
    'common.plus': 'Increase',
    'common.more': 'Interpretation',
    'pts.each': '+{n} each',

    'sec.patient.title': 'Patient',
    'sec.patient.sub': 'Profile, sex, age and body mass index',
    'sec.surgery.title': 'Surgery',
    'sec.surgery.sub': 'Planned and within the past month',
    'sec.mobility.title': 'Mobility & devices',
    'sec.mobility.sub': 'Now or within the past month',
    'sec.medical.title': 'Medical history',
    'sec.medical.sub': 'Now or within the past month',
    'sec.oncology.title': 'Oncology',
    'sec.oncology.sub': 'Now or in the past',
    'sec.thrombosis.title': 'Thrombosis',
    'sec.thrombosis.sub': 'Personal and family history',
    'sec.acute.title': 'Trauma & acute events',
    'sec.acute.sub': 'Now or within the past month',
    'sec.women.title': 'Women only',
    'sec.women.sub': 'Hormones, pregnancy and obstetric history',

    'f.profile': 'Patient profile',
    'o.profile.surgical': 'Surgical',
    'o.profile.plastic': 'Plastic',
    'f.sex': 'Sex',
    'o.sex.m': 'Male',
    'o.sex.f': 'Female',
    'f.age': 'Age, years',
    'o.age.a40': '≤40',
    'o.age.a41': '41–60',
    'o.age.a61': '61–74',
    'o.age.a75': '≥75',
    'f.bmi': 'BMI, kg/m²',
    'o.bmi.b0': '≤25',
    'o.bmi.b25': '>25',
    'o.bmi.b40': '>40',
    'bmi.height': 'Height, cm',
    'bmi.weight': 'Weight, kg',
    'bmi.value': 'BMI {v}',
    'f.surgery': 'Surgery',
    'o.surgery.none': 'No surgery',
    'o.surgery.major.d': 'Up to 2 hours',
    'o.surgery.majorLong.d': 'More than 2 hours, including anaesthesia time',
    'f.bilateral': 'Staged or bilateral arthroplasty',
    'f.mobility': 'Mobility',
    'o.mobility.normal': 'No mobility restriction',


    'bar.result': 'Results',
    'bar.factors': 'Factors: {n}',

    'result.title': 'Result',
    'result.back': 'Back to form',
    'result.caption': 'Caprini score (2013)',
    'result.captionPlastic': 'Plastic / reconstructive patient',
    'result.conclusion': 'Conclusion and recommendations',
    'result.notes': 'Also',
    'result.factors': 'Contributing factors',
    'result.noFactors': 'No risk factors selected yet.',
    'result.copy': 'Copy result',
    'result.copied': 'Copied to clipboard',
    'result.copyFailed': 'Could not copy',
    'result.print': 'Print',
    'result.edit': 'Edit',

    'warn.age': 'Age not selected — counted as 0 points.',
    'warn.sex': 'Sex not selected — women-only factors are hidden.',

    'summary.title': 'Caprini Risk Assessment (2013)',
    'summary.profile': 'Profile: {p}',
    'summary.score': 'Total: {n}',
    'summary.group': 'Risk group: {g}',
    'summary.factors': 'Risk factors:',
    'summary.none': 'none',
    'summary.conclusion': 'Conclusion:',
    'summary.date': 'Date: {date}',
  },

  ru: {
    'app.title': 'Шкала Caprini',
    'app.sub': 'Оценка риска ВТЭО · версия 2013',
    'lang.label': 'Язык',
    'theme.toggle': 'Сменить тему',
    'reset': 'Новый пациент',
    'reset.confirm': 'Очистить все ответы и начать новую оценку?',
    'nav.label': 'Разделы',
    'common.close': 'Закрыть',
    'common.minus': 'Уменьшить',
    'common.plus': 'Увеличить',
    'common.more': 'Интерпретация',
    'pts.each': '+{n} за каждый',

    'sec.patient.title': 'Пациент',
    'sec.patient.sub': 'Профиль, пол, возраст и индекс массы тела',
    'sec.surgery.title': 'Операция',
    'sec.surgery.sub': 'Планируемая и за последний месяц',
    'sec.mobility.title': 'Мобильность и устройства',
    'sec.mobility.sub': 'Сейчас или в течение прошлого месяца',
    'sec.medical.title': 'Анамнез и сопутствующие',
    'sec.medical.sub': 'Сейчас или в течение прошлого месяца',
    'sec.oncology.title': 'Онкология',
    'sec.oncology.sub': 'В настоящее время или в прошлом',
    'sec.thrombosis.title': 'Тромбозы',
    'sec.thrombosis.sub': 'Личный и семейный анамнез',
    'sec.acute.title': 'Травмы и острые события',
    'sec.acute.sub': 'Сейчас или в течение последнего месяца',
    'sec.women.title': 'Только для женщин',
    'sec.women.sub': 'Гормоны, беременность и акушерский анамнез',

    'f.profile': 'Профиль пациента',
    'o.profile.surgical': 'Хирургический',
    'o.profile.plastic': 'Пластический',
    'f.sex': 'Пол',
    'o.sex.m': 'Мужской',
    'o.sex.f': 'Женский',
    'f.age': 'Возраст, лет',
    'o.age.a40': '≤40',
    'o.age.a41': '41–60',
    'o.age.a61': '61–74',
    'o.age.a75': '≥75',
    'f.bmi': 'ИМТ, кг/м²',
    'o.bmi.b0': '≤25',
    'o.bmi.b25': '>25',
    'o.bmi.b40': '>40',
    'bmi.height': 'Рост, см',
    'bmi.weight': 'Вес, кг',
    'bmi.value': 'ИМТ {v}',
    'f.surgery': 'Операция',
    'o.surgery.none': 'Без операции',
    'o.surgery.major.d': 'До 2 часов',
    'o.surgery.majorLong.d': 'Более 2 часов, включая время анестезии',
    'f.bilateral': 'Поэтапная или двусторонняя артропластика',
    'f.mobility': 'Мобильность',
    'o.mobility.normal': 'Без ограничения подвижности',


    'bar.result': 'Результат',
    'bar.factors': 'Факторов: {n}',

    'result.title': 'Результат',
    'result.back': 'К анкете',
    'result.caption': 'Сумма баллов Caprini (2013)',
    'result.captionPlastic': 'Пластический / реконструктивный пациент',
    'result.conclusion': 'Заключение и рекомендации',
    'result.notes': 'Дополнительно',
    'result.factors': 'Учтённые факторы',
    'result.noFactors': 'Факторы риска пока не отмечены.',
    'result.copy': 'Копировать результат',
    'result.copied': 'Скопировано в буфер обмена',
    'result.copyFailed': 'Не удалось скопировать',
    'result.print': 'Печать',
    'result.edit': 'Изменить',

    'warn.age': 'Возраст не выбран — учтено 0 баллов.',
    'warn.sex': 'Пол не выбран — факторы для женщин скрыты.',

    'summary.title': 'Оценка риска по шкале Caprini (2013)',
    'summary.profile': 'Профиль: {p}',
    'summary.score': 'Сумма: {n}',
    'summary.group': 'Группа риска: {g}',
    'summary.factors': 'Факторы риска:',
    'summary.none': 'нет',
    'summary.conclusion': 'Заключение:',
    'summary.date': 'Дата: {date}',
  },
};

const dict = {
  en: { ...docEn, ...ui.en },
  ru: { ...docRu, ...ui.ru },
};

// Keys that show another key's document text (major surgery over 2 h uses the major-surgery wording).
const ALIASES = { 'o.surgery.majorLong': 'o.surgery.major' };
for (const lang of Object.values(dict)) for (const [k, v] of Object.entries(ALIASES)) lang[k] ??= lang[v];

const ptsWords = {
  en: { one: 'point', other: 'points' },
  ru: { one: 'балл', few: 'балла', many: 'баллов', other: 'балла' },
};

// Russian by default; English only when the user picked it.
function detectLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && dict[saved]) return saved;
  } catch {}
  return 'ru';
}

let lang = detectLang();

export const getLang = () => lang;
export const locale = () => LANGUAGES[lang].locale;

export function setLang(next) {
  if (!dict[next]) return;
  lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  applyI18n();
}

export const has = (key) => key in dict[lang];

export function t(key, params) {
  let s = dict[lang][key] ?? dict.en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, v);
  return s;
}

/** "1 point", "3 points" / "1 балл", "3 балла", "5 баллов". */
export function ptsWord(n) {
  const rule = new Intl.PluralRules(LANGUAGES[lang].locale).select(n);
  const words = ptsWords[lang];
  return words[rule] ?? words.other;
}

export function applyI18n(root = document) {
  document.documentElement.lang = lang;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  document.title = `${t('app.title')} — ${t('app.sub')}`;
}
