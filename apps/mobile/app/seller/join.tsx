import { useState } from "react";
import { router } from "expo-router";
import { Alert, Pressable, Text, View } from "react-native";
import type { LocationFix } from "@market-runs/proto";
import { ensureShopItemDictionaryEntry, getDeviceLocationFix, listShopItemDictionary, locationFromFix, newId, registerGovernedStore, setActiveStore, useActiveMarket, useActiveParticipant, usePoll } from "../../src/api";
import { PayoutAccountCard } from "../../src/features/seller";
import { Button, Card, ComboBox, Field, KeyValue, Label, Page, Pill, Section, s } from "../../src/ui";

export default function JoinMarket() {
  const dictionary = usePoll(async () => listShopItemDictionary(market), 30000);
  const market = useActiveMarket();
  const { participant } = useActiveParticipant();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [instructions, setInstructions] = useState("");
  const [fix, setFix] = useState<LocationFix | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);

  const toggle = (item: string) =>
    setSelected((current) => (current.includes(item) ? current.filter((entry) => entry !== item) : [...current, item]));

  const addCustom = async () => {
    const item = custom.trim();
    if (!item) return;
    setBusy(true);
    try {
      const entry = await ensureShopItemDictionaryEntry(market, item);
      setSelected((current) => current.includes(entry.id) ? current : [...current, entry.id]);
      setCustom("");
      dictionary.refresh();
    } catch (error) {
      Alert.alert("Shop Item not added", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const locate = async () => {
    try { setFix(await getDeviceLocationFix()); }
    catch (error) { Alert.alert("GPS pin required", error instanceof Error ? error.message : String(error)); }
  };

  const join = async () => {
    if (!name.trim() || !address.trim() || !fix || selected.length === 0) {
      Alert.alert("Store details required", "Enter a Store name and pickup address, capture its GPS pin, and add at least one Shop Item.");
      return;
    }
    setBusy(true);
    try {
      const { store } = await registerGovernedStore({
        storeId: newId("store"),
        market,
        name: name.trim(),
        pickupLocation: {
          address: address.trim(),
          location: locationFromFix(fix),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        },
        shopItemDictionaryIds: selected,
      });
      await setActiveStore(store);
      setJoined(true);
    } catch (error) {
      Alert.alert("Could not create Store", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const suggestions = (dictionary.data ?? []).filter((entry) => !selected.includes(entry.id));
  const displayName = (dictionaryId: string) => dictionary.data?.find((entry) => entry.id === dictionaryId)?.name ?? dictionaryId;

  if (joined) {
    const sellerId = participant?.id;
    if (!sellerId) return null;
    return (
      <Page title="Store registered">
        <Card><Pill active>STORE ACTIVE</Pill><KeyValue label="Market" value={market} /></Card>
        <Section title="Payout account (optional)"><PayoutAccountCard participantId={sellerId} emptyState="form" /></Section>
        <Button title="Continue to Store" onPress={() => router.replace("/seller")} />
      </Page>
    );
  }

  return (
    <Page title="Create Store">
      <Section title="Store and Pickup Location">
        <Label>Store name</Label><Field value={name} onChangeText={setName} />
        <Label>Pickup address</Label><Field value={address} onChangeText={setAddress} placeholder="Market, stall, street" />
        <Label>Collection instructions (optional)</Label><Field value={instructions} onChangeText={setInstructions} multiline />
        <KeyValue label="GPS pin" value={fix ? `${fix.latitude.toFixed(5)}, ${fix.longitude.toFixed(5)}` : "Required"} />
        <Button title="Use current GPS pin" secondary onPress={() => void locate()} />
      </Section>

      <Section title="Shop Items">
        {selected.length > 0 ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {selected.map((dictionaryId) => <Pressable key={dictionaryId} accessibilityLabel={`Remove ${displayName(dictionaryId)}`} onPress={() => toggle(dictionaryId)}><Pill active>{displayName(dictionaryId)} ×</Pill></Pressable>)}
        </View> : <Text style={s.muted}>No Shop Items selected.</Text>}
        {suggestions.length > 0 ? <ComboBox value="" options={suggestions.map((entry) => ({ value: entry.id, label: entry.name }))} placeholder="Search the global Shop Item dictionary" onChange={toggle} /> : null}
        <Label>New global Shop Item name</Label>
        <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
          <View style={{ flex: 1 }}><Field value={custom} onChangeText={setCustom} placeholder="e.g. Plantain" onSubmitEditing={() => void addCustom()} /></View>
          <Button title="Add" secondary disabled={busy} onPress={() => void addCustom()} />
        </View>
      </Section>
      <Button title={busy ? "Creating…" : "Create Store"} disabled={busy} onPress={() => void join()} />
    </Page>
  );
}
