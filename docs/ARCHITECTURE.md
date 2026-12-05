# 🏗️ ARCHITECTURE — PadlHub LK

## Общая схема

```
┌─────────────────────────────────────────────────────────────┐
│                         TILDA PAGE                          │
│  ┌──────────────────────────────────────────────────────┐   │
│  │  <div id="root">  +  <script src="bundle.js">        │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
                              │
                    ┌─────────▼────────┐
                    │   bundle.js      │  ← Vite IIFE, CSS внутри
                    │   (main.tsx)     │
                    └─────────┬────────┘
                              │
                    ┌─────────▼────────┐
                    │   MyApp.tsx      │  ← URL-маршрутизация
                    └───┬───────┬─────┘
                        │       │
              ┌─────────▼─┐  ┌──▼──────────┐
              │ AuthForm  │  │  Cabinet     │
              │ (не авт.) │  │  (авт.)      │
              └───────────┘  └──────┬───────┘
                                    │
              ┌─────────────────────▼───────────────────────┐
              │              Cabinet.tsx                      │
              │  Profile │ Bookings │ Subscriptions           │
              │  Communities │ SupportChat │ Onboarding btn  │
              └───────────────────────────────┬─────────────┘
                                              │  overlay
                    ┌─────────────────────────▼────────────────┐
                    │         Overlay Modules (remote JS)        │
                    │  games.js │ tournaments.js │ group-schedule.js │
                    │  onboarding.js                                  │
                    └──────────────────────────────────────────┘
```

---

## Слой авторизации

**Файл:** `src/context/AuthContext.tsx`

```
AuthProvider
  ├── Проверка куки {TENANT_KEY}AuthToken при старте
  ├── sendCode(phone)  → GET Keycloak /realms/prod/sms/authentication-code
  ├── login(phone, code) → POST Keycloak /realms/prod/sms/...  → устанавливает куку
  └── logout() → удаляет куку, сбрасывает состояние
```

Токен хранится в куке `{TENANT_KEY}AuthToken` (например, `iSkq6GAuthToken`).
Все запросы к API автоматически берут токен через `getCookie()`.

---

## Слой API (`src/utils/apiClient.ts` — ~5800 строк)

Единый файл с типами и функциями для всех API-вызовов.

### Два бэкенда

| Константа | URL | Назначение |
|-----------|-----|-----------|
| `API_BASE` | api.vivacrm.ru | CRM: профиль, бронирования, абонементы |
| `SERV2` | padlhub.su/seliger | Игры, чат, сообщества, поддержка, аналитика |

### Ключевые группы функций

| Группа | Функции | Назначение |
|--------|---------|-----------|
| Профиль | `apiFetchProfile`, `apiUpdateProfile` | Данные пользователя |
| Бронирования | `apiFetchBookings`, `apiCancelBooking` | История и управление записями |
| Абонементы | `apiFetchSubscriptions`, `apiBuySubscription` | Подписки клуба |
| Игры | `apiFetchPadelGames*`, `apiCreatePadelGame*` | Падел-игры и их чат |
| Сообщества | `apiFetchCommunities*` и тд | Клубные сообщества |
| Поддержка | `apiFetchSupportDialogs*`, `apiCreateSupportDialogEvent` | Диалоги со службой поддержки |
| Онбординг | `apiFetchOnboardingStations` | Данные для первого входа |
| Трансляция турнира | `apiFetchTournamentBroadcastState`, `apiSetTournamentBroadcastState` | Защищённый server-side proxy управления Android-приставкой |

### Конфликт версии при обновлении игры

`apiUpdatePadelGameRecord` отправляет PATCH без автоматического повтора и сохраняет серверные предусловия версии. После 409 выполняется одно логическое чтение без кэша и generic retry; существующий fallback GET между origin сохраняется. Исходный результат остаётся ошибкой с `data: null`, а проверенная по ID каноническая запись передаётся отдельно в `conflictRecord`. Кабинет и страница приглашения заменяют ею локальную запись, сохраняя отказ действия; старый состав не отправляется повторно с новой версией. Поздний конфликт другой игры может обновить её строку списка, но не переключает открытую игру. Неудачное чтение сохраняет исходную ошибку. Серверные CAS и проверки `expectedUpdatedAt`/`expectedRevision` остаются обязательными.

Диагностика отказов PATCH связывает build SHA исполняемого bundle, UUID логического вызова и server-only фазу конфликта; контракт, ограничения доверия и будущая активация описаны в [game-patch-409.md](diagnostics/game-patch-409.md).

### Трансляция результатов турнира

`TournamentsPage` не вызывает API приставки напрямую. Кнопка в менеджере турнира отправляет пользовательский Bearer, `tournamentId` и `stationId` на SERV2. Для Сколково, Нагатинской и Питера при start дополнительно передаётся только логический target `right_arena`, `left_arena` или `both`; реальные device UUID не входят во frontend. Сколково показывает `Правый манеж / Левый манеж / Оба`, Нагатинская показывает `Экран Корт №1 / Экран Корт №7 / Оба экрана`, Питер показывает `Экран 1 / Экран 2 / Оба экрана`. Node-RED проверяет профиль Viva, доступ к турниру и канонический station ID из сохранённого документа, разрешает `boxId` из серверной проекции настроек ЦУП, подставляет отдельный integration Bearer и только затем вызывает Android integration API.

