import type { PlatformDeliveryPayableView, RunRecipientSnapshot } from "@market-runs/proto";

export function maskRecipientAccountNumber(accountNumber: string): string {
  return accountNumber.length <= 4 ? "*".repeat(accountNumber.length) : `${"*".repeat(accountNumber.length - 4)}${accountNumber.slice(-4)}`;
}

export function maskRunRecipient(recipient: RunRecipientSnapshot): RunRecipientSnapshot {
  if (recipient.kind === "pool") {
    return {
      ...recipient,
      poolSettlementAccount: {
        ...recipient.poolSettlementAccount,
        accountNumber: maskRecipientAccountNumber(recipient.poolSettlementAccount.accountNumber),
      },
    };
  }
  return {
    ...recipient,
    payoutAccount: {
      ...recipient.payoutAccount,
      accountNumber: maskRecipientAccountNumber(recipient.payoutAccount.accountNumber),
    },
  };
}

export function maskPlatformDeliveryPayable(payable: PlatformDeliveryPayableView): PlatformDeliveryPayableView {
  return { ...payable, recipient: maskRunRecipient(payable.recipient) };
}
