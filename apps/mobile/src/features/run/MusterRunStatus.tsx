import { Text } from "react-native";
import { ApiError, getMusterRun, usePoll } from "../../api";
import { Button, Card, KeyValue, Pill, Section, colors, s } from "../../ui";

export function MusterRunStatus({ runId, pointName }: { runId: string; pointName: string }) {
  const view = usePoll(async () => {
    try { return await getMusterRun(runId); }
    catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }, 10000);

  return <Section title="Muster Point custody">
    <Card>
      <KeyValue label="Muster Point" value={pointName} />
      <Pill active={Boolean(view.data?.receipt)}>{view.data?.receipt ? "POINT RECEIPT CONFIRMED" : "AWAITING POINT RECEIPT"}</Pill>
      {view.data?.receipt ? <KeyValue label="Received" value={new Date(view.data.receipt.receivedAt).toLocaleString()} /> : null}
      <Text style={s.muted}>Point Receipt completes the Run. Buyer Collection is a later, separate photo-and-challenge transfer.</Text>
    </Card>
    {view.data?.receipt ? <Card>
      <Pill active={Boolean(view.data.collection)}>{view.data.collection ? "BUYER COLLECTION CONFIRMED" : "READY FOR BUYER COLLECTION"}</Pill>
      {view.data.collection ? <KeyValue label="Collected" value={new Date(view.data.collection.collectedAt).toLocaleString()} /> : <Text style={s.muted}>Collection reminders are due after 24 hours; Ops follow-up is due after 72 hours. Goods are never automatically marked collected, returned, or discarded.</Text>}
    </Card> : null}
    {view.data?.receipt ? <Card>
      <Pill active={view.data.measurementStatus === "recorded"}>{view.data.measurementStatus === "recorded" ? "MEASURED" : "MEASUREMENT PENDING"}</Pill>
      {view.data.measurements.map((measurement) => <Card key={measurement.id}>
        <KeyValue label="Total actual weight" value={`${measurement.totalActualWeightKg} kg`} strong />
        <KeyValue label="Packages" value={String(measurement.packages.length)} />
        {measurement.packages.map((entry) => <KeyValue key={entry.packageId} label={`Package ${entry.packageId}`} value={`${entry.actualWeightKg} kg${entry.dimensions ? ` · ${entry.dimensions.lengthCm}×${entry.dimensions.widthCm}×${entry.dimensions.heightCm} cm` : ""}`} />)}
        <KeyValue label="Source" value={`Calibrated scale ${measurement.scaleId}`} />
        <KeyValue label="Measured by" value={measurement.measuredByOperatorId} />
        <KeyValue label="Measured" value={new Date(measurement.measuredAt).toLocaleString()} />
        {measurement.notes ? <Text style={s.body}>{measurement.notes}</Text> : null}
      </Card>)}
      <Text style={s.muted}>Measured and declared values remain separate. Measurement never reprices this Run or changes Settlement.</Text>
    </Card> : null}
    {view.error ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>Muster status could not be refreshed: {view.error}</Text><Button title="Retry" onPress={view.refresh} /></Card> : null}
  </Section>;
}
