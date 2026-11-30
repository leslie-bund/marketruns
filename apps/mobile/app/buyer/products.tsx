import { Link, useLocalSearchParams } from "expo-router";
import { Image, Text, View } from "react-native";
import { participantHeaders, productCaptureUrl, sessionHeaders } from "../../src/api";
import { useBuyerProducts, useMyIntents } from "../../src/features/buyer";
import { ProductVideo } from "../../src/features/product-video";
import { Button, Card, KeyValue, Page, Pill, colors, money, s } from "../../src/ui";

function minutesLeft(expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 60_000));
}

export default function Products() {
  const { intentId, productId } = useLocalSearchParams<{ intentId?: string; productId?: string }>();
  const intents = useMyIntents();
  const { products: discovered } = useBuyerProducts(intents.data, 3000);
  const products = discovered.filter((product) => (!intentId || product.intentId === intentId) && (!productId || product.id === productId));

  return (
    <Page title="Products">
      {products.length === 0 ? <Card><Text style={s.muted}>No Products available. Reserved Goods responses require current Seller clearance.</Text></Card> : null}
      {products.map((product) => (
        <Card key={product.id}>
          <View style={s.row}>
            <Pill active>{product.status.toUpperCase()}</Pill>
            <Text style={s.muted}>{minutesLeft(product.expiresAt)} min left</Text>
          </View>
          <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
            {product.photoCaptureRef ? (
              <Image
                source={{ uri: productCaptureUrl(product.id), headers: { ...sessionHeaders(), ...participantHeaders() } }}
                style={{ width: 56, height: 56, borderRadius: 12, backgroundColor: "#E5EBE3" }}
              />
            ) : null}
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.ink, fontSize: 19, fontWeight: "800" }}>{product.quantity} {product.unit} {product.shopItem}</Text>
              <Text style={{ color: colors.green, fontSize: 21, fontWeight: "800" }}>{money(product.priceKobo)}</Text>
            </View>
          </View>
          {product.videoCaptureRef ? <ProductVideo uri={productCaptureUrl(product.id, "video")} /> : null}
          <KeyValue label="Seller" value={product.sellerName} />
          <KeyValue label="Pickup" value={product.exchangePoint} />
          <Link href={{ pathname: "/buyer/negotiation", params: { productId: product.id } }} asChild>
            <Button title={product.status === "negotiating" ? "Continue Negotiation" : "Negotiate"} />
          </Link>
        </Card>
      ))}
    </Page>
  );
}
