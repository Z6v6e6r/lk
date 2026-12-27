import { randomBytes } from 'node:crypto';

const windowMs = 30 * 60_000;
const nonce = () => randomBytes(12).toString('hex');
const button = (text, payload) => [{ type: 'callback', text, payload }];
const keyboard = buttons => [{ type: 'inline_keyboard', payload: { buttons } }];
const status = {
  OPEN: 'Открыто', IN_PROGRESS: 'В работе', WAITING_USER: 'Ждём вашего ответа',
  WAITING_DEVELOPMENT: 'Передано разработчикам', RESOLVED: 'Решено',
};

export function recipientCallback(raw, botId) {
  const { callback, message } = raw;
  const payload = callback?.payload;
  if (typeof payload !== 'string' || !payload.startsWith('to:')) return;
  const match = /^to:([a-f0-9]{64}):([a-f0-9]{24}):(change|station|cancel|next|prev|hide[0-4]|[0-4])$/.exec(payload);
  const subject = String(callback.user?.user_id);
  const chat = String(message?.recipient?.chat_id);
  const prompt = message?.body?.mid;
  const sentAt = callback.timestamp ?? raw.timestamp;
  if (!match || message?.recipient?.chat_type !== 'dialog' || message.sender?.is_bot !== true
    || String(message.sender.user_id) !== botId || callback.user?.is_bot !== false
    || (message.recipient.user_id != null && String(message.recipient.user_id) !== subject)
    || !/^[1-9]\d{0,18}$/.test(subject) || !/^[1-9]\d{0,18}$/.test(chat)
    || typeof prompt !== 'string' || !prompt || !Number.isSafeInteger(sentAt) || sentAt <= 0
    || [callback.user.user_id, message.recipient.chat_id, message.sender.user_id, message.recipient.user_id]
      .some(value => typeof value === 'number' && !Number.isSafeInteger(value))) throw Error('INVALID_RECIPIENT_CALLBACK');
  const [, key, token, action] = match;
  return { subject, chat, sentAt, control: { key, token, action, prompt } };
}

function menuMessage(record, tickets, more) {
  const { token, page } = record.menu;
  const prefix = 'to:' + record.key + ':' + token + ':';
  const buttons = [button('Написать на станцию', prefix + 'station')];
  const lines = [record.routeNotice, record.cupTicketMessage.unsupported
    ? 'В поддержку можно отправить только обычный текст до 4000 символов. Это сообщение можно отправить на станцию или отменить.'
    : record.cupTicketMessage.control
    ? 'Кому отправлять следующие сообщения?' : 'Куда отправить ваше сообщение?'];
  for (const [i, ticket] of tickets.entries()) {
    const title = ticket.subject.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim();
    lines.push(ticket.number + ' · ' + title + ' (' + status[ticket.status] + ')');
    buttons.push([
      { type: 'callback', text: ticket.number + ' · ' + [...title].slice(0, 30).join(''), payload: prefix + i },
      { type: 'callback', text: '✕ Убрать', payload: prefix + 'hide' + i },
    ]);
  }
  if (tickets.length) lines.push('✕ убирает обращение только из вашего списка в MAX.');
  if (!tickets.length && (page || more)) lines.push('На этой странице больше нет обращений.');
  if (page) buttons.push(button('Назад', prefix + 'prev'));
  if (more) buttons.push(button('Ещё обращения', prefix + 'next'));
  buttons.push([{ type: 'link', text: 'Создать обращение', url: 'https://stg-support.tsup.space/intake' }]);
  buttons.push(button('Отмена', prefix + 'cancel'));
  return { text: lines.filter(Boolean).join('\n\n'), attachments: keyboard(buttons) };
}

const same = (a, b) => a?.subject === b.subject && a.chat === b.chat;
const active = (p, sentAt) => p?.target && sentAt >= p.since && sentAt < p.until && Date.now() < p.until;
const contact = m => m.subject + '/' + m.chat;

