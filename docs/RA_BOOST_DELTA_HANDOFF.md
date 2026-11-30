# РАбуста: передача дельт в основную интеграционную линию

Дата: 2026-11-30. Источник: ветка `codex/ra-boost-final-integration`, HEAD
`2f9f9249` (фиксируется этим коммитом). База патчей: `7133b914` — последний head,
на котором начата эта работа.

**Основная линия `codex/ra-boost-final-acceptance-20261130` / `53a44c3e` в этом
окружении недоступна.** Проверено: ветки нет в `Z6v6e6r/lk` (`git ls-remote`), коммиты
`53a44c3e` и `30bc828d` не находятся через API, в локальных клонах
(`project-fixed 6`, `PadlHub/lk`, residency-клоне) их нет. Поэтому патчи построены
от `7133b914` — ближайшей доступной базы, содержащей #539 и #540. Применять их нужно
к `53a44c3e`; ниже указаны зависимости и ожидаемые конфликты.

## 1. Проверка применимости

Все шесть патчей применены последовательно на чистый `7133b914` во временном
worktree: `git apply --check` — OK для каждого, итоговое дерево собирается.

```sh
git checkout -b <integration> 53a44c3e
git apply handover/ra-boost-deltas/01-standalone-contract.patch
git apply handover/ra-boost-deltas/02-standalone-release-gate.patch
git apply handover/ra-boost-deltas/03-scope-proposal.patch
git apply handover/ra-boost-deltas/04-native-ci.patch
git apply handover/ra-boost-deltas/05-graph-benefit-audit.patch
git apply handover/ra-boost-deltas/06-cup-publisher.patch
```

Порядок важен: `03` использует экспорт ограничений карточки из `01`; `04` запускает
тест из `02`; `02` использует чек ЦУП из `06`.

## 2. Дельты

### 01. STANDALONE-контракт в политике и маршруте (предпосылка гейта)

- Файлы: `scripts/ra_boost/build_terms.mjs`, `scripts/validate_ra_boost_terms.mjs`,
  `scripts/nodered_subscription_price_preview_nodes/raBoost.js`,
  `scripts/tests/raBoostTerms.test.mjs`, `scripts/tests/raBoostTermsBuild.test.mjs`.
- Что даёт: обязательный `saleMode`; `benefitRules` (8/60/30/50/50, ПРО 50% без
  бесплатного визита, первый визит группы/турнира дня) в снимке; отказ при отсутствии
  или дрейфе матрицы; экспорт подтверждённых направлений/типов карточки.
- Зависимости: нет (патч самодостаточен на `7133b914`).
- Конфликты: маловероятны; файлы принадлежат пакету #539/#540, а не платёжному ядру.
- **Ручная правка вне патча** — маршрут покупки
  (`scripts/nodered_ra_boost_checkout_nodes/router.js`), фаза `subscriptions`:

  ```js
  // было: if (!base.length) return conflict('RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  if (!base.length && config.terms.saleMode !== 'STANDALONE')
    return conflict('RA_BOOST_BASE_SUBSCRIPTION_REQUIRED');
  ```

  Файл не включён в патч намеренно: в моей ветке он содержит и платёжные исправления,
  которые в основной линии уже сделаны иначе. Переносить его целиком нельзя.

### 02. STANDALONE-only release gate

- Файлы: `scripts/ra_boost/package_release.mjs` (новый),
  `scripts/tests/raBoostReleasePackage.test.mjs` (новый),
  `scripts/tests/lk1RaBoostParity.test.mjs` (эмиссия `parity-receipt.json`).
- Что даёт: пакет отказывается собираться с `saleMode: ADDON`
  (`RELEASE_REQUIRES_STANDALONE`), `verify` отвергает чужой режим
  (`RELEASE_SALE_MODE_INVALID`); обязательный `parity-receipt.json` с
  `candidateSha256`, равным SHA упакованного графа; отказ при грязной сборке витрины
  и несовпадении SRI; отказ при расхождении чека ЦУП и terms.
- Зависимости: `01` (saleMode/benefitRules), `06` (чек ЦУП в фикстуре),
  существующие `finalize_graph.mjs`, `validate_ra_boost_terms.mjs`,
  `scripts/nginx/prepare_ra_boost_checkout.mjs`.
- Конфликты: `lk1RaBoostParity.test.mjs` может отличаться в основной линии — патч
  добавляет только блок эмиссии чека в конец теста; при конфликте перенести этот блок.

### 03. scope_proposal.mjs + инвентаризация станций и услуг

- Файлы: `scripts/ra_boost/scope_proposal.mjs` (новый),
  `scripts/tests/raBoostScopeProposal.test.mjs` (новый).
- Что даёт: `stations` — инвентаризация выгрузки Viva (станции, число услуг,
  подтверждённые направления), ничего не утверждает; `build` — предложение по явному
  списку станций; групповые тренировки и турниры только из явного `EVENTS.json`;
  отказы `UNAPPROVED_STATION`, `STATION_WITHOUT_COVERAGE`,
  `EVENT_DIRECTION_NOT_IN_EXPORT`, `EVENT_DIRECTION_NOT_CONFIRMED`, `SCOPE_DUPLICATE`.
