import React, { useState } from 'react';
import { Image, Platform, Text, View } from 'react-native';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { Button, Row, Sheet } from '../../../ui/primitives';
import { translate, useLocale } from '../../../ui/i18n';
import { useTheme } from '../../../ui/theme';
import { png } from './wechat-qr.json';

const email = 'pressay@deepflywheel.com';

export function ContactSheet({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const [wechat, setWechat] = useState(false);

  return (
    <Sheet
      visible={visible}
      size="content"
      title={wechat ? 'mobile.contact.wechat' : 'mobile.account.contact'}
      onClose={() => {
        setWechat(false);
        onClose();
      }}
    >
      {visible && <Options key={String(wechat)} wechat={wechat} navigate={setWechat} />}
    </Sheet>
  );
}

function Options({ wechat, navigate }: { wechat: boolean; navigate(value: boolean): void }) {
  const locale = useLocale();
  const theme = useTheme();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  async function run(action: () => Promise<void>, failure = 'mobile.contact.failed') {
    setError('');
    try {
      await action();
    } catch {
      setError(failure);
    }
  }
  const screenshot = Platform.OS === 'android' && Number(Platform.Version) < 29;
  const copyEmail = () =>
    run(async () => {
      await mobileRuntime.copyText(email);
      setCopied(true);
    });
  const open = (url: string) => run(() => mobileRuntime.openUrl(url));
  const group = <Row key="wechat" title="mobile.contact.wechat" onPress={() => navigate(true)} />;
  const discord = (
    <Row
      key="discord"
      external
      title="mobile.contact.discord"
      onPress={() => open('https://discord.gg/XN75wjqueK')}
    />
  );
  return (
    <View style={{ gap: 10, paddingBottom: 16 }}>
      {wechat ? (
        <>
          <Image
            accessibilityLabel={translate(locale, 'mobile.contact.wechat')}
            source={{ uri: 'data:image/png;base64,' + png }}
            style={{ width: 184, height: 184, alignSelf: 'center' }}
          />
          <Text style={{ color: theme.muted, textAlign: 'center' }}>
            {translate(locale, screenshot ? 'mobile.contact.legacy' : 'mobile.contact.guide')}
          </Text>
          {saved || screenshot ? (
            <Button label="mobile.contact.open" onPress={() => open('weixin://')} />
          ) : (
            <Button
              loading={saving}
              label="mobile.contact.save"
              onPress={() =>
                run(async () => {
                  setSaving(true);
                  try {
                    await mobileRuntime.saveCommunityCode(png);
                    setSaved(true);
                  } finally {
                    setSaving(false);
                  }
                }, 'mobile.contact.screenshot')
              }
            />
          )}
          <Button variant="ghost" label="mobile.contact.back" onPress={() => navigate(false)} />
        </>
      ) : (
        <>
          {locale === 'en-US' ? [discord, group] : [group, discord]}
          <Row
            external
            title="mobile.contact.mail"
            description={email}
            descriptionIsUserContent
            onLongPress={copyEmail}
            onPress={() => open('mailto:' + email)}
          />
          <Button
            variant="ghost"
            label={copied ? 'mobile.contact.copied' : 'mobile.contact.copy'}
            onPress={copyEmail}
          />
        </>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={{ color: theme.danger }}>
          {translate(locale, error)}
        </Text>
      ) : null}
    </View>
  );
}
