// User-facing Russian messages for the stable API error codes (src/errors.ts).
// The technical text of the error (ComfyUI's or Codex's own wording, validation details) is kept separately
// and shown under "Подробности"; it is never replaced by these messages.
import type { ErrorCode } from "./errorCodes";
import { ApiError } from "./api";

export const ERROR_RU: Record<ErrorCode, string> = {
  INVALID_GENERATION_SETTINGS: "Настройки генерации не приняты. Проверьте число кадров, модели изображений, композицию и выбор модели Codex.",
  ALREADY_RUNNING: "Генерация уже идёт. Дождитесь её завершения — одновременно выполняется только одна.",
  COMFY_UNREACHABLE: "ComfyUI недоступен. Запустите ComfyUI и повторите попытку.",
  PLAN_INVALID: "Codex вернул план, который не прошёл проверку. Ни одно изображение не создавалось. Запустите генерацию заново.",
  INVALID_REFERENCE: "Не удалось прочитать референс. Выберите один PNG, JPEG или WebP до 8 МБ и 32 Мп.",
  CODEX_VISION_FAILED: "Codex не смог проанализировать референс. Проверьте поддержку изображений в CLI и выбранной модели. Генерация остановлена.",
  CODEX_COUNT_CONFLICT: "Число кадров или распределение по нарядам не совпадает с заданием. Проверьте заказ и выбранное число кадров.",
  CODEX_REFERENCE_MISSING: "Codex не получил данные справочника Anima. Повторите запуск или отключите обязательный запрос в настройках генерации.",
  CODEX_SKILL_UNAVAILABLE: "Справочник Enhanced недоступен. Выберите Creative Freedom в настройках генерации.",
  CODEX_FAILED: "Codex не смог составить план. Причина указана в подробностях запуска.",
  CODEX_LAUNCH_FAILED: "Не удалось запустить Codex CLI. Проверьте путь к программе и настройку CODEX_BIN.",
  CODEX_MODEL_UNAVAILABLE: "Выбранная модель недоступна для этой версии Codex CLI или учётной записи. Проверьте версию CLI и доступ к модели в текущей подписке.",
  CODEX_AUTH_FAILED: "Codex отклонил авторизацию. Проверьте вход в ChatGPT командой codex login status.",
  CODEX_TIMEOUT: "Превышено время ожидания ответа Codex. Проверьте соединение и настройку CODEX_TIMEOUT_MS.",
  CODEX_INVALID_JSON: "Codex не вернул корректный JSON с планом. Проверьте подробности ответа.",
  CODEX_SCHEMA_ERROR: "Codex отклонил схему ответа. Проверьте поддержку --output-schema и формат JSON Schema.",
  RUN_CANCELLED: "Запуск отменён. Готовые изображения сохранены в библиотеке.",
  GENERATION_FAILED: "Ошибка при создании изображений. Уже сохранённое осталось в библиотеке, остальное не создавалось и не отправляется повторно.",
  EXPORT_INCOMPLETE: "ZIP пока недоступен: выберите хотя бы одно изображение и убедитесь, что его файл на месте.",
  COLLECTION_NOT_FOUND: "Коллекция не найдена. Возможно, её папку удалили или переместили.",
  INVALID_REQUEST: "Сервер не принял запрос. Обновите страницу и повторите действие.",
  SOURCE_UNAVAILABLE: "Этот вариант нельзя перегенерировать: нет его изображения или сохранённых настроек генерации (граф ComfyUI). Выберите другой вариант.",
  FEEDBACK_FILE_UNREADABLE: "Оценки изображений сейчас нельзя сохранить: файл image-feedback.json повреждён или недоступен. Он не изменён — проверьте или восстановите его в папке коллекции.",
  COMPARISON_FILE_UNREADABLE: "История сравнений недоступна: файл comparisons.json повреждён или не читается. Он не изменён — проверьте или восстановите его в папке коллекции.",
  PREFERENCE_MEMORY_FAILED: "Не удалось проанализировать ваши оценки. Обычная генерация при этом работает — просто без учёта оценок.",
  VARIANT_LIMIT: "У этого кадра уже максимальное число вариантов (99). Новые создать нельзя.",
  DEPTH_CONFLICT: "Изменённый промпт не совпадает с Depth-картой позы. Явно выберите: сохранить карту или генерировать без неё.",
  DEPTH_UNAVAILABLE: "Depth-карту сейчас нельзя использовать: нет карты, нод или адаптера в ComfyUI. Перегенерируйте без карты или установите адаптер.",
  REPAIR_NOT_REGENERABLE: "Этот вариант создан исправлением области, его нельзя перегенерировать: граф ремонта не является графом генерации. Перегенерируйте исходный вариант.",
  REPAIR_MODEL_UNSUPPORTED: "Исправление области пока проверено только для Crimson Oath v0.3. Для изображений других моделей оно недоступно.",
  REPAIR_UNAVAILABLE: "Исправление области сейчас недоступно: в ComfyUI нет нужных нод или адаптера Inpainting. Ничего не создано.",
  INVALID_MASK: "Маска не подходит: она пустая, слишком большая или не помещается в выбранную область обработки. Измените маску или выберите область 1024 px.",
};

export const FALLBACK_RU = "Что-то пошло не так.";
export const NETWORK_RU = "Сервер NeuroStudio не отвечает. Проверьте, что он запущен.";

export interface UiError {
  /** Russian sentence shown as the main message. */
  message: string;
  /** Original technical text (may be English); shown in a collapsible "Подробности". */
  details?: string;
  code?: string;
}

/** Main message for a machine code; unknown or missing codes get a generic text. */
export const messageForCode = (code?: string): string => (code && code in ERROR_RU ? ERROR_RU[code as ErrorCode] : FALLBACK_RU);

export function describeError(e: unknown): UiError {
  if (e instanceof ApiError) {
    if (!e.code && e.httpStatus === undefined) return { message: NETWORK_RU, details: e.message };
    return { message: messageForCode(e.code), details: e.message, code: e.code };
  }
  return { message: FALLBACK_RU, details: e instanceof Error ? e.message : String(e) };
}

/** For errors stored with a run or in a run record: `error` is the technical text, `code` the stable code. */
export function describeRunError(error?: string, code?: string): UiError | null {
  if (!error && !code) return null;
  return { message: messageForCode(code), details: error, code };
}