- Зависимости: `01` (экспорт `RA_BOOST_DIRECTION_IDS`/`RA_BOOST_TYPE_IDS`).
- Конфликты: нет, файлы новые.

### 04. Обязательный нативный CI

- Файлы: `.github/workflows/lk1-subscription-enforcement.yml` (шаг
  `check_ra_boost_stand` + три строки в списке матрицы), `package.json` (скрипты),
  `scripts/tests/support/raBoostStand.mjs` (новый), `scripts/tests/raBoostStand.test.mjs`
  (новый).
- Что даёт: настоящий Node-RED 4.0.9 + изолированный MongoDB 27019; 16 сценариев
  покупки/оплаты/активации/рестарта/конкурентности/UNKNOWN/отключения продаж/истечения/
  возврата/заморозки/повторной покупки/standalone-режима; шаг зарегистрирован как
  `check_ra_boost_stand` (категория `app`), поэтому пропуск или падение блокирует гейт.
- **Зависимость, критичная для приёмки:** стенд предполагает, что `prepare` входит в
  `router`, а не в HTTP-узел. На `7133b914` проводка была
  `prepare → http` (дефект ревью #544). Проверено фактически: в применённой базе
  `prepare.wires = [[http],[response]]`, в моей ветке — `[[router],[response]]`.
  Если в `53a44c3e` проводка не исправлена, шаг упадёт — это корректный сигнал, а не
  флейк. Патч `04` проводку не меняет.
- Конфликты: `.github/workflows/...` и `package.json` почти наверняка разойдутся
  текстуально; при конфликте переносить блок шага и три строки списка вручную.
- Требования: `node-red@4.0.9` (ставится шагом), `mongodb` из lock-файла.

### 05. verify_graph_benefits.mjs и тесты

- Файлы: `scripts/ra_boost/verify_graph_benefits.mjs` (новый),
  `scripts/tests/raBoostGraphBenefits.test.mjs` (новый), строка в матрице CI.
- Что даёт: исполняет правила из самого графа (два писателя бронирования + роутер
  цены) и сравнивает РАбусту с обычным РА: план, первые бесплатные визиты, денежная
  скидка ПРО; отдельно проверяет наличие план-правила. Отказ при неполном наборе
  хелперов, другом плане, отсутствии писателя или правила.
- Зависимости: `typescript` (devDependency, уже есть).
- Конфликты: нет, файлы новые.

### 06. Изолированный публикатор ЦУП (зависимость 02)

- Файлы: `scripts/ra_boost/publish_policy.mjs`, `scripts/tests/support/isolatedCup.mjs`,
  `scripts/tests/raBoostCupPublication.test.mjs` (все новые).
- Что даёт: публикация только в изолированный ЦУП, пересчёт дайджестов на стороне ЦУП,
  отказ при непроверенном SKU, дрейфе матрицы льгот и несовпадении read-back,
  остановка/восстановление продаж.
- Зависимости: `01` (benefitRules).
- Конфликты: нет, файлы новые. Если в основной линии уже есть свой публикатор —
  исключить `06` и адаптировать фикстуру `02`.

## 3. Сознательно НЕ передаётся

- Платёжные исправления (10 замечаний #544): `router.js`, `contract.js`,
  `zeroCheckoutPayment.ts`, `raBoostCommercialContract.ts`,
  `patch_nodered_ra_boost_checkout.mjs`, `raBoostCheckout.test.mjs`,
  `subscriptionStorefrontPromo.test.ts`. В основной линии они уже сделаны
  (`30bc828d`); перенос целиком вернул бы конфликт и риск регрессии.
- `saleMode`-фикстуры в `raBoostCheckout.test.mjs` и `scripts/lk-pilot/*`: добавить
  вручную к существующим фикстурам основной линии (`saleMode: 'ADDON'` для базовой,
  отдельный `standaloneTerms` для standalone-сценария).

## 4. Состояние тестов на HEAD 2f9f9249 (LOCAL)

| Набор | Результат |
| --- | --- |
| `test:ra-boost-checkout` (реальный MongoDB) | 36/36 |
| `test:ra-boost-terms` | 8/8 |
| `test:ra-boost-commercial` | 10/10 |
| `test:ra-boost-cup` | 6/6 |
| `test:ra-boost-scope` | 5/5 |
| `test:ra-boost-graph-benefits` | 4/4 |
| `test:ra-boost-stand` | 16/16 |
| `test:ra-boost-release` | 7/7 |
| `test:subscription-critical-matrix` | 152/152 |
| `tsc -b`, ESLint | чисто / 0 ошибок |

CI на `2f9f9249` запущен не был завершён: прогоны отменены, чтобы не занимать
раннеры основной линии. Предыдущий полностью зелёный прогон этой ветки —
`996b5408` (LK1 exact-head + monthly MongoDB; в гейте уже был шаг нативного стенда).

## 5. Границы доказательств

- Граф из 5 831 узла (`sha256 112b6959…`) **не** является утверждённым релизным
  baseline. Аудит его правил — сведение о генерации, а не приёмка.
- Аудит извлечённых функций **не** доказывает фактическую запись бронирования.
  Создание игры, присоединение, тренировка, турнир, бесплатный визит, доплата, лимит и
  ПРО по-прежнему требуют прогона на точном графе.