Источник `stationId → tournamentBroadcastBoxId | tournamentBroadcastTargets` — настройки станции ЦУП. Для Node-RED настройки публикуются как `CUP_STATION_SETTINGS_JSON`. Пара из карточки ЦУП `Piter` связывается с каноническим UUID станции ЛК1. Тестовые tournament/box override разрешены только отдельными server env и не входят в frontend или flow JSON. Перед multi-screen fan-out Node-RED атомарно сохраняет bounded `starting` claim с safe intended target keys; конкурентный start не обращается к устройствам, а финальная запись выполняется CAS по server-generated operation. Для `both` отправляются две device-команды, ответы объединяются до единственного finalize; любой неполный start компенсируется stop всех intended targets. Status читает фактическое состояние каждой приставки через box-control `GET /status`, сопоставляет `tournament_id` с текущим Viva ID и синхронизирует безопасное cached-состояние. `boxId`, integration Bearer и upstream URL не сохраняются и не возвращаются.

---

## Компоненты кабинета

### `Cabinet.tsx` (~66KB — главный контроллер)
Оркестрирует всё. Загружает профиль, бронирования, подписки. Управляет какую «панель» показывать.

### `components/auth/`
| Файл | Назначение |
|------|-----------|
| `AuthForm.tsx` | Контейнер формы входа |
| `PhoneStep.tsx` | Ввод телефона |
| `CodeStep.tsx` | Ввод SMS-кода с обратным отсчётом |
| `PhoneInput.tsx` | Нормализация/форматирование номера |

### `components/cabinet/`
| Файл | Назначение |
|------|-----------|
| `Cabinet.tsx` | Главный экран (координатор) |
| `UserProfile.tsx` | Отображение профиля, уровень, баллы |
| `ProfileEditForm.tsx` | Редактирование данных профиля |
| `BookingsContainer.tsx` | Список активных бронирований |
| `BookingHistory.tsx` | История прошлых бронирований |
| `BookingCard.tsx` | Карточка одного бронирования |
| `SubscriptionsContainer.tsx` | Список абонементов |
| `SubscriptionInformation.tsx` | Детали абонемента |
| `BuySubscription.tsx` / `BuySubscroptionCard.tsx` | Покупка абонемента |
| `CommunitiesSection.tsx` | Сообщества (~124KB, самый большой компонент) |
| `SupportChatWidget.tsx` | Чат поддержки (polling каждые 12с) |
| `OnboardingModal.tsx` | Модалка онбординга |
| `TournamentsTodayModal.tsx` | Турниры на сегодня |
| `Advertisement.tsx` | Рекламный блок |
| `ButtonModele.tsx` | Кнопки навигации по секциям |

### `components/games/`
| Файл | Назначение |
|------|-----------|
| `GamesPage.tsx` | Список игр, создание, фильтрация (~299KB) |
| `GameJoinPage.tsx` | Страница принятия приглашения |

---

## Оверлей-система

`MyApp.tsx` управляет оверлеем — полноэкранным контейнером `<div id="lk-overlay">`.

```
openOverlayModule(module, src, globalName, data)
  ├── DEV: import() локального компонента
  └── PROD: loadWidget(src, globalName)
              ├── Если скрипт ещё не загружен → createScript()
              └── widget.mount({ targetId, onClose, data })
```

При закрытии: `widget.unmount()` + `root.unmount()` + очистка контейнера.

---

## Аналитика (`src/utils/analytics.ts`)

Все события отправляются на `SERV2/analytics/events`.

Каждое событие содержит: `event`, `timestamp`, `sessionId`, `tenantKey`, `page`, `device`, `user`, `payload`.

Ключевые события:
- `widget_bootstrap_started/rendered` — запуск виджета
- `auth_code_requested/sent` — отправка кода
- `module_open_requested/opened/closed` — открытие оверлей-модуля
- `payment_sync_background` — фоновая синхронизация оплаты

---

## Платёжная синхронизация (`src/utils/paymentSync.ts`)

Очередь задач в `localStorage`. При возврате с платёжной страницы (`?paymentRef=...`) или при фокусе/видимости окна — отправляет накопленные задачи подтверждения оплаты на бэкенд.

---

## Node-RED архитектура

```
Входящий запрос (HTTP / MAX-webhook)
        │
        ▼
   Node-RED Flow
        ├── fn_*_prepare.js    ← Подготовка параметров запроса
        ├── MongoDB node        ← Запрос к базе данных
        └── fn_*_response.js   ← Формирование ответа

Скрипты (scripts/nodered_*_nodes/) — исходники функций
Patch-скрипты (scripts/patch_nodered_*.mjs) — сборка/патч flow-файлов
```

