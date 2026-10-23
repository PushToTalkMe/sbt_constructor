# Caprini Risk Score

Калькулятор риска ВТЭО по шкале Caprini (версия 2013) для врачей. Статическое клиентское приложение: без сервера, без авторизации, данные пациента никуда не отправляются (черновик хранится только в `localStorage` браузера).

- Языки: English / Русский (автоопределение по языку браузера, переключатель в шапке)
- Mobile-first; на экранах ≥960px форма и результат показываются рядом
- Светлая и тёмная темы (по системе + ручной переключатель)
- По каждому фактору: баллы, условия и интерпретация критерия для медработника (кнопка ⓘ, а также тап по фактору в результате)
- Результат: сумма баллов, группа риска и рекомендации для выбранного профиля пациента (хирургический / пластический / терапевтический), учтённые факторы, копирование и печать

## Разработка

```bash
npm install
npm run dev        # http://localhost:5173, доступно с телефона по LAN-IP
npm run build      # результат в dist/
npm run preview    # проверить сборку
npm run sync-doc   # пересобрать тексты из docs/*.odt
```

## Релиз всех платформ

```bash
npm run release                     # web + android + windows
npm run release -- android windows  # только выбранные платформы
```

Скрипт `scripts/release.mjs` очищает папку `release/` (она в .gitignore), собирает всё по очереди и складывает результат с версией из `package.json` в имени:

| Файл | Что это |
|---|---|
| `caprini-score-<версия>-web/` | статика для nginx (содержимое dist/) |
| `caprini-score-<версия>-android.apk` | подписанный APK для установки на телефон |
| `caprini-score-<версия>-android.aab` | подписанный бандл для Google Play |
| `caprini-score-<версия>-windows-setup.exe` | установщик Windows без прав администратора |
| `caprini-score-<версия>-windows.msi` | MSI для установки администратором |
| `SHA256SUMS.txt` | контрольные суммы файлов |

Перед сборкой проверяется окружение (Android SDK/NDK, ключ подписи в `keys/`, Windows для установщиков); при ошибке любого шага скрипт останавливается.

## Android-приложение (Tauri 2)

Нужны: Rust с таргетом `aarch64-linux-android`, JDK 17+, Android SDK, NDK (`ANDROID_HOME`, `NDK_HOME`).

```bash
npm run android:apk      # отладочный APK для arm64, ставится на телефон напрямую
npm run android:dev      # запуск на подключённом телефоне/эмуляторе с hot reload
npm run android:release  # подписанные релизные APK и AAB (arm64 + armv7)
```

Готовый отладочный APK: `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`. Установка: `adb install -r <путь>` или скопировать файл на телефон.

Идентификатор приложения — `com.caprini.score` (`src-tauri/tauri.conf.json`), версия берётся из `package.json`.
Иконка на рабочем столе Android — та же, что в веб-версии: адаптивная векторная иконка в `src-tauri/icons/android/` (`drawable/ic_launcher_*.xml` — градиентный фон, капля с пульсом, монохромная версия для тематических иконок Android 13+; PNG для Android 7.x). Установить её в Android-проект: `npm run android:icons` — обязательно после `tauri android init` или `tauri icon`, они подкладывают иконку Tauri по умолчанию.

### Подпись релиза

Ключ лежит в `keys/` (папка в .gitignore):

- `keys/caprini-release.jks` — keystore (PKCS12, alias `caprini`);
- `keys/keystore.properties` — путь к файлу, alias и пароль.

Обе вещи нужно хранить в надёжном месте (менеджер паролей, зашифрованный бэкап): без них нельзя выпустить обновление уже установленного приложения. Подпись подключена в `src-tauri/gen/android/app/build.gradle.kts` (блок `signingConfigs`). Если Android-проект пересоздаётся (`tauri android init`), этот блок нужно вернуть и выполнить `npm run android:icons`.

Релизные файлы:
- `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk` — установка на телефон;
- `src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab` — для Google Play.

## Windows-приложение (Tauri 2)

Нужны: Rust (`x86_64-pc-windows-msvc`), Visual Studio Build Tools с компонентом «Разработка классических приложений на C++». NSIS и WiX Tauri скачивает сам.

```bash
npm run windows:build
```

