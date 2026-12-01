type CashReturnPin = {
  key: string;
  generation: string;
  channel: "prod" | "dev";
  gamesIntegrity: string;
};

export function getLk1CashReturnPin() {
  if (typeof window === "undefined") return null;
  const pin = (window as Window & { __LK_CASH_RETURN_PIN__?: CashReturnPin }).__LK_CASH_RETURN_PIN__;
  if (!pin || !/^[a-f0-9]{64}$/.test(pin.key) || !/^[a-f0-9]{32}$/.test(pin.generation) || !["prod", "dev"].includes(pin.channel)
    || !/^sha384-[A-Za-z0-9+/]{64}$/.test(pin.gamesIntegrity)) return null;
  const suffix = pin.channel === "dev" ? "-dev" : "";
  return {
    key: pin.key,
    generation: pin.generation,
    gamesIntegrity: pin.gamesIntegrity,
    gamesUrl: `${window.location.origin}/lk/cash-return-assets/${pin.key}/games${suffix}.js`,
    reconcilePath: `/lk/cash-return/${pin.channel}/reconcile`,
  };
}
