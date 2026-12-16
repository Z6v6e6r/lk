import type { Studio } from "../../utils/apiClient";

// Only new court bookings use this list. Keep the provider data for existing games intact.
const SOCHI_ID = "233c1405-1eac-40de-8ec6-1cf7e24c9276";

export function bookingStation(station: Studio): Studio {
  return station.id === SOCHI_ID ? { ...station, isActive: false } : station;
}

export function inactiveBookingLabel(id: string) {
  return id === SOCHI_ID ? "Бронирование недоступно" : "Скоро открытие";
}
