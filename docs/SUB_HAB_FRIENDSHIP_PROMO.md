# Промокод обычной месячной «Дружбы» на /sub_hab

Владелец: PadlHub LK. Аудитория: покупатели обычной месячной «Дружбы».
Кнопка «у меня есть промокод» открывает существующий диалог входа, ввода кода,
проверки скидки и подтверждения итоговой цены. Годовая «Дружба» и клубные варианты
не получают нового платёжного маршрута. Полностью бесплатная покупка этим новым
маршрутом не поддерживается: перед созданием транзакции требуется положительная сумма.

Обычная покупка сохраняет counter gateway. Покупка с кодом проходит тот же
`POST /lk/tournaments/summer-subscription/purchase`, включая admission, остаток,
дневную квоту и существующую регистрацию/подтверждение оплаты. Обе кнопки используют
общий product/phone lock; после неоднозначной отправки promo сохраняется блокировка
повтора. Только явный ответ `promoAttempt` с `schemaVersion: 1`,
`providerAttempted: false` и совпадающим `paymentRef` снимает её после отказа до create.
Код и телефон в новом локальном marker не сохраняются.

## Контракт и источники

- `GET /lk/tournaments/summer-subscription/status?counterKey=friendship` возвращает
  `promoCodeSupported: true` только при включённом серверном
  `summer_subscription_friendship_promo_enabled`.
- Purchase принимает `promoCode` (непустая строка до 100 символов) и
  `expectedPromoQuote: { productId, sumMinor, discountMinor, toPayMinor }` только для
  обычной месячной `friendship`. Все суммы — целые копейки; сумма и скидка сверяются
  с продуктом и свежим Viva preview, а не становятся ручной скидкой в create.
- Диалог использует существующий end-user Viva `POST /transactions/preview`.
  Node-RED перед create проверяет admin Viva `POST /api/v1/transactions/preview`
  с методом `WIDGET`, затем отправляет ровно один `POST /api/v1/transactions`
  с тем же кодом и методом. `discount` в строке продукта не задаётся.
- Ответ create должен содержать transaction id, ссылку банка и точную согласованную
  `toPay`. Для promo отключён legacy fallback повторного create с другим методом.
- Возврат банка использует существующий `summerPaymentRef` и штатный confirm.

Изменённые function sources:

- `fn_tournament_subscription_purchase_prepare.js`
- `fn_tournament_subscription_purchase_limit.js`
- `fn_tournament_subscription_purchase_router.js`
- `fn_tournament_subscription_status_response.js`

Генерируемые flow/import JSON не менялись. Сборка/выкладка backend требует свежего
live preimage и отдельного focused source-driven кандидата по действующим правилам
Node-RED; нельзя выкладывать целый stale локальный flow.

## Граница готовности и остановка

Флаг по умолчанию выключен. До включения обязательна проверка реального контракта
admin preview (endpoint, поля `sumKopecks/discountKopecks/toPayKopecks`, единицы и `WIDGET`).
Сравнение с end-user preview возможно под реальной клиентской сессией. Эти live проверки в данной
сессии не выполнены: публичный API и SSH сервера 147 недоступны. Реальная покупка
не выполнялась. Успех VM-тестов не подтверждает доступность provider endpoint.

Порядок разрешённого будущего выпуска: проверенный контракт provider -> свежий live
preimage -> focused backend candidate/review -> согласованная выкладка backend ->
публикация чистого frontend artifact -> отдельное включение флага -> проверка
status/диалога и наблюдение. Merge, deploy и изменение флага требуют отдельной
авторизации в соответствии с AGENTS.md.

Сигнал остановки: несовпадение цены, отсутствие capability, ошибка preview или
неоднозначный create. Метод остановки: выключение
`summer_subscription_friendship_promo_enabled`; повторная отправка неподтверждённой
покупки запрещена. Выключение флага не отменяет уже созданные транзакции.
Существующая legacy гонка между проверкой остатка и записью резерва не исправляется
этим изменением; прямого обхода gateway новый promo маршрут не добавляет.

