# Storefront closed checkout recovery

The storefront resumes the saved payment directly. Cached counter responses may omit
`counterKey`; an explicit different counter is still rejected. Automatic authenticated
checkout stays headless, with notices shown by the subscription catalogue. Login and
required terms retain their dialogs. Every interrupted automatic flow releases its UI
root while retaining uncertain payment guards.

Monthly Friendship can release an old browser guard only when the backend returns an
exact operator reset receipt for that reference and transaction. A local PAID marker,
a different known transaction, or a different active shared attempt wins over reset.
The accepted receipt explicitly identifies an unpaid card payment whose Viva status is
`REJECTED` with `declineOutcome: EXPIRED`; this is distinct from an expiry command ACK.
A restored page only clears the closed attempt. A current trusted purchase gesture may
create once after rechecking the same displayed positive price. Other expired or
ambiguous operations continue to fail closed.

The November 11 bounded repair uses a frozen set of six old Friendship records and
preserves purchases created from 06:00 UTC onward. Provider transaction, client,
product, amount, payment ID, link, deadline, and absence of paid/refund facts were checked
before each conditional local update and again afterward. No generic rejected-card
reset or automatic future bulk reset is introduced. Private preimages, journal and
postchecks remain in the protected server operation workspace; no customer exports
belong in Git.

The Node-RED release patch reads a fresh full live flow, pins the exact confirm function
preimage and changes only that function body. Use the reviewed function-only deployment
contract and retained backup. Deploy backend receipt support before the storefront.
The static storefront release contains only its bundle and manifest and preserves the
main cabinet release. Do not clear local storage manually to bypass an unknown payment.

## Счета «Подписок на всю сеть» на /sub_hab

Варианты «РА» на 30 дней и на 7 дней выбирают разные предложения. Недельный
вариант использует товар РАбуста с условиями 7 визитов за 7 дней. Для Резидентства
и РАбуста диалог промокода сверяет расчёт Viva с ценой выбранного предложения
и повторяет расчёт по тому же аккаунту перед созданием счёта. Обычная покупка и
покупка с кодом держат общую блокировку товара и одинаковые записи попытки.
Новые записи хранят сумму в копейках, идентификатор счёта и привязку владельца.

Вычисление статуса при возврате из банка сохраняет исходную попытку. Явное
«Проверить и открыть оплату» может открыть действующую ссылку исходного счёта.
Новый контракт v4 для прямых товаров включает Резидентство, РАбуста, «Дружбу»
на 2 часа, «РА» на 30 дней и «Энергию 5». Сервер сверяет владельца, товар,
транзакцию и сумму. Фоновая проверка запрашивает v4 без ссылки. Подтверждённое
истечение архивируется в существующем журнале счётов и разблокирует покупку
после подтверждения записи Mongo. Старые попытки без суммы используют прежнюю
сверку. Для «Дружбы» со счётчиком действуют её подтверждение и квитанция снятия
блокировки. Флаг v4 не включает досрочное закрытие активной ссылки в Viva.

Для прогона на изолированном стенде используются `VITE_SUB_HAB_CHECKOUT_RECOVERY=true`
при сборке и `LK1_SUB_HAB_CHECKOUT_RECOVERY=true` на Node-RED. Для варианта
РАбуста нужен штатный `VITE_SUB_HAB_RA_BOOST_SALE=true`. Shared-пилот
`/lk-test` ограничен чтением и предварительным расчётом. Для записи требуется
выделенное тестовое подключение либо подмена Viva и банка с отключённым
внешним трафиком.

`scripts/patch_direct_checkout_recovery.mjs --prepare-sub-hab-on-orbit <fresh-live-workspace> <output>`
готовит пакет поверх распознанной ревизии графа «Орбиты». Проверяются тела,
суффиксы и топология обработки. Кандидат заменяет тела prepare, resolve, router
и archive ACK, сохраняя провода и источник Mongo. Ответ владельца счётчика
в router передаёт сумму к оплате для дополнительной сверки. Оплаченный остаток
0 принимается только для ранее привязанной транзакции. Перед установкой требуется
сверка активной ревизии, независимая проверка фактического стендового графа и
совместимости worker. Откат включает выключение флага v4 и возвращение
предыдущей пары графа и витрины по их подтверждённым ревизиям.
