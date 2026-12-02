export const bookingScreens = {
  "game-booking": "Создать игру",
  "game-list": "Поиск игр",
  "game-join": "Карточка игры",
  "training-booking": "Расписание тренировок",
  "training-join": "Карточка тренировки",
  "tournament-booking": "Афиша турниров",
  "tournament-join": "Карточка турнира",
  matrix: "Способы записи",
} as const;

export type BookingScreen = keyof typeof bookingScreens;
export type BookingRoute = { screen: BookingScreen; eventId: string | null; date: string | null };

export function readBookingStorefrontRoute(url: URL, paymentRefKey: string): BookingRoute | null {
  const query = url.searchParams;
  if (url.pathname.replace(/\/+$/, "") !== "/lk_new"
    || [paymentRefKey, "returnUrl", "joinGame", "gameId", "id", "openChat", "openGameId", "buyResidency",
      "phResidencyLifecycleReturn", "phResidencyReturn"].some(key => query.has(key))
    || url.hash) return null;
  const screens = query.getAll("bookingScreen");
  if (screens.length !== 1 || !Object.hasOwn(bookingScreens, screens[0])) return null;
  const event = query.getAll("eventId");
  const dates = query.getAll("date");
  return {
    screen: screens[0] as BookingScreen,
    eventId: event.length === 1 && /^[a-z\d_-]{1,128}$/i.test(event[0]) && !event[0].startsWith("demo-") ? event[0] : null,
    date: dates.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(dates[0]) ? dates[0] : null,
  };
}

export function bookingStorefrontPath(screen: BookingScreen, eventId?: string | null, date?: string | null) {
  const query = new URLSearchParams({ bookingScreen: screen });
  if (eventId) query.set("eventId", eventId);
  if (date) query.set("date", date);
  return `/lk_new?${query}`;
}
