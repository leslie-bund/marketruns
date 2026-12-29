export async function seedEligibleInternalRunner(client, input: {
  prefix: string;
  runnerId: string;
  marketIds: string[];
  now: number;
  sharePoolFrom?: string;
}) {
  const iso = (value: number) => new Date(value).toISOString();
  const { prefix, runnerId, marketIds, now, sharePoolFrom } = input;
  const poolPrefix = sharePoolFrom ?? prefix;
  const associationId = `${poolPrefix}-association`;
  await client`INSERT INTO participant_profiles (participant_id,role,display_name,kyc_status,id_document_type,id_document_hash,created_at,updated_at) VALUES (${runnerId},'runner',${runnerId},'verified','nin',${`${prefix}-document-hash`},${iso(now)},${iso(now)})`;
  await client`INSERT INTO participant_capabilities (id,participant_id,capability,admission,runner_kind,created_at,updated_at) VALUES (${`${prefix}-capability`},${runnerId},'runner','admitted','internal',${iso(now)},${iso(now)})`;
  if (!sharePoolFrom) await client`INSERT INTO rider_associations (id,legal_name,contract_ref,status,contact_name,contact_phone,created_at,updated_at) VALUES (${associationId},${`${prefix} Association`},${`${prefix}-contract`},'contracted','Test Contact','0000000000',${iso(now)},${iso(now)})`;
  for (const [index, marketId] of marketIds.entries()) {
    const suffix = `${prefix}-${index}`;
    const poolId = `${poolPrefix}-${index}-pool`;
    await client`INSERT INTO internal_runner_applications (id,participant_id,rider_association_id,market_id,status,submitted_at,reviewed_by,reviewed_at) VALUES (${`${suffix}-application`},${runnerId},${associationId},${marketId},'approved',${iso(now)},'ops:test',${iso(now)})`;
    if (!sharePoolFrom) await client`INSERT INTO runner_pools (id,market_id,rider_association_id,name,active,approved_by,approved_at,created_at,updated_at) VALUES (${poolId},${marketId},${`${prefix}-association`},${`${suffix} Pool`},true,'ops:test',${iso(now)},${iso(now)},${iso(now)})`;
    await client`INSERT INTO runner_pool_memberships (pool_id,runner_id,market_id,active,joined_at,created_at,updated_at) VALUES (${poolId},${runnerId},${marketId},true,${iso(now)},${iso(now)},${iso(now)})`;
    if (!sharePoolFrom) await client`INSERT INTO pool_settlement_accounts (id,pool_id,bank_code,account_number,account_name,resolved_at,created_by,created_at) VALUES (${`${suffix}-account`},${poolId},'000',${String(index + 1).padStart(10, "0")},'Synthetic Runner Pool',${iso(now)},'ops:test',${iso(now)})`;
  }
}

export function freshRunnerPresence(now: number) {
  return {
    read: async () => ({
      heartbeatAt: now,
      location: { latitude: 6.5, longitude: 3.3, accuracyMeters: 1, observedAt: now },
      batteryLevel: 100,
      batteryObservedAt: now,
      expiresAt: now + 60_000,
    }),
  };
}

export async function cleanupEligibleInternalRunner(client, prefix: string, runnerId: string, options: { sharedPool?: boolean } = {}) {
  if (!options.sharedPool) await client`DELETE FROM pool_settlement_accounts WHERE id LIKE ${prefix + "-%-account"}`;
  await client`DELETE FROM runner_pool_memberships WHERE runner_id = ${runnerId}`;
  if (!options.sharedPool) await client`DELETE FROM runner_pools WHERE id LIKE ${prefix + "-%-pool"}`;
  await client`DELETE FROM internal_runner_applications WHERE participant_id = ${runnerId}`;
  if (!options.sharedPool) await client`DELETE FROM rider_associations WHERE id = ${prefix + "-association"}`;
  await client`DELETE FROM participant_capabilities WHERE participant_id = ${runnerId}`;
  await client`DELETE FROM participant_profiles WHERE participant_id = ${runnerId}`;
}
