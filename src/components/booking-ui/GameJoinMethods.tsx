import type { ComponentProps } from "react";
import type { JoinSubscriptionOptions } from "../games/JoinSubscriptionOptions";
import { BookingPanel } from "./BookingPanel";
import type { BookingMethod } from "./BookingChoices";
import { gameMethods, money, storefrontMethods } from "./bookingMethods";

type Props = Pick<ComponentProps<typeof JoinSubscriptionOptions>, "options" | "preview" | "disabled" | "onRefresh"> & {
  share: number | null;
  count: number;
  label: string;
  showOffers: boolean;
  onJoin: (mode: "subscription" | "one_time", id?: string) => void;
};

export function GameJoinMethods({ options, preview, disabled, share, count, label, showOffers, onJoin, onRefresh }: Props) {
  const methods: BookingMethod[] = [{
    id: "card", title: "Полная цена", detail: `Моя доля 1/${count} стоимости`,
    value: share != null ? money(Math.round(share * 100)) : "Цена уточняется",
    confirm: label, disabled, run: () => onJoin("one_time"),
  }, ...gameMethods(options, preview.bySubscriptionId, disabled, id => onJoin("subscription", id))];
  if (showOffers && !options.length && !disabled) {
    methods.push(...storefrontMethods("game", disabled, url => window.location.assign(url), "https://padlhub.ru/ab_leto", true));
  }
  return <BookingPanel service="game" methods={methods} join extra={(
    <button type="button" className="game-summary-edit-button" onClick={onRefresh}
      disabled={disabled || preview.state === "checking"}>{options.length ? "Обновить стоимость по подпискам" : "Проверить абонементы"}</button>
  )} />;
}
