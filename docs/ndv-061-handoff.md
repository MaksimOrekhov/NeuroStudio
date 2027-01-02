# NDV-061 · совместимость Desktop Premium QHD

Источник контракта — [Draft PR 180](https://github.com/MaksimOrekhov/neuro-dreams-verse/pull/180), проверенная ревизия fe8782c65eb8b725ca8d9c3f4e6968f1ce0664b5. Этот документ фиксирует реализованный интерфейс для повторной интеграции и границу будущей активации. Производственный выпуск Premium в этот этап не входит.

## Вход CLI

Использовать полную копию Git и чистый зафиксированный HEAD. В app выполнить npm ci с Node 22.22+. Создать отдельную временную папку за пределами репозитория. Из app запустить node --experimental-strip-types scripts/studio.mjs с абсолютным путём этой папки в качестве аргумента. В stdin передать одну строку JSON. Ответ первой строкой stdout имеет version 1, ok и data либо error.code. Не писать в рабочую библиотеку, не запускать push.

~~~json
{"version":1,"orientation":"desktop","desktopVersion":2,"operation":"capabilities"}
~~~

Без NDV_DESKTOP_PREMIUM_DRY_RUN=1 вернуть отказ для v2. С флагом data содержит orientation desktop, desktopVersion 2, dryRun true, capability desktop.premiumQhd.v1, format Desktop Edition v2, provenance cleaned-qhd-v2, withdraw false. Разрешены capabilities, status, prepare, review, validate. Точные значения pngWidths, optional и methods даны в комплекте fixtures. Для review добавить обязательный boolean preview. Любой activate с v2 блокируется. Сохранить Mobile и Desktop v1 без расширения набора методов. Не допускать активацию скопированных dry-run снимков.

## Пакет

В каталоге только edition.json и перечисленные файлы. Сверить точные ключи, уникальность и безопасность путей, отсутствие ссылок и дополнительных файлов. Пример и валидируемые пакеты входят в contracts/desktop-premium-qhd. Корень содержит version 2, orientation desktop, release и works. Release содержит id, slug, title, cover и members в порядке работ. Каждая работа имеет orientation desktop, id, slug, title, alt, content character или scenery, опциональные focus, palette, protectedAreas, обязательные thumb, preview, downloads. Описание, темы и теги Desktop остаются в Studio. Проверять безопасный английский текст, координаты и цвета по текущему Desktop v1.

У медиа проверить path, width, height, bytes, sha256, format png, method. Разрешены очищенные статические PNG. QHD 2560×1440, thumb 480×270, preview 1280×720, fullHd 1920×1080. Метод QHD — original для Native или diffusion-premium для Premium. У производных метод lanczos3 и sourceSha256 равен хешу очищенного QHD. Проверить декодирование и сходство с соответствующей производной. Прежний необязательный uhd 3840×2160 сохраняется для Native. Studio не создаёт Premium UHD. В смешанной коллекции proof требуется только для работ diffusion-premium.

## Привязка proof

Все хеши SHA-256 в нижнем регистре из 64 hex. Запретить лишние поля. sourceWidth 1280, sourceHeight 720, sourceKind generated с retryOfSha256 null либо retry с хешем PNG предшественника. sourceSha256 относится к фактическому входу, sourceGraphSha256 к его выполненному графу. profile gentle либо balanced. refineGraphSha256 соответствует второму графу. sourceVerified и refineVerified равны true. pipeline lanczos-vae-diffusion-v1, scale строка 2/1, cropped и expanded равны false.

resultSha256 относится к результату до очистки, cleanedSha256 равен downloads.qhd.sha256. Пересчитать pixelSha256 по непрерывному RGB8 sRGB сверху вниз и слева направо без заголовков, альфы и отступов. После явного решения владельца Studio вычисляет ownerApproval как SHA-256 строки UTF-8 без пробелов, полученной из следующего выражения.

~~~js
JSON.stringify(["desktop.premiumQhd.v1", sourceKind, sourceSha256, sourceGraphSha256,
  retryOfSha256, profile, refineGraphSha256, resultSha256, cleanedSha256, pixelSha256])
~~~

Неполная цепочка вызывает INVALID_PREMIUM_PROOF, неверные пиксели PREMIUM_PIXEL_MISMATCH. Studio сверяет исполнение, графы и журналы локально. CLI проверяет декларацию и очищенные PNG. По одному готовому файлу нельзя доказать способ его создания. Не запрашивать приватные исходники.

## Назначение, проверка и откат

Status возвращает базовый HEAD, localOnly, ревизию, список выпусков и хеш каталога. Prepare назначает стабильные id, slug и пути media/<sha256>.png. Удалить весь proof из публичной проекции до сериализации каталога. Review и validate должны вернуть одинаковое назначение для тех же байтов. В reviewId входят версия протокола, объект протокола в порядке orientation, desktopVersion, dryRun, capability, базовый HEAD, отпечаток манифеста, хеш следующего каталога и публичная запись. Изменение метаданных, порядка, обложки, proof, каталога или Git HEAD требует новой проверки. Предпросмотр выдаёт локальный URL с непредсказуемым путём и TTL до десяти минут. После закрытия остановить дочерний процесс и удалить временный пакет.

Выполнить из app тесты node --experimental-strip-types --test tests/desktop-studio.test.mjs. Из Studio выполнить node contracts/desktop-premium-qhd/check.mjs <абсолютный-путь-к-app>. Ожидаются пять успешных пакетов, четырнадцать отказов и новый reviewId при правке. Отдельно проверить выключенный флаг, прежний Native и запрет активации. Для отката убрать флаг и завершить preview. Будущая реальная публикация потребует отдельного согласованного контракта, проверки очереди, блокировки повторов и контроля публичной проекции.
