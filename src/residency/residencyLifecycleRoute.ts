/** Legacy purchase links share the server-owned entry. Each bank return keeps its original owner. */
export type ResidencyLifecycleRoute = "purchase" | "return";

export function readResidencyLifecycleRoute(search: string, previewOnly = false): ResidencyLifecycleRoute | null {
  const params = new URLSearchParams(search);
  const purchase = params.getAll("buyResidency");
  const lifecycleReturn = params.getAll("phResidencyLifecycleReturn");
  const oldReturn = params.getAll("phCheckoutReturn");
  const qr = params.getAll("residency");

  if (purchase.length === 1 && (purchase[0] === "lifecycle" || purchase[0] === "1")) {
    if (lifecycleReturn.length || oldReturn.length || qr.length) return null;
    return "purchase";
  }
  if (!previewOnly && lifecycleReturn.length === 1 && lifecycleReturn[0] === "1") {
    if (purchase.length || oldReturn.length || qr.length) return null;
    return "return";
  }
  return null;
}

export function residencyLifecyclePurchaseUrl(): string {
  return "/lk_new?buyResidency=lifecycle";
}

export function legacyResidencyRecoveryUrl(): string {
  return "/lk_new?phCheckoutReturn=residency";
}
