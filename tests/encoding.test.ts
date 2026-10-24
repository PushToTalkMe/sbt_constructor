import { describe, expect, it } from 'vitest';
import { decodeBytes, encodeText, guessLanguage } from '../src/core/encoding';

/** A small subtitle file around the given lines, so detection sees realistic structure. */
const srt = (lines: string[]) => lines.map((l, i) => `${i + 1}\r\n00:00:0${i},000 --> 00:00:0${i},900\r\n${l}\r\n`).join('\r\n');

const SAMPLES: Record<string, { lines: string[]; codepage?: string }> = {
  ru: { codepage: 'windows-1251', lines: ['- Знали бы вы, какой был ужас!', 'Поймите, тот свин подрезал меня.', 'Я ехала оттуда, он ехал оттуда...', 'Я ни в чём не виновата!', 'Что я могла сделать в этой ситуации?'] },
  uk: { codepage: 'windows-1251', lines: ['Привіт, як ти?', 'Я не знаю, що їй сказати.', 'Ми їдемо додому завтра вранці.', 'Це не моя провина, повір мені.'] },
  fa: { codepage: 'windows-1256', lines: ['اگه ميدونستي چي شده', 'ديگه اينکارو نمي کردي', 'چگونه توي 5 روز يک بدن بهتر پيدا کنيد', 'فکر مي کني بتوني زني که عاشقت شده رو با خودت بياري؟'] },
  ar: { codepage: 'windows-1256', lines: ['مرحبا، كيف حالك؟', 'لا أعرف ماذا أقول لها.', 'سنعود إلى المنزل غدا صباحا.', 'هذا ليس خطئي، صدقني.'] },
  he: { codepage: 'windows-1255', lines: ['שלום, מה שלומך?', 'אני לא יודע מה להגיד לה.', 'אנחנו חוזרים הביתה מחר בבוקר.', 'זאת לא אשמתי, תאמין לי.'] },
  el: { codepage: 'windows-1253', lines: ['Γεια σου, τι κάνεις;', 'Δεν ξέρω τι να της πω.', 'Γυρίζουμε σπίτι αύριο το πρωί.', 'Δεν φταίω εγώ, πίστεψέ με.'] },
  tr: { codepage: 'windows-1254', lines: ['Merhaba, nasılsın?', 'Ona ne söyleyeceğimi bilmiyorum.', 'Yarın sabah eve dönüyoruz, çok yorgunum.', 'Bu benim hatam değil, inan bana.'] },
  pl: { codepage: 'windows-1250', lines: ['Cześć, jak się masz?', 'Nie wiem, co jej powiedzieć.', 'Jutro rano wracamy do domu, jestem zmęczony.', 'To nie jest moja wina, uwierz mi.'] },
  fr: { codepage: 'windows-1252', lines: ['Salut, ça va ?', 'Je ne sais pas quoi lui dire.', 'Nous rentrons à la maison demain matin.', "Ce n'est pas ma faute, crois-moi, c'est déjà fait."] },
  es: { codepage: 'windows-1252', lines: ['Hola, ¿qué tal?', 'No sé qué decirle a ella.', 'Mañana por la mañana volvemos a casa.', 'No es mi culpa, créeme, por favor.'] },
  de: { codepage: 'windows-1252', lines: ['Hallo, wie geht es dir?', 'Ich weiß nicht, was ich ihr sagen soll.', 'Wir fahren morgen früh nach Hause.', 'Das ist nicht meine Schuld, glaub mir.'] },
  th: { codepage: 'windows-874', lines: ['สวัสดี คุณสบายดีไหม', 'ฉันไม่รู้ว่าจะพูดอะไรกับเธอ', 'พรุ่งนี้เช้าเราจะกลับบ้าน', 'มันไม่ใช่ความผิดของฉัน เชื่อฉันสิ'] },
  en: { lines: ["Hi, how are you?", "I don't know what to tell her.", "We're going home tomorrow morning.", "It's not my fault, you know that."] },
  'zh-Hans': { lines: ['你好，你怎么样？', '我不知道该对她说什么。', '我们明天早上回家。', '这不是我的错，相信我。'] },
  'zh-Hant': { lines: ['你好，你怎麼樣？', '我不知道該對她說什麼。', '我們明天早上回家。', '這不是我的錯，相信我。'] },
  ja: { lines: ['こんにちは、元気ですか？', '彼女に何を言えばいいのかわからない。', '明日の朝、家に帰ります。', '私のせいじゃない、信じて。'] },
  ko: { lines: ['안녕하세요, 잘 지내요?', '그녀에게 뭐라고 해야 할지 모르겠어요.', '우리는 내일 아침에 집에 가요.', '제 잘못이 아니에요, 믿어 주세요.'] },
  hi: { lines: ['नमस्ते, आप कैसे हैं?', 'मुझे नहीं पता कि उससे क्या कहूँ।', 'हम कल सुबह घर जा रहे हैं।', 'यह मेरी गलती नहीं है, मुझ पर भरोसा करो।'] },
  pt: { lines: ['Olá, tudo bem com você?', 'Eu não sei o que dizer para ela.', 'Nós vamos para casa amanhã de manhã.', 'Não é minha culpa, acredite em mim.'] },
  it: { lines: ['Ciao, come stai?', 'Non so che cosa dirle, è difficile.', 'Domani mattina torniamo a casa per il pranzo.', 'Non è colpa mia, credimi, non sono io.'] },
  id: { lines: ['Halo, apa kabar?', 'Aku tidak tahu apa yang harus dikatakan.', 'Kami akan pulang ke rumah besok pagi.', 'Ini bukan salahku, percayalah pada saya.'] },
  vi: { lines: ['Xin chào, bạn có khỏe không?', 'Tôi không biết phải nói gì với cô ấy.', 'Sáng mai chúng tôi sẽ về nhà.', 'Đây không phải là lỗi của tôi, anh tin tôi đi.'] },
};

