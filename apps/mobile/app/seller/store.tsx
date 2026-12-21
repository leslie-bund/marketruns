import { useEffect, useState } from "react";
import { router } from "expo-router";
import { Alert, Pressable, Text, View } from "react-native";
import type { LocationFix, PickupLocation } from "@market-runs/proto";
import {
  addShopItem,
  deactivateShopItem,
  ensureShopItemDictionaryEntry,
  getDeviceLocationFix,
  getOwnedStore,
  listReservedGoodsClearances,
  listShopItemDictionary,
  listShopItems,
  listStoreRevisions,
  locationFromFix,
  setActiveStore,
  submitClearanceEvidence,
  submitStoreRevision,
  useActiveMarket,
  useActiveStore,
  usePoll,
} from "../../src/api";
import { GovernanceEvidenceInput } from "../../src/features/seller/governance-evidence";
import { Button, Card, ComboBox, Field, KeyValue, Label, Page, Pill, Section, colors, s } from "../../src/ui";

export default function StoreManager() {
  const market = useActiveMarket();
  const { store } = useActiveStore();
  const [itemName, setItemName] = useState("");
  const [dictionaryId, setDictionaryId] = useState("");
  const [name, setName] = useState(store?.name ?? "");
  const [address, setAddress] = useState(store?.pickupLocation?.address ?? store?.exchangePoint ?? "");
  const [instructions, setInstructions] = useState(store?.pickupLocation?.instructions ?? "");
  const [fix, setFix] = useState<LocationFix | null>(null);
  const [clearanceId, setClearanceId] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!store) return;
    setName(store.name);
    setAddress(store.pickupLocation?.address ?? store.exchangePoint);
    setInstructions(store.pickupLocation?.instructions ?? "");
  }, [store?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const data = usePoll(async () => {
    if (!store) return null;
    const [items, revisions, clearances, dictionary] = await Promise.all([
      listShopItems(market), listStoreRevisions(market), listReservedGoodsClearances(market), listShopItemDictionary(market),
    ]);
    return { items, revisions, clearances, dictionary };
  }, 15000);

  if (!store) return <Page title="Store"><Card><Text style={s.body}>Create a Store before managing its profile.</Text></Card><Button title="Create Store" onPress={() => router.replace("/seller/join")} /></Page>;

  const pickupLocation = (): PickupLocation | null => fix ? {
    address: address.trim(),
    location: locationFromFix(fix),
    ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
  } : null;

  const refreshStore = async () => {
    const fresh = await getOwnedStore();
    if (fresh) await setActiveStore(fresh);
  };

  const run = async (work: () => Promise<unknown>, label: string) => {
    setBusy(true);
    try {
      await work();
      data.refresh();
    } catch (error) {
      Alert.alert(label, error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const locate = async () => {
    try { setFix(await getDeviceLocationFix()); }
    catch (error) { Alert.alert("GPS pin required", error instanceof Error ? error.message : String(error)); }
  };

  const submitRevision = () => run(async () => {
    const location = pickupLocation();
    if (!name.trim() || !address.trim() || !location) throw new Error("Enter the revised name and address, then capture a fresh GPS pin.");
    await submitStoreRevision(market, { name: name.trim(), pickupLocation: location });
    await refreshStore();
  }, "Revision not submitted");

  const pending = data.data?.revisions.find((revision) => revision.status === "pending") ?? store.pendingRevision;
  const records = data.data?.items ?? store.shopItemRecords;
  const dictionaryOptions = (data.data?.dictionary ?? []).filter((entry) =>
    !records.some((item) => item.dictionaryId === entry.id && item.active));

  return (
    <Page title="Manage Store">
      <Section title="Shop Items">
        <ComboBox
          value={dictionaryId}
          options={dictionaryOptions.map((entry) => ({ value: entry.id, label: entry.name }))}
          placeholder="Search the global Shop Item dictionary"
          onChange={setDictionaryId}
        />
        <Button title={busy ? "Saving…" : "Add selected"} disabled={busy || !dictionaryId} onPress={() => void run(async () => {
          await addShopItem(market, dictionaryId);
          setDictionaryId("");
          await refreshStore();
        }, "Shop Item not saved")} />
        <Label>New global Shop Item name</Label>
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <View style={{ flex: 1 }}><Field value={itemName} onChangeText={setItemName} placeholder="Create a dictionary entry" /></View>
          <Button title={busy ? "Saving…" : "Create & add"} disabled={busy || !itemName.trim()} onPress={() => void run(async () => {
            const entry = await ensureShopItemDictionaryEntry(market, itemName.trim());
            await addShopItem(market, entry.id);
            setItemName("");
            await refreshStore();
          }, "Shop Item not saved")} />
        </View>
        {records.map((item) => <Card key={item.id}>
          <View style={s.row}>
            <Text style={[s.body, { flex: 1, fontWeight: "700" }]}>{item.name}</Text>
            <Pill active={item.active}>{item.active ? "ACTIVE" : "INACTIVE"}</Pill>
          </View>
          {item.active ? <Button title="Deactivate" secondary danger disabled={busy} onPress={() => {
            void run(async () => { await deactivateShopItem(market, item.id); await refreshStore(); }, "Shop Item not deactivated");
          }} /> : <Button title="Reactivate" secondary disabled={busy} onPress={() => void run(async () => { await addShopItem(market, item.dictionaryId); await refreshStore(); }, "Shop Item not reactivated")} />}
        </Card>)}
        {records.length === 0 ? <Text style={s.muted}>No Shop Items. The Store remains registered but receives no Intents.</Text> : null}
      </Section>

      <Section title="Pickup Location and profile">
        <Label>Store name</Label><Field value={name} onChangeText={setName} />
        <Label>Pickup address</Label><Field value={address} onChangeText={setAddress} />
        <Label>Collection instructions (optional)</Label><Field value={instructions} onChangeText={setInstructions} multiline />
        <KeyValue label="GPS pin" value={fix ? `${fix.latitude.toFixed(5)}, ${fix.longitude.toFixed(5)}` : store.pickupLocation ? `${store.pickupLocation.location.latitude.toFixed(5)}, ${store.pickupLocation.location.longitude.toFixed(5)}` : "Required"} />
        <Button title="Use current GPS pin" secondary onPress={() => void locate()} />
        <Button title={pending ? "Resubmit revision" : "Submit profile revision"} disabled={busy} onPress={() => void submitRevision()} />
        {pending ? <Card style={{ borderColor: colors.orange }}>
          <Pill active>REVIEW PENDING</Pill>
          <KeyValue label="Latest submission" value={new Date(pending.submittedAt).toLocaleString()} />
          <KeyValue label="Approval eligible" value={new Date(pending.eligibleAt).toLocaleString()} />
          <Text style={s.muted}>The current profile remains active. Resubmission restarts the full 120-hour wait.</Text>
        </Card> : null}
      </Section>

      <Section title="Reserved Goods clearance">
        {(data.data?.clearances ?? []).map((clearance) => <Card key={clearance.id}>
          <View style={s.row}>
            <Text style={[s.body, { flex: 1, fontWeight: "700" }]}>{clearance.reservedGoodsId}</Text>
            <Pill active={clearance.status === "approved"}>{clearance.status.toUpperCase()}</Pill>
          </View>
          {clearance.revalidationDueAt ? <KeyValue label="Revalidation due" value={new Date(clearance.revalidationDueAt).toLocaleString()} /> : null}
          <Button title={clearance.status === "approved" ? "Submit revalidation evidence" : "Submit clearance evidence"} secondary onPress={() => setClearanceId(clearanceId === clearance.reservedGoodsId ? null : clearance.reservedGoodsId)} />
          {clearanceId === clearance.reservedGoodsId ? <>
            <GovernanceEvidenceInput refs={evidence[clearance.reservedGoodsId] ?? []} onChange={(refs) => setEvidence((current) => ({ ...current, [clearance.reservedGoodsId]: refs }))} />
            <Button title={busy ? "Submitting…" : "Submit for Ops review"} disabled={busy || (evidence[clearance.reservedGoodsId] ?? []).length === 0} onPress={() => void run(async () => {
              await submitClearanceEvidence(market, clearance.reservedGoodsId, evidence[clearance.reservedGoodsId] ?? []);
              setEvidence((current) => ({ ...current, [clearance.reservedGoodsId]: [] }));
              setClearanceId(null);
            }, "Clearance evidence not submitted")} />
          </> : null}
        </Card>)}
        {data.data && data.data.clearances.length === 0 ? <Text style={s.muted}>No Reserved Goods mappings require clearance.</Text> : null}
      </Section>
      {data.error ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{data.error}</Text><Button title="Retry" onPress={data.refresh} /></Card> : null}
      <Button title="Capabilities" secondary onPress={() => router.push("/capabilities" as never)} />
    </Page>
  );
}
