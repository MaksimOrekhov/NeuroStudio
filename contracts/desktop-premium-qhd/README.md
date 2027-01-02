# Desktop Premium QHD · NDV-061

Комплект проверяет локальный CLI NeuroDreams Verse. Изображения состоят из цветных прямоугольников, а хеши частных этапов синтетические. Комплект нельзя использовать для публикации. Он проверяет перенос данных, согласованность полей, целостность PNG и отказ при ошибках. Исполнение ComfyUI и наличие согласия реального владельца проверяются в Studio отдельно.

## Запуск в NeuroDreams Verse

Потребуются Node.js 22.22 или новее и полная копия Git сайта с поддержкой NDV-061. В каталоге app установите зависимости по lock-файлу проекта. Скопируйте всю эту папку за пределы репозитория сайта. Из app выполните, подставив путь к копии комплекта.

```sh
node /path/to/desktop-premium-qhd/check.mjs .
```

В PowerShell допустимы абсолютные пути в кавычках. Текущий каталог может быть любым, если второй путь указывает на app.

```powershell
node "C:\fixtures\desktop-premium-qhd\check.mjs" "C:\projects\NeuroDreamsVerse\app"
```

Сценарий сверяет checksums/sha256.json, вызывает scripts/studio.mjs через stdin и передаёт временный каталог отдельным аргументом. Он устанавливает NDV_DESKTOP_PREMIUM_DRY_RUN=1 только дочерним процессам проверок v2 и сбрасывает флаг для проверки отказа. Пакеты удаляются после каждого прогона. Команды activate и публикации отсутствуют. Успешный прогон завершается с кодом 0, выводит пять Accepted, четырнадцать Rejected и один New reviewId required.

Для ручной проверки скопируйте один манифест из valid в пустой временный каталог под именем edition.json. Положите рядом файлы valid/media/0-*.png. Для mixed добавьте также 1-*.png. Из app вызовите CLI, например в POSIX-оболочке для Balanced.

```sh
echo '{"version":1,"orientation":"desktop","desktopVersion":2,"operation":"validate"}' | NDV_DESKTOP_PREMIUM_DRY_RUN=1 node --experimental-strip-types scripts/studio.mjs "/absolute/path/to/package"
```

## Векторы

| Манифест | Версия Desktop | Содержание |
| --- | --- | --- |
| valid/native.json | 1 | Original QHD без proof |
| valid/gentle.json | 2 | Generated → Gentle |
| valid/balanced.json | 2 | Generated → Balanced |
| valid/retry.json | 2 | Retry → Balanced, с проверкой одинакового reviewId для prepare, review и validate |
| valid/mixed.json | 2 | Premium Balanced и Original, обложка Original |

Значения capability заданы в capabilities/request.json и required.json. Неизвестная версия, отсутствие флага или отсутствующая capability останавливают интеграцию. Нельзя автоматически заменять Premium на Original. Публичная проекция CLI исключает work.proof. Проверка структуры proof описана в schema/proof.json. Связи между хешами, членами выпуска и файлами проверяет CLI.

Владелец подтверждает конкретную версию. ownerApproval равен SHA-256 от UTF-8 компактного JSON-массива значений полей в следующем порядке.

```js
["desktop.premiumQhd.v1", sourceKind, sourceSha256, sourceGraphSha256, retryOfSha256, profile, refineGraphSha256, resultSha256, cleanedSha256, pixelSha256]
```

pixelSha256 вычисляется по RGB8 в порядке строк сверху вниз. PNG содержит только IHDR, IDAT и IEND. Файлы thumb, preview и fullHd созданы из QHD методом Lanczos3. UHD для Premium отсутствует.

invalid/cases.json задаёт мутации Balanced, кроме явно выбранной основы Retry. Для подмены, одного пикселя и служебного tEXt обновлены размер файла, SHA-256, ссылки производных и ownerApproval. Исходный pixelSha256 сохранён. Это позволяет различить проверку RGB и отказ из-за метаданных. В случае stale-review проверяется изменение reviewId после правки заголовка. STALE_REVIEW обозначает ожидаемую причину запрета повторного использования старого согласия. Сам CLI в dry-run не получает запроса на активацию. Номер ревизии локального черновика хранится только в Studio.

## Контроль в NeuroStudio

Для обычной проверки нужны только готовые файлы. Для сознательного обновления векторов запустите generate.mjs из корня Studio после установки зависимостей. Генератор использует siteProof Studio и заменяет локальные синтетические файлы и контрольные суммы. Разные кодеки могут менять сжатый PNG. Перед коммитом сверьте изменения и повторите проверку CLI.

```sh
node --import tsx contracts/desktop-premium-qhd/generate.mjs
node contracts/desktop-premium-qhd/check.mjs /path/to/NeuroDreamsVerse/app
node --import tsx --test tests/qhdProof.test.ts
node --import tsx --test --test-name-pattern="persistent drafts|stale confirmation: revision" tests/ns068d.test.ts
```

Последняя команда отдельно проверяет отказ Studio при устаревшей ревизии в SQLite.
