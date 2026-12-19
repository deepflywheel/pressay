import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Chip, Radio, RadioGroup, Surface } from 'heroui-native';

import { Text, translate, useLocale } from '../../../ui/i18n';
import { useTheme } from '../../../ui/theme';
import type { StoreProduct } from './store-purchases';

function savings(annual: StoreProduct, monthly: StoreProduct | undefined): number | null {
  if (
    annual.interval !== 'year' ||
    !monthly ||
    !monthly.currencyCode ||
    monthly.currencyCode !== annual.currencyCode ||
    monthly.price <= 0 ||
    annual.price <= 0
  )
    return null;
  const percent = Math.round(100 * (1 - annual.price / (monthly.price * 12)));
  return percent > 0 && percent < 100 ? percent : null;
}

/** Use the store's formatted total verbatim. Currency and cadence remain visible at large text sizes. */
export function PlanPicker({
  products,
  selected,
  onChange,
}: {
  products: readonly StoreProduct[];
  selected: string;
  onChange?(key: string): void;
}): React.JSX.Element {
  const theme = useTheme();
  const locale = useLocale();
  const monthly = products.find((plan) => plan.interval === 'month');
  const selectable = Boolean(onChange);
  const options = [...products]
    .sort((a, b) => Number(b.interval === 'year') - Number(a.interval === 'year'))
    .map((plan) => {
      const yearly = plan.interval === 'year';
      const title = translate(
        locale,
        yearly ? 'mobile.billing.annual_title' : 'mobile.billing.monthly_title',
      );
      const price = translate(
        locale,
        yearly ? 'mobile.billing.annual_price' : 'mobile.billing.monthly_price',
        { price: plan.priceString },
      );
      const percent = savings(plan, monthly);
      const discount = percent ? translate(locale, 'mobile.billing.savings', { percent }) : null;
      const label = [title, price, plan.currencyCode, discount].filter(Boolean).join(', ');
      const chosen = selected === plan.key;
      const badge = discount ? (
        <Chip size="sm" color="default" style={styles.chip}>
          <Chip.Label style={styles.discount}>{discount}</Chip.Label>
        </Chip>
      ) : null;
      const content = (
        <>
          <View style={styles.info}>
            <View style={styles.name}>
              <Text localize={false} style={[styles.title, { color: theme.foreground }]}>
                {title}
              </Text>
              {locale !== 'en-US' ? badge : null}
            </View>
            <View style={styles.name}>
              <Text style={[styles.caption, { color: theme.muted }]}>
                {yearly ? 'mobile.billing.annual_charge' : 'mobile.billing.monthly_charge'}
              </Text>
              {locale === 'en-US' ? badge : null}
            </View>
          </View>
          <View style={styles.price}>
            <Text localize={false} style={[styles.total, { color: theme.foreground }]}>
              {plan.priceString}
            </Text>
            <Text
              localize={false}
              style={[styles.caption, { color: theme.muted, textAlign: 'right' }]}
            >
              {translate(
                locale,
                yearly ? 'mobile.billing.annual_currency' : 'mobile.billing.monthly_currency',
                { currency: plan.currencyCode },
              )}
            </Text>
          </View>
        </>
      );
      return (
        <Surface
          key={plan.key}
          className="p-0"
          style={[
            styles.option,
            {
              borderWidth: chosen ? 1.5 : 1,
              borderColor: chosen ? theme.foreground : theme.border,
            },
          ]}
        >
          {selectable ? (
            <RadioGroup.Item value={plan.key} style={styles.row} accessibilityLabel={label}>
              {content}
              <Radio />
            </RadioGroup.Item>
          ) : (
            <View accessible accessibilityLabel={label} style={styles.row}>
              {content}
            </View>
          )}
        </Surface>
      );
    });
  return onChange ? (
    <RadioGroup value={selected} onValueChange={onChange} style={styles.options}>
      {options}
    </RadioGroup>
  ) : (
    <View style={styles.options}>{options}</View>
  );
}

const styles = StyleSheet.create({
  options: { gap: 10 },
  option: { borderRadius: 18, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 15,
    paddingLeft: 15,
    paddingRight: 13,
    gap: 12,
  },
  info: { flex: 1, gap: 4 },
  name: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', columnGap: 7, rowGap: 4 },
  title: { fontSize: 15, lineHeight: 22, letterSpacing: -0.25, fontWeight: '600', flexShrink: 1 },
  chip: { height: 'auto', minHeight: 20, paddingLeft: 7, paddingRight: 7, borderRadius: 10 },
  discount: { fontSize: 11, fontWeight: '600', lineHeight: 16 },
  caption: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  price: { alignItems: 'flex-end', maxWidth: '44%', gap: 4 },
  total: {
    fontVariant: ['tabular-nums'],
    fontSize: 19,
    fontWeight: '600',
    lineHeight: 22,
    letterSpacing: -0.5,
    textAlign: 'right',
  },
});