## Проверки и изменённые файлы

Локально: `npm run build` (prod/dev, публичные VITE-настройки существующего checkout),
`npx tsc -b`, обе сборки `build:subscription-storefront`, scoped ESLint,
`git diff --check`. Профильные promo/storefront/Node-RED тесты пройдены.
Первый локальный проход critical matrix обнаружил три несовпадения исторических source pins:
добавлен отдельный successor, исторический error patch проверяется на его
immutable candidate; исправленные historical/source-chain проверки пройдены.
Private live-preimage composition, provider preview и реальные платежи не проверены.
В браузере на подставных API проверены desktop/390 px: auth gate, открытие
диалога, применение, итоговая цена, сброс quote после изменения текста и закрытие
с восстановлением фокуса. Платёжный create в браузере не вызывался.

Изменения:

- `docs/SUB_HAB_FRIENDSHIP_PROMO.md`
- `scripts/lib/subscriptionSourceGenerationPins.mjs`
- `scripts/nodered_games_nodes/fn_tournament_subscription_purchase_limit.js`
- `scripts/nodered_games_nodes/fn_tournament_subscription_purchase_prepare.js`
- `scripts/nodered_games_nodes/fn_tournament_subscription_purchase_router.js`
- `scripts/nodered_games_nodes/fn_tournament_subscription_status_response.js`
- `scripts/subscription_friendship_promo_generation.json`
- `scripts/tests/lk1ErrorSourceFixes.test.mjs`
- `scripts/tests/subscriptionPaymentPolling.test.mjs`
- `scripts/tests/subscriptionPromoCode.test.ts`
- `scripts/tests/subscriptionStorefront.test.ts`
- `scripts/tests/tournamentSubscriptionSalesCandidate.test.mjs`
- `src/components/subscription-storefront/SubscriptionPage.tsx`
- `src/components/subscription-storefront/SubscriptionPromoCodeDialog.tsx`
- `src/components/subscription-storefront/catalog.ts`
- `src/components/subscription-storefront/payment.ts`
- `src/components/subscription-storefront/promoCodePayment.ts`
- `src/utils/apiClient.ts`

CI на первом commit подтвердил полную critical regression matrix. В следующем
шаге обнаружены ещё два source-generation/topology несовпадения. Новый hash
роутера добавлен в существующий guard: function-only композиция по-прежнему
запрещена, старый unified production candidate остаётся UNBOUND. Целевые
13 тестов и scoped ESLint после исправления пройдены.

Дополнительно изменены:

- `scripts/lib/piterAtomicTopologyContract.mjs`
- `scripts/tests/lk1SubscriptionEnforcementCandidate.test.mjs`
- `scripts/tests/piterAtomicTopologyContract.test.mjs`

## Проверка реального API 2026-10-23

Доступ к 147 восстановлен через существующий SOCKS `127.0.0.1:17892`;
настройки сети, SSH и сервера не менялись. Свежий live preimage: 4857 узлов;
все четыре исходные функции совпадают с закреплёнными preimage hashes.
Сервисный GET Viva подтвердил точный monthly product: стоимость 980000 копеек,
срок 30 дней. Авторизованный `POST /api/v1/transactions/preview` с `WIDGET`
и синтетическим нескидочным кодом ответил 200: `sumKopecks=980000`,
`discountKopecks=0`, `toPayKopecks=980000`, строка exact product совпала.
Short aliases отсутствуют. Backend исправлен для реальных `*Kopecks` и
сохранения отказа при противоречивых/нецелых/отрицательных суммах.
Проверка реальной скидки и parity admin/end-user preview требует действующий
код; запрос действующего кода отправлен владельцу. Create не вызывался.

## Продолжение выпуска 2026-10-30

