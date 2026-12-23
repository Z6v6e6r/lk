# Люберцы в ЛК1 — включение бронирования

Срез на 23 декабря 2026 года. Read-only проверка Viva admin API и изменения
каталога ЛК1. Это не релиз и не разрешение на запись в Viva или на пуш в прод.

## Данные Viva

- Студия: `0ee051b1-53e2-443f-941c-9168e7b22245` — «Люберцы»,
  Московская обл, г Люберцы, ул Льва Толстого, д 2А; город в ЛК — «Люберцы».
- Координаты: 55.703206, 37.892701 (Yandex maps `https://yandex.ru/maps/-/CXwbZQk4`).
- Корты: 6 панорамных (`Корт №1`…`Корт №6`) и один `Сингл корт  №7`.
- Master-service: `fc65ba81-6fab-404f-996a-3046a661503e` — «Игра на корте Люберцы».
- Часовые видимые подуслуги:
  - `69bbd3fd-9360-450d-8275-6d8fdc5768e7` — «Игра 2 на 2 (панорамик) Люберцы», 6 000 ₽;
  - `a9407bf2-1494-447a-afd0-707203f42ca3` — «Игра 1 на 1 (сингл) Люберцы», 1 000 ₽.
- Viva также хранит скрытые 30-минутные подуслуги; end-user subServices с `showAll=true`
  отдаёт ЛК только две часовые подуслуги. Для 30 минут UI ЛК1 не имеет длительности.
- Статус студии: `showToUser=true`, `paused=false`, `onlinePaymentEnabled=true`,
  `roomRentEnabled=true`, рабочие часы 07:00–00:00 МСК.
- В Viva на 24.12 и 03.01.2027 сейчас 0 групповых занятий этой студии (в том числе
  в нефильтрованной выдаче). Включение списка станции не создаёт занятия — они
  появятся в расписании после публикации в Viva.

## Что изменено в ЛК1

- `scripts/nodered_onboarding_nodes/fn_onboarding_stations.js`: снята заглушка
  `planned-lyubertsy`; добавлены активная студия, адрес, координаты, 6+1 кортов и
  `serviceByStation` для master-service и обеих часовых подуслуг.
- `scripts/lib/gameCreatePreparationSource.mjs`: проверка каталога принимает
  10 активных станций и обе часовые подуслуги Люберец. Селектор
  `lk1CourtMasterServices` остаётся прежним (8 пар), Люберцы в него не добавлены.
- `gateway_hooks.js` и `subscription_price_preview_nodes/router.js` не менялись.
  Их `lk1CourtMasterServices` хранит один subServiceId на станцию и используется
  специальным клубом «Дружба Топократы» (6233/6180, продукт 14692232) и путями ЛК2.
  У Люберец две часовые подуслуги с разными ценами (6 000 и 1 000 ₽), поэтому
  слепое добавление панорамной подуслуги дало бы неверную цену для сингла.
  Для этих специальных путей нужен отдельный room-aware маппинг и решение владельца.
- Групповое расписание: Люберцы добавлены в `GROUP_SCHEDULE_AVAILABLE_STUDIO_IDS`
  (через `SUPPLEMENTAL_STUDIO_IDS`) и получают отдельный запрос `?date=…&studioId=…`.
- Синхронизация посещений: ID Люберец добавлен в `DEFAULT_GROUP_TRAINING_STUDIO_IDS`.
- Autojoin: добавлен алиас студии «Люберцы» (имя, «любер», «lyuber») в
  `scripts/nodered_games_nodes/fn_autojoin_apply.js`.

## Проверки

- `node --test scripts/tests/onboardingStations.nodered.test.ts scripts/tests/gameCreatePreparation.test.mjs scripts/tests/gameCreatePreparationLive.test.mjs scripts/tests/gameCreatePreparationGraph.test.mjs scripts/tests/zavidovoOpening.test.mjs scripts/tests/wholeCourtCheckout.test.mjs`
  — 44 pass, 5 skipped (live/private fixtures).
- Расширенный набор из 26 файлов вокруг станций, бронирования и расчёта цены —
  426 pass, 69 skipped, 0 fail.
- После добавления расписания/посещений/autojoin: 617 тестов — 548 pass,
  69 skipped, 0 fail (включая новые `groupScheduleApi`, `trainingVisitsSync`,
  `autojoinStationAliases`).
- `npx tsc -p tsconfig.app.json --noEmit` — OK; `npm run build` — OK (локально
  с существующими ignored env; значения env в репозиторий не входят).
- `git diff --check` — OK; scoped ESLint — 0 errors (файл onboarding в ignore).

## Что ещё проверить до выпуска

- Выпуск Node-RED и деплой — отдельное решение; live-источник на 147 должен быть
  свежим. Кандидат должен собираться существующим patcher-процессом без ручного импорта.
- Абонементные правила с явным `stationIds` не подхватят новую станцию автоматически;
  `ALL_STATIONS` подходит. Проверить published policies и исключения станции в ЦУП.
- Лунда: запись/переносы для Люберец по документации ещё не разрешены; до включения
  бронирования в ЛК подтвердить единственного writer и отсутствие двойной продажи.
- Отдельного разрешения требует любая реальная бронь или платёж для приёмки.
