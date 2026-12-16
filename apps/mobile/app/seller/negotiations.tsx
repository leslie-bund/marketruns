import { router } from "expo-router";
import { Text, View, Pressable} from "react-native";
import { useActiveStore } from "../../src/api";
import { useSellerProducts } from "../../src/features/seller";
import { Button, Card, Page, Pill, colors, money, s } from "../../src/ui";

export default function SellerNegotiations() {
  const { store } = useActiveStore();
  const mine = useSellerProducts(store?.name);
  const openProduct = (product: (typeof mine.products)[number]) => {
    if (product.status === "accepted") {
      router.push({ pathname: "/seller/trip", params: { exchangePoint: product.exchangePoint } });
    } else {
      router.push({ pathname: "/seller/negotiation", params: { productId: product.id } });
    }
  };

  return (
    <Page title="Negotiations">
      {mine.products.length === 0 ? <Card><Text style={s.muted}>No active Negotiations.</Text></Card> : null}
      {mine.products.map((product) => (
        <Pressable key={product.id} onPress={() => openProduct(product)}>
          <Card>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontWeight: "800", fontSize: 17 }}>{product.shopItem}</Text>
                <Text style={s.muted}>{product.status}</Text>
              </View>
              <Pill active>{money(product.priceKobo)}</Pill>
            </View>
            {product.status === "accepted" ? <Button title="View Run" secondary onPress={() => openProduct(product)} /> : null}
            {product.status === "accepted" ? <Button title="Packaging" secondary onPress={() => router.push({ pathname: "/seller/packaging" as never, params: { productId: product.id } })} /> : null}
          </Card>
        </Pressable>
      ))}
    </Page>
  );
}
