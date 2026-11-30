import { useEffect, useState } from "react";
import { Link } from "expo-router";
import { Text, View } from "react-native";
import { getCart , useActiveMarket} from "../../src/api";
import { usePoll } from "../../src/api";
import { Button, Card, KeyValue, Page, Section, colors, money, s } from "../../src/ui";

/** The cart's single shared lap-timer, straight from the server (ADR-0003). */
export default function CartScreen() {
  const market = useActiveMarket();
  const cart = usePoll(getCart, 2500);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const current = cart.data && cart.data.status === "open" ? cart.data : null;
  const left = current ? Math.max(0, Math.floor((current.deadline - now) / 1000)) : 0;
  const total = current?.products.reduce((sum, p) => sum + p.priceKobo, 0) ?? 0;

  if (cart.error) {
    return (
      <Page title="Cart">
        <Card><Text style={s.body}>Could not load your cart: {cart.error}</Text><Button title="Retry" onPress={cart.refresh} /></Card>
      </Page>
    );
  }

  if (current === null) {
    return (
      <Page title="Cart">
        <Card>
          <Text style={s.body}>{cart.data ? "Cart closed" : "Cart empty"}</Text>
          <Link href="/buyer/products" asChild><Button title="Browse Products" secondary /></Link>
        </Card>
      </Page>
    );
  }

  return (
    <Page title="Cart">
      <Card>
        <KeyValue label="Market" value={current.market} />
        <KeyValue
          label="Expires in"
          value={`${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`}
          strong
        />
        <Text style={s.muted}>All Products expire at {new Date(current.deadline).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}.</Text>
      </Card>

      <Section title={`${current.products.length} Products`}>
        {current.products.map((p) => (
          <Card key={p.id}>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "800" }}>{p.quantity} {p.unit} {p.shopItem}</Text>
                <Text style={s.muted}>{p.sellerName} · {p.exchangePoint}</Text>
              </View>
              <Text style={{ color: colors.green, fontWeight: "800" }}>{money(p.priceKobo)}</Text>
            </View>
          </Card>
        ))}
      </Section>

      <Card>
        <KeyValue label="Products" value={money(total)} />
        <KeyValue label="Delivery" value="Quoted at checkout" />
        <View style={s.divider} />
        <KeyValue label="Goods total" value={money(total)} strong />
      </Card>

      <Link href="/buyer/checkout" asChild><Button title="Checkout" /></Link>
    </Page>
  );
}
