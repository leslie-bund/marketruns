import type { PaymentDispatcher } from "./dispatcher.js";
import { createPaymentsHttpApp } from "./http.js";
import type { PaymentsAppOptions, PaymentsWorker } from "./options.js";
import { handlePaymentQueue } from "./queue.js";
import type { DispatchStore } from "./store.js";

export function createPaymentsApp(
  store: DispatchStore,
  dispatcher: PaymentDispatcher,
  options: PaymentsAppOptions = {},
): PaymentsWorker {
  const http = createPaymentsHttpApp({ store, dispatcher, options });
  return {
    fetch: async (request) => http.fetch(request),
    queue: (batch) => handlePaymentQueue(store, dispatcher, batch, options),
  };
}
