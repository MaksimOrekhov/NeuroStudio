# Desktop Studio · версии и границы

Внешний протокол остаётся version 1, orientation desktop. Mobile не меняется. Редактор передаёт только проверенные поля манифеста, все текстовые предложения и исходные данные остаются локальными до подтверждения.

| Поле | Native | Premium и смешанные |
|---|---|---|
| desktopVersion и edition.version | 1 | 2 |
| provenance | cleaned-qhd-v1 | cleaned-qhd-v2 |
| downloads.qhd.method | original | diffusion-premium для производных, original для Native |
| capability | Desktop v1 | desktop.premiumQhd.v1 и dryRun=true |
| activate | прежний процесс после согласования | запрещено |

Studio проверяет точное объявление операций и методов. При ошибке версии, неполной capability, расхождении хешей или смене HEAD проверка прерывается. Автоматического понижения версии нет. До открытия preview сверяются каталог Git, назначенные идентификаторы, пути, публичный манифест без proof и reviewId. После проверки повторно читаются источники. Подтверждение связано с ревизией черновика, порядком работ и состоянием сайта.

Включите NDV_DESKTOP_PREMIUM_DRY_RUN=1 только в процессе интеграционного теста со свежей копией сайта. Наличие локального worktree не переключает рабочее подключение Studio с main на чужую ветку. Локальный ZIP не требует поддержки сайта. Для отката остановите preview и уберите переменную. Существующие Native и Mobile остаются на прежних версиях.

[Спецификация и порядок проверки](ndv-061-handoff.md) · [Фикстуры](../contracts/desktop-premium-qhd/README.md) · [Подготовка Premium](premium-qhd.md) · [Метаданные](publishing-metadata.md)
