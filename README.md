# NeuroStudio

Локальная система автоматической генерации коллекций изображений для NeuroDreams поверх ComfyUI.

## Creative Freedom (NS-035)

Новые запуски веб-приложения и CLI используют [Creative Freedom](prompts/CREATIVE_FREEDOM.md). В центре внимания — сама героиня, её внешность, выражение лица, одежда и то, как свет раскрывает фактуру материалов. Простой фон предпочтителен. Явные пожелания пользователя по теме, окружению и композиции имеют приоритет.

Тему можно оставить пустой. Codex свободно выбирает жанр, палитру, свет, ракурсы, длину и структуру текста. Героиня должна быть однозначно взрослой (21+), указывать возраст числом необязательно. При включённом Prompt Evolution по-прежнему учитываются предпочтения пользователя.

### Форматы коллекций (NS-036)

Выбранный формат действует на все коллекции одного запуска.

| Формат | Значение для API и CLI | Что объединяет кадры |
| --- | --- | --- |
| Свободный | `free` | Codex выбирает число разных героинь в серии и степень сходства кадров. По умолчанию в Creative Freedom. |
| Одна героиня | `same-heroine` | Одна внешность и образ в разных позах, ракурсах и настроениях. |
| Тематическая коллекция | `thematic` | Самостоятельные героини в рамках общей идеи. Если тема пустая, её придумывает Codex. |
| Преображение | `transformation` | Разные образы одной героини. Текстовый промпт не гарантирует точного совпадения лица. |

В `POST /api/autopilot/start` передайте поле `collectionFormat`. Для CLI используйте `--format` при новом планировании с `--execute`. Запуск с `--plan` сохраняет исходный план. В Classic доступен только формат «Одна героиня».

В новых планах Creative Freedom поле `concept.shared` описывает общие черты серии, а `frames[].heroine` — героиню конкретного кадра. Каждый `positive` самодостаточен и передаётся в workflow без добавления этих описаний. Формат записывается приложением в метаданные плана и коллекции. Старые планы с `concept.heroine` читаются без миграции.

### Classic

Для сравнения со [старой инструкцией](prompts/CREATIVE_DIRECTOR.md) задайте переменную окружения `NS_DIRECTOR=classic` перед запуском процесса. В PowerShell используйте `$env:NS_DIRECTOR = "classic"`, затем `npm start`. Для возврата задайте `$env:NS_DIRECTOR = "freedom"` и перезапустите сервер. Режим веб-запуска записывается в `batch-plan.json` в поле `director`, для новых планов CLI в `collection.json` в поле `codex.director`.

Для A/B используйте одинаковые тему, модель Codex и параметры генерации. Сохраните оба плана и сравните рендеры на одинаковых seeds. Обычные запуски выбирают seeds случайно. Строгий Depth по-прежнему может пропустить свободный текст. История визуальных деталей извлекается только для распознаваемых старых блоков, названия серий учитываются независимо от структуры текста.

- Отчёт об установке: [docs/comfyui-audit.md](docs/comfyui-audit.md)
- API и структура workflow, инструкция запуска: [docs/comfyui-integration.md](docs/comfyui-integration.md)

```bash
npm install
npm test
npm run smoke   # нужен запущенный ComfyUI на 127.0.0.1:8188 и пустая очередь
```

NS-003: `npm run autopilot` — CLI, см. [docs/ns-003-autopilot.md](docs/ns-003-autopilot.md).
NS-004: `npm start` — веб-интерфейс на http://127.0.0.1:8787, см. [docs/ns-004-web-mvp.md](docs/ns-004-web-mvp.md).
NS-005: выбор 1–3 коллекций за один запуск, один вызов Codex на партию — [docs/ns-005-multi-collection.md](docs/ns-005-multi-collection.md).
NS-006: 1/2/4 seed-варианта на сцену и выбор лучшего — [docs/ns-006-seed-variations.md](docs/ns-006-seed-variations.md).
NS-007: скачивание выбранных 4 PNG в ZIP — [docs/ns-007-collection-export.md](docs/ns-007-collection-export.md).
NS-008: превью WebP в галерее (кеш в `output/thumbs`) — [docs/ns-008-gallery-thumbnails.md](docs/ns-008-gallery-thumbnails.md).
NS-009: Creative Director v2 (`prompts/CREATIVE_DIRECTOR.md`) — [docs/ns-009-creative-director-evaluation.md](docs/ns-009-creative-director-evaluation.md).
NS-013: интерактивный UX-прототип нового интерфейса (русский, только десктоп 2560×1440 / 1920×1080) на mock-данных — `npm run dev:prototype` (http://127.0.0.1:5174), см. [docs/ns-013-ux-design.md](docs/ns-013-ux-design.md).
NS-014: движок гибкой генерации (backend) — коллекции из 1–4 кадров, модель на кадр, Prompt Plan v3, `GET /api/runs`, коды ошибок; UI подключается в NS-015 — [docs/ns-014-flexible-generation.md](docs/ns-014-flexible-generation.md).
NS-015: рабочий русский интерфейс (Создание / Библиотека / Запуски) на реальном API — [docs/ns-015-production-ui.md](docs/ns-015-production-ui.md). Просмотр без Codex и ComfyUI: `npx tsx scripts/ui-test-server.ts`.
NS-021: исправления надёжности сохранения, конкурентных операций и обновления интерфейса; минимальный CI — [docs/ns-021-reliability-hardening.md](docs/ns-021-reliability-hardening.md).
NS-026: автоматический выбор поз из библиотеки NeuroStudio (`prompts/pose-catalog.json`, режим «Авто — из библиотеки» в дополнительных настройках) — [docs/ns-026-adaptive-pose-selection.md](docs/ns-026-adaptive-pose-selection.md).

Модели изображений: Crimson Oath, Duskrose и [IllustrijN](docs/illustrijn-model.md). Доступны отдельная модель, покадровый выбор и автоподбор.
