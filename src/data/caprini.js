// Caprini Risk Assessment Model, 2013 version.
// Source: project documentation — docs/риски каприни 2013.odt (risk factors, points and
// "interpretation of criteria for the clinician"). Texts come verbatim from data/doc-ru.js.
//
// Field types:
//   seg    — mutually exclusive short options, rendered as a segmented control
//   choice — mutually exclusive long options, rendered as a list of rows
//   check  — a single yes/no factor worth `pts`
//   count  — a factor scored per occurrence (`pts` × n, up to `max`)
//   bmi    — `seg` plus a height/weight calculator
// Texts: f.<id> (label), f.<id>.i (interpretation), o.<id>.<value>[.i] for options, o.<id>.<value>.full
// (the document's wording of a short option label). `showIf(values)` hides the field and drops its points.
// `other: true` marks the document's "Other risk factors" group; `infoBase` borrows another key's interpretation.
// `parts` splits one option into the document's separate factors (BMI >40 = BMI >25 + BMI >40);
// a part is another option of the same field ({ v }) or a factor without its own control ({ field }).
// `excludes` names a check that is cleared when this one is ticked; `hint: true` highlights an option's .d line
// (it is what tells two options with the same document wording apart).

const isFemale = (v) => v.sex === 'f';

export const SECTIONS = [
  {
    id: 'patient',
    icon: 'user',
    fields: [
      // Selects which part of the conclusions document applies; not scored, always set.
      { type: 'seg', id: 'profile', score: false, required: true, options: [{ v: 'surgical' }, { v: 'plastic' }] },
      { type: 'seg', id: 'sex', score: false, options: [{ v: 'm' }, { v: 'f' }] },
      {
        type: 'seg',
        id: 'age',
        options: [
          { v: 'a40', pts: 0 },
          { v: 'a41', pts: 1 },
          { v: 'a61', pts: 2 },
          { v: 'a75', pts: 3 },
        ],
      },
      {
        type: 'bmi',
        id: 'bmi',
        options: [
          { v: 'b0', pts: 0 },
          { v: 'b25', pts: 1 },
          { v: 'b40', pts: 2, parts: [{ v: 'b25', pts: 1 }, { v: 'b40', pts: 1 }] },
        ],
      },
    ],
  },
  {
    id: 'surgery',
    icon: 'scissors',
    fields: [
      {
        type: 'choice',
        id: 'surgery',
        options: [
          { v: 'none', pts: 0 },
          { v: 'minor', pts: 1 },
          // Major surgery by duration: up to 2 h = 2, over 2 h = 3 (major 2 + "surgery lasting more than 2 hours" 1).
          { v: 'major', pts: 2, hint: true },
          { v: 'majorLong', hint: true, pts: 3, parts: [{ v: 'major', pts: 2 }, { field: 'long', pts: 1 }] },
          // Surgery >2 h is not added to the 5 points for hip/knee replacement.
          { v: 'arthro', pts: 5 },
        ],
      },
      // 5 points per procedure: staged or bilateral arthroplasty = 10.
      { type: 'check', id: 'bilateral', pts: 5, nested: true, infoBase: 'o.surgery.arthro', showIf: (v) => v.surgery === 'arthro' },
    ],
  },
  {
    id: 'mobility',
    icon: 'bed',
    fields: [
      {
        type: 'choice',
        id: 'mobility',
        options: [
          { v: 'normal', pts: 0 },
          { v: 'bedrest', pts: 1 },
          { v: 'confined', pts: 2 },
        ],
      },
      { type: 'check', id: 'cast', pts: 2 },
      { type: 'check', id: 'cvc', pts: 2 },
    ],
  },
  {
    id: 'medical',
    icon: 'heartPulse',
    fields: [
      { type: 'check', id: 'priorMajor', pts: 1 },
      { type: 'check', id: 'varicose', pts: 1 },
      { type: 'check', id: 'ibd', pts: 1 },
      { type: 'check', id: 'edema', pts: 1 },
      { type: 'check', id: 'ami', pts: 1 },
      { type: 'check', id: 'chf', pts: 1 },
      { type: 'check', id: 'infection', pts: 1 },
      { type: 'count', id: 'lung', pts: 1, max: 5 },
      { type: 'check', id: 'smoking', pts: 1, other: true },
      { type: 'check', id: 'diabetes', pts: 1, other: true },
      { type: 'check', id: 'transfusion', pts: 1, other: true },
    ],
  },
  {
    id: 'oncology',
    icon: 'microscope',
    fields: [
      { type: 'count', id: 'malignancy', pts: 2, max: 5 },
      { type: 'check', id: 'chemo', pts: 1, other: true },
    ],
  },
  {
    id: 'thrombosis',
    icon: 'droplet',
    fields: [
      { type: 'count', id: 'vte', pts: 3, max: 6 },
      { type: 'check', id: 'familyVte', pts: 3 },
      { type: 'count', id: 'thrombophilia', pts: 3, max: 6 },
    ],
  },
  {
    id: 'acute',
    icon: 'zap',
    fields: [
      // Either a hip/pelvis/leg fracture or multiple trauma, not both.
      { type: 'check', id: 'fracture', pts: 5, excludes: 'trauma' },
      { type: 'check', id: 'trauma', pts: 5, excludes: 'fracture' },
      { type: 'check', id: 'sci', pts: 5 },
      { type: 'check', id: 'stroke', pts: 5 },
    ],
  },
  {
    id: 'women',
    icon: 'venus',
    showIf: isFemale,
    fields: [
      { type: 'check', id: 'hormones', pts: 1 },
      { type: 'check', id: 'pregnancy', pts: 1 },
      { type: 'check', id: 'obstetric', pts: 1 },
    ],
  },
];

export const FIELDS = SECTIONS.flatMap((s) => s.fields.map((f) => ({ ...f, section: s })));