// The single dispatcher persists the decision on the original inbox item before
// any external write. A callback can consume only its own prompt, once.
export class Recipients {
  constructor(inbox, bridge, station, stopped) {
    Object.assign(this, { inbox, bridge, station, stopped });
  }
  preference(m) { return this.inbox.preferences.get(contact(m)); }
  remember(r, target, previous) {
    const m = r.cupTicketMessage;
    const current = this.preference(m);
    if (previous && current?.token !== previous.token) return;
    const now = Date.now();
    r.preference = {
      version: (current?.version ?? 0) + 1, target,
      token: previous?.token ?? nonce(), since: previous?.since ?? (r.chosenAt ?? m.sentAt),
      until: (previous ? Math.max(previous.until - windowMs, Math.min(now, m.sentAt)) : now) + windowMs,
      key: previous?.key ?? r.key, prompt: previous?.prompt,
    };
  }
  async notify(r, message) {
    if (this.stopped()) {
      if (r.preference?.target) {
        r.phase = 'DELIVERED';
        this.inbox.write(r);
      }
      return;
    }
    r.phase = 'DISPATCH_INTENT';
    this.inbox.write(r);
    let mid;
    try {
      mid = await this.bridge.present(r.cupTicketMessage, message, this.stopped);
      if (!mid) throw Error('RECIPIENT_HINT_UNCONFIRMED');
    } catch {
      r.phase = 'REVIEW';
      r.reason = 'UNKNOWN_RECIPIENT_HINT';
      this.inbox.write(r);
      return;
    }
    if (r.menu) r.menu.prompt = mid;
    if (r.preference?.target) r.preference.prompt = mid;
    r.phase = r.menu ? 'WAITING' : 'DELIVERED';
    this.inbox.write(r);
  }
  async chosen(r) {
    if (r.previous) {
      this.remember(r, r.target, r.previous);
      r.phase = 'DELIVERED';
      this.inbox.write(r);
      return;
    }
    this.remember(r, r.target);
    const recipient = r.target.number ? 'поддержка по обращению ' + r.target.number : 'администратор станции';
    const sent = r.cupTicketMessage.control ? '' : 'Сообщение отправлено. ';
    await this.notify(r, { text: sent + 'Получатель — ' + recipient +
      '. Запомню выбор на 30 минут после последнего сообщения. Изменить его можно кнопкой ниже или командой /recipient.',
      attachments: keyboard([button('Сменить получателя', 'to:' + r.key + ':' + r.preference.token + ':change')]) });
  }
  async removePrompt(m, mid) {
    // Cleanup is independent of delivery. Never retry a choice on a missing MAX receipt.
    try { await this.bridge.removePrompt(m, mid, this.stopped); }
    catch { console.warn('MAX_RECIPIENT_PROMPT_DELETE_UNCONFIRMED'); }
  }
  async control(r) {
    const m = r.cupTicketMessage;
    const { action, key, token, prompt } = m.control;
    const current = this.preference(m);
    if (action === 'change' || action === 'command') {
      if (action === 'change' && (!current?.target || current.token !== token || current.key !== key || current.prompt !== prompt)) {
        return this.expired(r);
      }
      this.remember(r, null);
      r.page = 0;
      this.inbox.write(r);
      if (action === 'change') await this.removePrompt(m, current.prompt);
      return this.route(r);
    }
    const original = this.inbox.index.has(key) && this.inbox.read(key);
    const menu = original?.menu;
    if (!same(original?.cupTicketMessage, m) || original.phase !== 'WAITING' || !menu
      || menu.token !== token || menu.prompt !== prompt || menu.expires <= Date.now()) return this.expired(r);
    if (original.cupTicketMessage.control && original.preference?.version !== current?.version) return this.expired(r);
    if (action === 'cancel') {
      original.phase = 'IGNORED';
      original.ignored = 'RECIPIENT_CANCELLED';
    } else {
      original.menuAction = action;
      if (action === 'next' && menu.more) original.page = menu.page + 1;
      else if (action === 'prev' && menu.page) original.page = menu.page - 1;
      else {
        const hide = action.startsWith('hide');
        const target = action === 'station' ? { station: true } : menu.targets[hide ? action.slice(4) : action];
        if (!target) return this.expired(r);
        if (hide || this.inbox.hiddenTickets.get(contact(m))?.has(target.id)) {
          // Persist the dismissal together with consumption of the prompt. A second
          // waiting menu for this chat may still have the same ticket on screen.
          if (hide) (original.hiddenTickets ??= []).push(target.id);
          original.routeNotice = 'Обращение убрано из вашего списка.';
          original.page = menu.page;
        } else {
          original.target = target;
          original.chosenAt = m.sentAt;
        }
      }
      original.phase = 'QUEUED';
    }
    delete original.menu;
    this.inbox.write(original);
    await this.removePrompt(m, menu.prompt);
    if (action === 'cancel') return this.notify(r, { text: 'Отменено. Сообщение не отправлено.' });
    r.phase = 'DELIVERED';
    this.inbox.write(r);
  }
  expired(r) {
    return this.notify(r, { text: 'Кнопка больше не действует. Используйте последнее меню или команду /recipient.' });
  }
  async visiblePage(r, result) {
    const m = r.cupTicketMessage;
    const hidden = this.inbox.hiddenTickets.get(contact(m));
    let page = r.page;
    // Keep CUP offsets stable. Bound the work of a single dispatcher tick even
    // when an entire run of pages has been dismissed.
    for (let skipped = 0; ; skipped++) {
      if (result.outcome !== 'menu' || !hidden || m.unsupported) return result;
      result.tickets = result.tickets.filter(t => !hidden.has(t.id));
      const backwards = r.menuAction === 'prev';
      if (result.tickets.length || (backwards ? !page : !result.more) || skipped >= 4 || this.stopped()) {
        r.page = page;
        return result;
      }
      page += backwards ? -1 : 1;
      result = await this.bridge.list(m, page);
    }
  }
  async route(r) {
    const m = r.cupTicketMessage;
    if (this.stopped()) return;
    if (m.control && r.page === undefined && !r.target) return this.control(r);
    if (!m.control && !r.target && r.page === undefined) {
      const current = this.preference(m);
      if (active(current, m.sentAt) && this.inbox.hiddenTickets.get(contact(m))?.has(current.target.id)) {
        this.remember(r, null);
        r.routeNotice = 'Обращение убрано из вашего списка. Выберите получателя заново.';
        r.page = 0;
      } else if (active(current, m.sentAt) && (!m.unsupported || (current.target.station && !m.quoted))) {
        r.target = current.target;
        r.previous = current;
      } else r.page = 0;
      this.inbox.write(r);
    }
    if (r.target) {
      if (r.target.station) {
        const result = await this.station?.recipientStation({ userId: m.subject, chatId: m.chat });
        if (!result) {
          r.routeNotice = 'Сначала выберите станцию командой /station, затем нажмите «Написать на станцию» здесь.';
        } else if (m.control) return this.chosen(r);
        else {
          r.cupTicketOutcome = 'legacy';
          this.inbox.write(r);
          return;
        }
      } else {
        const outcome = await this.bridge.select(m, r.target.id);
        if (outcome === 'stored' || outcome === 'available') return this.chosen(r);
        r.routeNotice = 'Обращение больше недоступно. Выберите получателя заново.';
      }
      if (r.previous && this.preference(m)?.token === r.previous.token) this.remember(r, null);
      delete r.target;
      delete r.previous;
      r.page = 0;
      this.inbox.write(r);
    }
    let result = await this.bridge.list(m, r.page);
    // Only the unfiltered first response can establish that there are no open
    // tickets. Hiding options must never authorize delivery to the station.
    if (!m.control && !r.menuAction && !m.quoted && !r.routeNotice && !r.page
      && !(m.unsupported && active(this.preference(m), m.sentAt))
      && (['unmatched', 'stale'].includes(result.outcome)
        || (result.outcome === 'menu' && !result.tickets.length && !result.more))) {
      r.cupTicketOutcome = 'legacy';
      this.inbox.write(r);
      return;
    }
    result = await this.visiblePage(r, result);
    if (result.outcome !== 'menu') return this.notify(r, { text: 'Не удалось подтвердить обращения. Сообщение не отправлено.' });
    if (m.unsupported) {
      result.tickets = [];
      result.more = false;
    }
    r.menu = { token: nonce(), expires: Date.now() + windowMs, page: r.page, more: result.more,
      targets: result.tickets.map(({ id, number }) => ({ id, number })) };
    await this.notify(r, menuMessage(r, result.tickets, result.more));
  }
}
