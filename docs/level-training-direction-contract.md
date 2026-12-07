# LEVEL TRAINING: допуск по направлению

Кандидат T05 поверх LK #601. Согласование серверного контракта ведётся в [ECP #68](https://github.com/Z6v6e6r/engineering-control-plane/issues/68#issuecomment-7476961416).

## Контракт ЦУП

Существующий серверный `POST /api/internal/training-eligibility/evaluate`
получает `targetScope: "DIRECTION"`, `vivaTypeId` и обязательный положительный
`directionId`. T05 получает оба ID из проверенного серверного ответа для точного
`exerciseId`. ЦУП ищет правило по паре `(vivaTypeId, directionId)` в области
тенанта и проверяет принадлежность направления к категории GROUP. Точное
отсутствие правила для подтверждённой пары означает `UNRESTRICTED`. Действующие
записи правил по категории требуют отдельного решения при переходе.

T05 принимает `schemaVersion: 2` и проверяет совпадение `requestId`,
`tenantId`, `typeId` и `directionId`. В ENFORCE ответ v1, неизвестное или
недоступное направление и несовпадение ID останавливают новую запись.
V1 возвращает поле `directionId` и использует правило категории, поэтому
для активации нужен ответ версии направления от ЦУП. OFF и SHADOW сохраняют
действующий порядок обработки.

## Маршруты и первый эффект

- ЛК1. В графе 147 с SHA `c3c3805a` маршруты `POST /lk/subscription-bookings`
  и `POST /lk/trial-group-bookings` используют поля направления из упражнения
  в серверной обработке. В кандидате общий адаптер включается в
  `lk_subscription_booking_router_20260804`, `lk_trial_group_20261002_router`
  и `lk_level_group_local_v1_router` для `POST /lk/level-group-bookings`.
  Для новой записи он проверяет допуск до вставки операции и отправки
  транзакции или брони. У Padel Day TRAINING `pd5245_exercise_resolve` делает
  проверку до захвата слота.
- ЛК2. Публичный POST записи передаёт `trainingId` в пути и
  `dateHint` с `subscriptionId` в теле. Серверный адаптер принимает
  `providerTypeId` и `providerDirectionId` из подтверждённой цели на этапе
  подготовки ЛК1. В проверенном графе 147 маршруты
  `/lk/integrations/v1/training-registration-preparations`,
  `/lk/integrations/v1/training-registration-admissions` и
  `/lk/integrations/v1/training-registrations/:operationId` отсутствуют.
  До допуска ЛК2 требуется проверить пару при новой подготовке до возможной записи
  station membership и на свежем запросе приёма до создания записи
  `TRAINING_REGISTRATION_ADMISSION`. Повтор существующей операции сохраняет
  исходный маршрут сверки. См. [ECP #71](https://github.com/Z6v6e6r/engineering-control-plane/issues/71).

Сборщик `composeLevelGroupBookingCandidate` генерирует изменения из исходных
функций. В репозитории поставляются исходники и тесты. Проверка нового wire
контракта на ЦУП и связки ЛК2 с действующим owner остаётся отдельной стадией допуска.