Установщики:
- `src-tauri/target/release/bundle/nsis/Caprini Score_<версия>_x64-setup.exe` — ставится в профиль пользователя, права администратора не нужны;
- `src-tauri/target/release/bundle/msi/Caprini Score_<версия>_x64_ru-RU.msi` — для установки администратором / через групповые политики.

Приложению нужен WebView2 (есть в Windows 10/11); если его нет, установщик скачает его сам. Установщики не подписаны сертификатом разработчика, поэтому SmartScreen при первом запуске покажет предупреждение («Подробнее» → «Выполнить в любом случае»).

Иконки для Windows/macOS (`src-tauri/icons/*.png, icon.ico, icon.icns`) сделаны из `public/favicon.svg` (`src-tauri/app-icon-desktop.png`). Перегенерировать: `npx tauri icon src-tauri/app-icon-desktop.png -o <временная папка>` и скопировать оттуда PNG, `icon.ico`, `icon.icns` — генерация прямо в `src-tauri/icons` затрёт иконки Android.

## Деплой (nginx)

`dist/` — обычная статика, пути относительные (`base: './'`), можно класть в любой подкаталог.

```nginx
server {
    listen 80;
    server_name caprini.example.com;
    root /var/www/caprini/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # Файлы с хэшем в имени можно кэшировать надолго
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # index.html не кэшировать, чтобы обновления подхватывались сразу
    location = /index.html {
        add_header Cache-Control "no-cache";
    }

    gzip on;
    gzip_types text/css application/javascript image/svg+xml application/manifest+json;
}
```

## Структура

| Файл | Назначение |
|---|---|
| `src/data/caprini.js` | Модель шкалы: разделы, факторы, баллы, условия показа |
| `src/score.js` | Подсчёт суммы, выбор группы риска и выводов по профилю (без DOM) |
| `src/i18n.js` | Надписи интерфейса EN/RU; подключает тексты документации |
| `src/data/doc-ru.js` | Тексты из docs/*.odt дословно — генерируется `npm run sync-doc`, руками не править |
| `src/data/doc-en.js` | Перевод тех же ключей на английский |
| `scripts/sync-doc.mjs` | Извлечение текстов и NHS-таблицы из .odt (без зависимостей) |
| `src/main.js` | Рендер формы, события, экран результата |
| `src/style.css` | Стили, темы, адаптив, печать |

Тексты меняются только в документах `docs/*.odt`, затем `npm run sync-doc` и правка перевода в `doc-en.js`. Если в документе меняется порядок строк или абзацев, обновите `ROW_KEYS` / `PARAGRAPH_KEYS` в скрипте. Новый фактор: запись в `SECTIONS` (`caprini.js`) + строка в ROW_KEYS + перевод.

## Иконки

`public/favicon.svg` — основная иконка (со скруглением), `public/icons/icon-maskable.svg` — full-bleed для Android (maskable/adaptive) и iOS. PNG в `public/icons/` (32, 192, 512, maskable 512, apple-touch 180) отрендерены из этих SVG; при изменении SVG их нужно перегенерировать. Для нативной Android-сборки (например, `tauri icon`) исходником подойдёт `icons/icon-maskable-512.png` или SVG.

## Источники

- Факторы риска, баллы и интерпретации критериев — `docs/риски каприни 2013.odt`.
- Выводы и рекомендации — `docs/выводы.odt` (актуальная версия; `docs/Тромбоз глубоких вен.odt` — предыдущая, в приложении больше не используется).

Русский текст переносится дословно (`npm run sync-doc`); убирается только символ «□» в начале строк и пробелы по краям. Английский — перевод тех же текстов в `src/data/doc-en.js`.

Правила, заданные отдельно от документов:
- профили пациента: хирургический и пластический/реконструктивный; для пластического результат — сразу группа риска, без суммы баллов (указание из `выводы.odt`);
- операция: менее 45 мин — 1 балл, крупная до 2 ч — 2, крупная более 2 ч — 3 (2 + «Продолжительность операции более 2 часов»), эндопротезирование — 5;
- «Перелом бедра, таза или ноги» и «Серьезные травмы» взаимоисключающие;
- «Крупная хирургическая операция … в течение последнего месяца» — в разделе анамнеза.

Известный пробел: в `риски каприни 2013.odt` обрывается интерпретация тромбофилии («…пациенту прис»). Приложение показывает её так же; после правки документа выполните `npm run sync-doc` и обновите перевод ключа `f.thrombophilia.i` в `doc-en.js`.
