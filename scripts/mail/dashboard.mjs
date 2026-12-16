// Only render validated aggregate fields, never provider payloads.
export function dashboard(rows) {
  const titles = {
    ra_boost: 'Рабуста',
    gift_bitrix: 'Сертификаты · Битрикс24',
    gift_cup: 'Сертификаты · ЦУП',
  };
  const labels = {
    missing: 'Нет данных',
    review: 'Нужна сверка',
    open: 'Ждём оплату',
    snapshot: 'На дату отчёта',
  };
  const value = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 }));
  const visible = rows.filter((r) => r.paid != null);
  const total =
    visible.length === rows.length
      ? value(visible.reduce((sum, r) => sum + Math.round(Number(r.netRub) * 100), 0) / 100) + ' ₽'
      : 'Нет общей суммы';
  const date = new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ПадлхАБ · ${rows[0].campaign}</title>
<style>body{font:16px/1.5 system-ui;color:#103930;margin:5vw;background:#f5f8f6}h1{font-size:clamp(24px,4vw,48px);margin:14px 0}main{overflow:auto;background:white;border-radius:16px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:16px 12px;border-bottom:1px solid #dfece7;white-space:nowrap}th:first-child,td:first-child{text-align:left}th{font-size:14px;background:#103930;color:white}strong{color:#087356}p{max-width:920px}small{color:#536b67}</style>
<small>ПадлхАБ · Unisender / email · ${rows[0].campaign} · ${date} МСК</small>
<h1>После возвратов · ${total}</h1>
<p>Учтены подтверждённые поступления, включая частичные оплаты. Спорные операции вынесены на сверку и исключены из сумм.</p>
<main><table><thead><tr>${['Направление', 'Переходы', 'Уникальные', 'Покупки', 'Частично', 'Получено, ₽', 'Возвраты, ₽', 'Итого, ₽', 'Ожидают', 'На сверку', 'Статус'].map((s) => '<th>' + s + '</th>').join('')}</tr></thead>
<tbody>${rows.map((r) => '<tr><td>' + titles[r.content] + '<br><small>' + r.content + '</small></td>' + [r.clicks, r.unique, r.paid, r.partial, r.grossRub, r.refundRub, r.netRub, r.pending, r.review].map((n) => '<td>' + value(n) + '</td>').join('') + '<td>' + labels[r.status] + '</td></tr>').join('')}</tbody></table></main>
<p>Покупка — полностью оплаченный заказ до возвратов. Уникальные переходы считаются по получателям отдельно для каждой ссылки. Прочерк означает, что данных нет. Ноль означает, что источник проверен и подходящих записей не найдено.</p>
<small>Отчёт связывает заказ с меткой ссылки. Пересланные письма и автоматические открытия ссылок могут влиять на результаты. Данные не показывают прирост продаж относительно контрольной группы.</small></html>`;
}
