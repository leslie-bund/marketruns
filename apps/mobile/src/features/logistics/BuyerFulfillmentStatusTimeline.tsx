import { StyleSheet, Text, View } from "react-native";
import { Card, Pill, colors, s } from "../../ui";
import { buildBuyerFulfillmentTimeline } from "./logistics";
import type { BuyerFulfillmentEvent, FulfillmentMode } from "./types";

export type BuyerFulfillmentStatusTimelineProps = {
  events: readonly BuyerFulfillmentEvent[];
  mode: FulfillmentMode;
};

export function BuyerFulfillmentStatusTimeline({ events, mode }: BuyerFulfillmentStatusTimelineProps) {
  const timeline = buildBuyerFulfillmentTimeline(events, mode);

  return (
    <View accessible accessibilityLabel={`Buyer fulfillment status. ${timeline.summary}`}>
      <Card>
        <View style={s.sectionHead}>
          <Text style={s.sectionTitle}>{mode === "collection" ? "Collection status" : "Delivery status"}</Text>
          {timeline.delayed ? <Pill>DELAYED</Pill> : null}
        </View>
        {timeline.delayed ? <Text style={styles.delay}>There’s a delay. We’ll keep you updated.</Text> : null}
        <View style={styles.stages}>
          {timeline.stages.map((stage) => (
            <View key={stage.status} style={styles.stage}>
              <View style={[
                styles.dot,
                stage.state === "completed" && styles.completedDot,
                stage.state === "current" && styles.currentDot,
              ]} />
              <View style={styles.stageCopy}>
                <Text style={[s.body, stage.state === "upcoming" && s.muted]}>{stage.label}</Text>
                {stage.occurredAt !== undefined ? (
                  <Text style={s.muted}>{new Date(stage.occurredAt).toLocaleString()}</Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  delay: {
    color: colors.orange,
    fontSize: 14,
    lineHeight: 21,
    fontWeight: "700",
  },
  stages: {
    gap: 14,
  },
  stage: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.line,
    backgroundColor: colors.white,
    marginTop: 4,
  },
  completedDot: {
    borderColor: colors.green,
    backgroundColor: colors.green,
  },
  currentDot: {
    borderColor: colors.green,
    backgroundColor: colors.lime,
  },
  stageCopy: {
    flex: 1,
    gap: 2,
  },
});
