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
блокировки. Контракт v5 добавляет явную команду «Отменить неоплаченную ссылку». Она
предназначена для действующих счетов с методом Viva `WIDGET`. Перед командой
сервер сверяет владельца, товар, транзакцию, сумму, счёт, ссылку и срок. Только
подтверждённое создание уникальной записи в Mongo разрешает один вызов
`POST /api/v1/transactions/{id}/expire`. Возврат из банка и повторный запрос
читают состояние исходной транзакции. При потере ответа кнопка повторной
проверки сохраняет ссылку заблокированной до подтверждения Viva. Блокировка
покупки снимается после подтверждённого терминального состояния и записи
квитанции. Параллельное подтверждение оплаты защищено условной записью.

Для естественно истёкших счетов «Дружбы» поддерживаются `SMS`, `CARD` и
`WIDGET`. По истечении срока сервер дополнительно сверяет исходную сумму,
скидку и способ оплаты. Резерв снимается запросом проверки исходного счёта
после ответа `REJECTED` с `declineOutcome: EXPIRED` без признаков оплаты или
возврата. Условное обновление сравнивает всю прочитанную запись Mongo.
Терминальный ответ браузеру выдаётся после подтверждения обновления.
Для резерва в агрегате правила описаны в [MONTHLY_FRIENDSHIP_CUSTODY.md](MONTHLY_FRIENDSHIP_CUSTODY.md).

Сборка витрины использует `VITE_SUB_HAB_CHECKOUT_RECOVERY=true` и
`VITE_SUB_HAB_CHECKOUT_CLOSURE=true`. На Node-RED нужны
`LK1_SUB_HAB_CHECKOUT_RECOVERY=true` и `LK1_SUB_HAB_CHECKOUT_CLOSURE=true`.
Кнопка и серверная отправка команды Viva дополнительно требуют
`VITE_VIVA_SUBSCRIPTION_LINK_CANCEL=true` и `LK1_VIVA_SUBSCRIPTION_LINK_CANCEL=true`
соответственно. Для выбора РАбуста нужен штатный `VITE_SUB_HAB_RA_BOOST_SALE=true`.
Пилот `/lk-test` ограничен чтением и предварительным расчётом. Изолированная
проверка использует заглушку Viva и банка, отдельную MongoDB и запрещённый
внешний трафик. Перед включением досрочной отмены нужен результат проверки
контракта `/expire` для действующего счёта подписки в выделенном тестовом
подключении Viva. При включении следует проверить старые клиенты v3/v4 и
параллельное открытие ссылки с другого устройства. Уже открытая ссылка и
запрос чтения, начатый до записи отмены, зависят от фактического закрытия
счёта у провайдера.

`scripts/patch_direct_checkout_recovery.mjs --prepare-sub-hab-on-orbit <fresh-live-workspace> <output>`
готовит пакет поверх распознанной ревизии графа «Орбиты». Проверяются тела,
суффиксы и топология обработки. Кандидат заменяет prepare, resolve, router и
archive ACK и добавляет ветку условной записи квитанции в существующую коллекцию
счётов. Проверка актуальной ревизии, установленной топологии и совместимости
worker выполняется перед выпуском. При откате сначала отключается отправка
команд Viva. Чтение v5 остаётся включённым для сверки уже начатых отмен до
получения терминального результата.

## Сверка старых покупок на /sub_hab

Витрина проверяет сохранённые попытки всех шести вариантов через ЦУП, включая старые ссылки и промокоды. При открытой вкладке или диалоге проверка повторяется каждые 30 секунд. Ответ со ссылкой запрашивается только по явной команде продолжить покупку. Подтверждённое завершение снимает только совпавшее ограничение текущего владельца. Другие аккаунты сохраняют свои попытки отдельно. Для текущих прямых покупок и управляемой месячной Дружбы требуется также подтверждение архива или снятия резерва через действующий v5.

Сначала устанавливается ЦУП с POST /api/subscriptions/checkout-status, затем виджет. При отсутствии ответа виджет сохраняет ограничение и позволяет повторную проверку. При расхождении владельца или повторной отправке покупки остановить выпуск и вернуть предыдущую версию виджета с её манифестом. Не удалять данные браузера. Пробный прогон без реальных платежей должен покрыть закрытый счёт, незавершённую сверку, успешную оплату, продолжение и недоступность сервиса.

