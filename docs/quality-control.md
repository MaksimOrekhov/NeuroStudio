# Локальная диагностика R3

Модуль server/localQuality.ts декодирует PNG через sharp с ограничением числа пикселей. Проверяются размер относительно плана, прозрачность, светлые и тёмные поля, резкие границы, близость изображения к другим работам и кадрирование карты. Для первого прохода обоев используется размер карты, для Native — размер исходного PNG. Экранные направляющие не записываются в изображения.

## Лица

NEUROSTUDIO_SEMANTIC_QC=1 добавляет к проверке опциональный процесс CPU. В NEUROSTUDIO_QC_PYTHON указать абсолютный путь к python.exe отдельного venv, в NEUROSTUDIO_QC_YUNET — путь к face_detection_yunet_2023mar.onnx. Для доступа через Library включить NEUROSTUDIO_LOCAL_QUALITY=1. Веса и зависимости не входят в репозиторий. Проверенная конфигурация Windows, Python 3.12.10, numpy 2.2.6 (BSD-3-Clause), opencv-python-headless 4.11.0.86 (обвязка MIT, OpenCV Apache-2.0, см. также лицензии компонентов колеса). Исследование использовало psutil 7.0.0 (BSD-3-Clause) для измерений.

[YuNet из OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) поставляется под MIT. Проверяемый SHA-256 файла 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4. При распространении весов сохранить условия лицензии. Установка в отдельное окружение из корня проекта в PowerShell

```powershell
py -3.12 -m venv local/qc-owner
local/qc-owner/Scripts/python.exe -m pip install numpy==2.2.6 opencv-python-headless==4.11.0.86
Invoke-WebRequest -Uri https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx -OutFile local/qc-owner/face.onnx
Get-FileHash local/qc-owner/face.onnx
$env:NEUROSTUDIO_QC_PYTHON=(Resolve-Path local/qc-owner/Scripts/python.exe).Path
$env:NEUROSTUDIO_QC_YUNET=(Resolve-Path local/qc-owner/face.onnx).Path
$env:NEUROSTUDIO_SEMANTIC_QC="1"
```

Процесс запускается без shell и без сети. Сервис передаёт уменьшенный PNG через stdin, ограничивает время 12 секундами и читает JSON с прямоугольниками в долях кадра. OpenCL отключён. Размер длинной стороны 320, 480, 640 и 960. Учитываются совпадения на двух масштабах с порогами 0,80 для исходного и 0,72 для подтверждающего обнаружения. Для тёмных вертикальных изображений дополнительно исследуются крупные области в верхней трети синего канала после поворотов. Прямоугольники доступны в раскрываемой проверке Library. Область возможного перекрытия стандартными центральными часами и большое расхождение с картой создают предупреждения. Возможно пропустить частичное лицо и ошибиться на отражениях, рисунках и фоне.

Pass означает отсутствие сигналов применённых проверок. Warning — подсказка. Review — выраженный риск. Failed — технический отказ по декодированию или размеру. Unknown — нет модели, ошибка, таймаут или нет уверенного лица. Приоритет уже найденного серьёзного дефекта сохраняется. Политика defer пропускает в Premium только Pass. Политика skip допускает Warning и Unknown. Оценки владельца не меняются. Технический допуск ничего не говорит об идентичности, пальцах, правдоподобии опор, обуви или выражении лица. После второго прохода дополнительный отчёт хранится у производной в .png.qc.json. Отсутствие такого отчёта означает отсутствие данных.

## Выбор инструментов

[MediaPipe](https://github.com/google-ai-edge/mediapipe), [MMPose с RTMPose](https://github.com/open-mmlab/mmpose) и [DWPose](https://github.com/IDEA-Research/DWPose) интересны для тела и ладоней. Лицензия кода Apache-2.0 не подтверждает права на все чекпоинты и их обучающие наборы. Для [Ultralytics](https://www.ultralytics.com/license) требуется отдельно учесть условия AGPL или коммерческого использования. [Каскад для аниме](https://github.com/nagadomi/lbpcascade_animeface) требует отдельной проверки на полуреализме. Эти варианты не устанавливались. Сегментация и VLM требуют отдельного теста качества на тех же парах и бюджета памяти. Выбран CPU YuNet для минимального пилота, без заявления о превосходстве над альтернативами.