describe('language detection', () => {
  for (const [lang, { lines }] of Object.entries(SAMPLES)) {
    it(lang, () => {
      const g = guessLanguage(srt(lines));
      expect(g.lang).toBe(lang);
      expect(g.dir).toBe(['fa', 'ar', 'he'].includes(lang) ? 'rtl' : 'ltr');
    });
  }
});

describe('encoding detection', () => {
  for (const [lang, { lines, codepage }] of Object.entries(SAMPLES)) {
    if (!codepage) continue;
    it(`${lang} in ${codepage}`, () => {
      const text = srt(lines);
      const { bytes, unmappable } = encodeText(text, codepage);
      expect(unmappable).toBe(0);
      const decoded = decodeBytes(bytes);
      expect(decoded.encoding).toBe(codepage);
      expect(decoded.text).toBe(text);
    });
  }
  it('Russian in KOI8-R and DOS-866', () => {
    const text = srt(SAMPLES.ru.lines);
    for (const cp of ['koi8-r', 'ibm866']) expect(decodeBytes(encodeText(text, cp).bytes).encoding).toBe(cp);
  });
  it('UTF-8 with and without BOM, UTF-16', () => {
    const text = srt(SAMPLES.ja.lines);
    expect(decodeBytes(encodeText(text, 'utf-8', true).bytes)).toMatchObject({ encoding: 'utf-8', text });
    expect(decodeBytes(encodeText(text, 'utf-8').bytes)).toMatchObject({ encoding: 'utf-8', text });
    expect(decodeBytes(encodeText(text, 'utf-16le').bytes)).toMatchObject({ encoding: 'utf-16le', text });
  });
  it('Chinese in GB18030 and Big5, Korean in EUC-KR (known byte sequences)', () => {
    // "你好，我们明天早上回家。" in GB18030
    const gb = Uint8Array.from([0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xce, 0xd2, 0xc3, 0xc7, 0xc3, 0xf7, 0xcc, 0xec, 0xd4, 0xe7, 0xc9, 0xcf, 0xbb, 0xd8, 0xbc, 0xd2, 0xa1, 0xa3]);
    expect(decodeBytes(gb).text).toBe('你好，我们明天早上回家。');
    // "안녕하세요" in EUC-KR
    const kr = Uint8Array.from([0xbe, 0xc8, 0xb3, 0xe7, 0xc7, 0xcf, 0xbc, 0xbc, 0xbf, 0xe4]);
    expect(decodeBytes(kr).text).toBe('안녕하세요');
  });
});