### Потоки по назначению

| Поток | Ключевые операции |
|-------|-------------------|
| `games` | CRUD игр, live-рейтинги, join/leave |
| `chat` | Сообщения в игре (get/post/read) |
| `results` | Запись результатов матчей |
| `communities` | Сообщества: список, вступление, посты |
| `support` | Диалоги поддержки, SLA, аналитика |
| `max` | Webhook MAX-бота, очередь исходящих ответов |

### Partner Game Membership API v0.2

Отдельный server-only namespace `/lk/integrations/v1` не переиспользует browser/LK
авторизацию. HMAC proof связывает method/path/canonical body/timestamp/nonce/idempotency;
nonce majority-consumed до business operation. Mongo хранит canonical ownership, поэтому
DELETE может затронуть только membership того же integration client, а не игрока из LK,
Viva или админки. Real Viva adapter и новые routes default-off; deployable packet не
авторизует установку или activation. Полный контракт и схема:
`docs/PARTNER_GAME_MEMBERSHIP_API.md` и
`docs/assets/partner-game-membership-security.drawio`.

### Каноническая модель результата игры

- Источник истины для ввода результата хранится в `lk_games.resultRosterSnapshot`.
- `resultRosterSnapshot` является private backend-блоком: внутри допустимы `clientId`, `phoneNorm`, organizer binding, waitlist, historical replacements и booking context.
- Во frontend нельзя отдавать `phoneNorm`, `clientId`, `allowedPhoneNorms`, `allRelatedPhones` и raw `playerPool`.
- Для result UI backend отдает только sanitized roster c opaque `memberKey`, `displayName`, `photo`, `sourceRole`, `rosterState`.
- В одном сете всегда играют ровно 4 слота, но между сетами состав может меняться, включая substitutions из waitlist.
- Frontend отправляет только `sessionId`, `sessionRevision`, `sets` и `setPairings` по `memberKey[]`; backend сам валидирует, что каждый `memberKey` существует в snapshot.
- Legacy-поля (`metadata.teamSlots`, `metadata.playerPool`, `allRelatedPhones` и похожие) можно сохранять как compatibility data, но они не должны участвовать в runtime resolution результата.
- Расчет рейтинга выполняется backend-ом по всем distinct игрокам, которые реально участвовали в `setPairings` по сегментам сетов.
- `lk_game_result_sessions` хранит sanitized draft/session view, а `lk_game_results` хранит immutable result aggregate со snapshot-ref и рассчитанными rating segments.
- Канонический current rating и immutable history живут в CUP MongoDB (`player_rating_state` + `rating_events`); Viva custom fields являются только переходной проекцией.
- Частый `GET result/state` может проверять Bearer локально через внутренний CUP JWT verifier (`RESULT_AUTH_CUP_TARGETS=state`), не вызывая Viva `/profile`; result mutations остаются на Viva profile auth до отдельного rollout gate.
- Browser polling для незавершённого rating work использует visibility-aware `12 s` (`30 s` для `RETRYABLE`) и полностью останавливается в скрытой вкладке.

---

## Потоки данных — ключевые сценарии

### Авторизация
```
PhoneStep → AuthContext.sendCode() → Keycloak SMS
CodeStep  → AuthContext.login()   → Keycloak token → Cookie
MyApp     → Cabinet (isAuthenticated = true)
```

После успешного получения Viva/Keycloak token frontend отправляет staged-согласия на
`POST /lk/analytics/auth-consents`. Staged-запись привязана к hash конкретного OAuth `state` или
SMS-телефона; после привязки к verified `sub` доставка повторяется с bounded backoff, при `online`
и возврате вкладки. Node-RED проверяет Bearer через Keycloak `clients/userinfo`, дополнительно
fail-closed проверяет client `widget` и tenant `iSkq6G`, затем идемпотентно сохраняет серверную дату,
verified `sub`, версии и URL документов в `lk_auth_consents`.
До получения token очередь не содержит PII и переживает OAuth redirect через browser storage.

### Открытие игр
```
Cabinet.onOpenGames() 
  → MyApp.openOverlayModule("games", GAMES_BUNDLE_URL)
  → loadWidget() → script tag → window.LKWidgetGames
  → widget.mount({ targetId: "lk-overlay", data: { openGameId } })
```

### Чат поддержки
```
SupportChatWidget (mount)
  → apiFetchSupportDialogs() → выбор диалога по станции
  → apiFetchSupportDialogMessages() → история
  → setInterval(12s) → полинг новых сообщений
Отправка:
  → apiCreateSupportDialogEvent({ channel: "WEB", connector: "WEB_LK" })
```

### Обратный callback оплаты
```
URL: /lk_new?paymentRef=XYZ
MyApp (useEffect) → processPendingPaymentSyncQueue({ forcePaymentRef })
  → apiClient.confirmPayment() → удаляет ?paymentRef из URL
```
