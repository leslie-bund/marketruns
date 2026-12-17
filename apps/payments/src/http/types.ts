import type { PaymentDispatcher } from "../dispatcher.js";
import type { PaymentsAppOptions } from "../options.js";
import type { DispatchStore } from "../store.js";

export interface PaymentsRouteDeps {
  store: DispatchStore;
  dispatcher: PaymentDispatcher;
  options: PaymentsAppOptions;
}
