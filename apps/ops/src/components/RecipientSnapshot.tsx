import { maskAccountNumber, titleCase } from "../lib/format";
import type { RunRecipientSnapshot } from "../lib/types";
import { CopyValue, DetailGrid, DetailRow } from "./ops";

export default function RecipientSnapshot({ recipient }: { recipient: RunRecipientSnapshot }) {
  const accountNumber = recipient.poolSettlementAccount?.accountNumber ?? recipient.payoutAccount?.accountNumber;
  return <DetailGrid>
    <DetailRow label="Recipient">{titleCase(recipient.kind)}</DetailRow>
    <DetailRow label="Runner"><CopyValue value={recipient.runnerId} /></DetailRow>
    <DetailRow label="Pool">{recipient.poolId ? <CopyValue value={recipient.poolId} /> : "—"}</DetailRow>
    <DetailRow label="Account number">{accountNumber ? <code>{maskAccountNumber(accountNumber)}</code> : "—"}</DetailRow>
  </DetailGrid>;
}
