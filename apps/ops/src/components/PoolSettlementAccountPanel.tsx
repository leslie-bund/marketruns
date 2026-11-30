import { useState } from "react";
import { Landmark, Plus } from "lucide-react";
import ConfirmDialog from "./ConfirmDialog";
import { ActionNotice, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, RefreshButton } from "./ops";
import { dateTime } from "../lib/format";
import { resolvePoolSettlementAccount, savePoolSettlementAccount } from "../lib/ops-api";
import { useResource } from "../hooks/use-resource";
import type { PoolAccountResolution, PoolSettlementAccount } from "../lib/types";

interface BankAccountInput {
  bankCode: string;
  accountNumber: string;
}

export default function PoolSettlementAccountPanel({ poolId, isAdmin }: { poolId: string; isAdmin: boolean }) {
  const resource = useResource<{ account: PoolSettlementAccount | null }>(`/ops/api/runner-pools/${encodeURIComponent(poolId)}/settlement-account`);
  const [resolving, setResolving] = useState(false);
  const [pending, setPending] = useState<{ input: BankAccountInput; resolution: PoolAccountResolution } | null>(null);
  const [notice, setNotice] = useState("");

  return <section className="detail-section"><div className="detail-section-heading"><h3>Pool Settlement Account</h3><RefreshButton loading={resource.loading} onClick={resource.refresh} /></div><ActionNotice message={notice} />
    {resource.loading && <LoadingState label="Reading Pool Settlement Account…" />}
    {resource.error && <ErrorState title="Pool Settlement Account unavailable" error={resource.error} onRetry={resource.refresh} />}
    {resource.data?.account && <DetailGrid><DetailRow label="Account name">{resource.data.account.accountName}</DetailRow><DetailRow label="Bank code">{resource.data.account.bankCode}</DetailRow><DetailRow label="Account number">{resource.data.account.accountNumber}</DetailRow><DetailRow label="Resolved">{dateTime(resource.data.account.resolvedAt)}</DetailRow><DetailRow label="Created by">{resource.data.account.createdBy}</DetailRow><DetailRow label="Created">{dateTime(resource.data.account.createdAt)}</DetailRow></DetailGrid>}
    {resource.data && !resource.data.account && <><EmptyState title="No current Pool Settlement Account" icon={<Landmark size={22} />} />{isAdmin && <button className="primary-button full-width" type="button" onClick={() => setResolving(true)}><Plus size={15} />Resolve account</button>}</>}
    {resolving && <ResolveAccountDialog poolId={poolId} onClose={() => setResolving(false)} onResolved={(input, resolution) => { setResolving(false); setPending({ input, resolution }); }} />}
    {pending && <ConfirmDialog title="Save resolved Pool Settlement Account?" description="Only the provider-resolved account can be saved. A current account cannot be replaced through this control." confirmLabel="Save account" onClose={() => setPending(null)} onConfirm={async () => { await savePoolSettlementAccount(poolId, pending.input); setPending(null); setNotice("Pool Settlement Account saved."); resource.refresh(); }}><DetailGrid><DetailRow label="Account name">{pending.resolution.accountName}</DetailRow><DetailRow label="Bank code">{pending.resolution.bankCode}</DetailRow><DetailRow label="Account number">{pending.resolution.accountNumber}</DetailRow></DetailGrid></ConfirmDialog>}
  </section>;
}

function ResolveAccountDialog({ poolId, onClose, onResolved }: { poolId: string; onClose: () => void; onResolved: (input: BankAccountInput, resolution: PoolAccountResolution) => void }) {
  const [bankCode, setBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  return <ConfirmDialog title="Resolve Pool Settlement Account" confirmLabel="Resolve with provider" onClose={onClose} onConfirm={async () => {
    const input = { bankCode: bankCode.trim(), accountNumber: accountNumber.trim() };
    if (!input.bankCode || !/^\d{4,20}$/.test(input.accountNumber)) throw new Error("Enter a bank code and a 4–20 digit account number.");
    const resolution = await resolvePoolSettlementAccount(poolId, input);
    onResolved(input, resolution);
  }}><div className="form-stack"><label>Bank code<input autoFocus required maxLength={20} value={bankCode} onChange={(event) => setBankCode(event.target.value)} /></label><label>Account number<input required inputMode="numeric" pattern="[0-9]{4,20}" autoComplete="off" value={accountNumber} onChange={(event) => setAccountNumber(event.target.value)} /></label></div></ConfirmDialog>;
}