Владелец явно разрешил проверку предоставленного кода, merge PR226 и выкладку
на `/sub_hab`. Новый read-only live pull: 4857 узлов. Admin Viva preview с
предоставленным кодом и `WIDGET` подтвердил 980000 / 147000 / 833000 копеек
(исходная стоимость / скидка / к оплате), exact monthly product, count=1, источник
скидки PROMO. Транзакция не создавалась. Сервисный JWT на end-user preview получил
428 Precondition Required: авторизованный клиентский сценарий этим токеном не
проверяется; проверка под реальной клиентской сессией остаётся отдельным evidence.

При интеграции сохранены изменения нового main, включая R03 background fail
routing и editor-pause lease guard в deploy runtime. Цепочка исходников теперь
ERROR -> R03 -> PROMO; исторические hashes не переписаны. Исторический R03 patcher
получил явный offline sourceTexts для повторения его старого кандидата и по
умолчанию отвергает новый promo source.

В live установлены прежние router/confirm источники. Ограниченная выкладка
четырёх функций включает независимое R03 подавление фонового HTTP-error ответа
в router; это не меняет shared state, квоты, запросы Viva или atomic handshake.
Confirm, atomic graph и остальные функции сохраняются из свежего live. Отдельная
проблема фонового ответа старого confirm этим выпуском не закрывается.

Принятая граница acceptance: положительный admin preview доказывает применимость
кода к exact product и денежный результат; неизменённый end-user helper использует
клиентскую сессию, которой сервисный JWT не является. Ответ428 не объявляется
успешным end-user тестом. Выпуск допустим с открытым клиентским evidence: если
end-user preview откажет, UI прекратит оформление до create; сервер отдельно
сверяет точную согласованную сумму перед create. Реальные покупки не требуются
для безопасной проверки публикации поля; успешная оплата не заявляется.

## Месячная «Дружба» со скидкой. Восстановление после сбоя создания

Владелец операции — ЛК1. Покупатель на /sub_hab подтверждает итоговую цену.
Функция composeMonthlyFriendshipPromo из scripts/compose_monthly_friendship_promo.mjs
готовит из проверенного снимка 147 кандидат и контракт для трёх функций Node-RED.
Старые поколения остаются воспроизводимыми. Изменение исходников само по себе
не меняет действующий граф.

- На POST /lk/tournaments/summer-subscription/purchase подготовитель 91dded2dc8cfebe4
  использует SMS для промокода, как при обычной покупке через административный API.
  Предварительный расчёт и единственный запрос создания передают одинаковый метод,
  товар и промокод. Скидку вычисляет Viva. Смена метода после отправки запрещена.
- piter_atomic_router_20260903 сохраняет код HTTP 4xx/5xx при совпадении адресов
  и отсутствии транспортной ошибки. Неопределённый результат сохраняет резерв.
  При частичном 201 с номером счёта действует прежняя сверка через GET.
- На POST /lk/tournaments/summer-subscription/confirm функция ca022fd14027a5b0
  отдаёт VERIFIED_NO_INVOICE только для отдельной попытки, которую оператор уже
  сверил и атомарно вывел из текущей квоты. Архив сохраняет исходные _id и paymentRef,
  использует суффикс :no-invoice у inventoryId и блокирует повтор старого запроса.
  Обычный FAILED, отсутствие номера или истечение времени такой квитанции не дают.
- Витрина при недоступном статусе ЦУП сверяет эту квитанцию под обеими блокировками
  с неизменившейся парой записей владельца, товаром и суммой. После снятия блокировки
  покупатель заново вводит код и подтверждает цену. Автоматического создания нет.

Порядок выпуска после согласования — свежая проверка графа, согласованный с воркером
кандидат, затем отдельная сборка витрины. При изменении исходного графа остановить
сборку кандидата до проверки дельты. При новом неопределённом результате остановить
приёмку и сверить журнал с Viva без повторного POST. Возврат к предыдущим версиям
требует проверки состояния операций и совместимости воркера. История платежей,
архивы и уже выданные права сохраняются.