Старые ссылки сверяются по шести точным ключам, в том числе ra_boost и residency для прямых продуктов. Подтверждение закрытия старой Дружбы выдаёт ЦУП после повторной сверки Viva и записи квитанции. Для zero- и прямых транзакций без ссылки остаётся прежняя проверка v5. Отключение новых продаж не отменяет проверку старых попыток.

## Сохранение счёта при потере ответа

На основной витрине с включённым восстановлением РА, Резидент, Энергия 5 и
Дружба 2 часа используют POST /api/subscriptions/checkout-invoice в ЦУПе.
Перед созданием витрина сохраняет один zero-UUID в двух записях аккаунта
и предложения. Этот же ключ передаётся в Idempotency-Key. При потере ответа
допустим только lookup с исходной привязкой. Прямого резервного POST в Viva нет.
И при первом открытии банка, и при повторном переходе нужна сверка UUID, товара,
владельца, суммы, состояния и срока через checkout-status. При смене сессии
или записи во время проверки ссылка не открывается. Неопределённый ответ Viva
до получения UUID и старые покупки без UUID и серверной привязки требуют
ручной сверки, кроме описанной ниже проверки Резидентства. Прежняя РАбуста остаётся на маршруте RB-05.

Для Дружбы 1 час подтверждение истечения в ЦУПе дополняется квитанцией
владельца резерва. Перед выпуском на свежем проверенном графе выполнить
`node scripts/patch_monthly_invoice_recovery.mjs WORKSPACE NEW_OUTPUT DEPLOYMENT_ID`.
Изменяются только func в piter_atomic_router_20260903 и subscription_poll_admit_20260914.
Маршруты /lk/tournaments/summer-subscription/purchase и /confirm сохраняются.
При частичном ответе после сохранения ссылки на транзакцию владелец сверяет
именно её через GET. Ответ WAITING с одной действующей картой допускает
продолжение. Снятие резерва требует отдельной проверки терминального статуса
и сохранения квитанции в операциях владельца. Отсутствие ссылки в проекции
не означает ни оплату, ни отмену.

Порядок выпуска для владельцев ЛК1 и ЦУПа — согласованная пара графа и воркера
автоотмены, ЦУП с проверкой нового контракта, затем витрина. Проверить разрешение
заголовка Idempotency-Key, флаги SUBSCRIPTION_CHECKOUT_RECOVERY и
SUBSCRIPTION_STOREFRONT_WIDGET_CREATE в ЦУПе до публикации. При дубле,
расхождении суммы или росте неизвестных результатов остановить создание,
сохранить журналы и чтение, сверить открытые счета перед откатом. Старые
вкладки используют предыдущую сборку до перезагрузки. Перенос данных не требуется.

## Резидентство с сохранённой попыткой без номера

После выпуска совместимого ЦУПа обновить витрину. Покупатель нажимает
«Проверить и открыть оплату». Для двух совпадающих записей текущего аккаунта
без номера транзакции и с положительной суммой витрина отправляет lookup
с verifyMissing=true. Если номер найден, работает обычная сверка checkout-status.
Иначе ЦУП может запросить повторную проверку через 25 минут. До повторной полной
сверки обе записи сохраняются. Только свежий ответ no-open-invoice с точной
привязкой к предложению, сумме и попытке снимает это ограничение. Для покупки
нужно отдельно нажать «Стать резидентом». Сама проверка не создаёт счёт.
Не очищать хранилище при неполном ответе. При откате вернуть предыдущую пару
скрипта и манифеста до отката ЦУПа. Проверить, что старые записи сохранились.

## Returning to a network subscription on /sub_hab

A verified active card shows the saved invoice amount. A trusted click can open the same
invoice once within 15 seconds. The account, browser records, live transaction, amount,
expiry and bank URL must still match. The secondary status action, page load and bank
return never redirect on their own. An ambiguous response preserves the attempt.
A confirmed paid or expired unpaid result releases only the corresponding records
through the existing proof checks. A new purchase requires another click.

Cards become usable independently. Missing transaction IDs back off for two minutes
after an inconclusive automatic lookup. Manual checks remain available. Only a bank
return with a known invoice uses the follow-up polling sequence on this page.
For Residency, RA Boost and two-hour Friendship, the catalogue quote can initialize
the same-page checkout. Creation still reads and compares current terms under lock.

Release with the existing storefront flags. To roll back, restore the previous
storefront bundle and its manifest together. No storage migration or provider
cancellation is required. Check the ratios of invoice lookups to creates and of
status reads to resumes without collecting payment links or customer details.
