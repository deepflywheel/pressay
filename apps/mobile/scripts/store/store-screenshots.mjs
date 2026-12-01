// Common demonstration data shared by two store screenshot generators (ios store and play store「Store Screenshots」):
// Scenes, titles, cards, and demo text are all from store/app-store/screenshots.json. The only difference between the two ends is the machine, host, and final product specifications.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import colors from '../../src/ui/discord-colors.generated.json' with { type: 'json' };
import {
  ACCOUNT_FILE_SCHEMA,
  AUTH_FILE_SCHEMA,
  DEFAULT_MOBILE_DEVICE_FILE,
  HISTORY_ENTRY_SCHEMA,
  LOCAL_FILE,
  MOBILE_DEVICE_FILE_SCHEMA,
  accountDirectoryName,
  serializeHistoryLine,
} from '@pressay/local-storage';
import sharp from 'sharp';

const { lightColors } = colors;

export const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const artifacts = path.resolve(appRoot, '../../artifacts/mobile');
export const copy = JSON.parse(
  readFileSync(path.join(appRoot, 'store/app-store/screenshots.json'), 'utf8'),
);

/** Two colors are mixed proportionally (0 for from, 1 for to). All colors are derived from the theme accent. When the theme changes, the store images also change accordingly. */
function mix(from, to, ratio) {
  const channel = (hex, index) => Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return `#${[0, 1, 2]
    .map((index) =>
      Math.round(channel(from, index) + (channel(to, index) - channel(from, index)) * ratio)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
const tint = (hex, alpha) =>
  `rgba(${[0, 1, 2].map((index) => Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16)).join(', ')}, ${alpha})`;

// Title: Use HeroUI's foreground and muted styles; for cards, use surface and surface-secondary; for emphasis, use accent.
// (theme/discord.css). It doesn't just spread the accent directly: the interface already has buttons with accents and in selected states.
// Using the same saturation again will compete with the interface's appearance and also dirty the host app's system blue color. Therefore, I only choose an accent color with a light misty shade, about 90% white.
// A halo of accent color, a group mixed with light-colored shades, and a group with a purple tint. All three fade to transparency. The projection uses the accent color for darkening, without using pure gray.
const ACCENT = lightColors.accent;
const PALETTE = {
  background: mix(ACCENT, '#ffffff', 0.93),
  backgroundDeep: mix(ACCENT, '#ffffff', 0.84),
  glow: ACCENT,
  glowSoft: mix(ACCENT, '#ffffff', 0.45),
  glowWarm: mix(ACCENT, '#b45cf2', 0.6),
  text: lightColors.foreground,
  muted: lightColors.muted,
  accent: ACCENT,
  accentInk: lightColors['accent-foreground'],
  shadow: mix(ACCENT, '#000000', 0.55),
  card: lightColors.surface,
  cardBorder: tint(ACCENT, 0.1),
  bezel: mix(ACCENT, '#ffffff', 0.86),
  removed: lightColors['surface-secondary'],
  chip: tint(ACCENT, 0.1),
  typingBar: tint(lightColors.foreground, 0.2),
  voiceBar: ACCENT,
};

// Position of the halo (relative to the canvas width and height) and radius (relative to the canvas width); alternate two adjacent ones, so that the background color has undulations when viewed side by side without repetition.
const GLOWS = [
  [
    { x: 0.08, y: 0.2, r: 0.95, tone: 'soft' },
    { x: 0.98, y: 0.58, r: 0.85, tone: 'accent' },
    { x: 0.2, y: 0.98, r: 0.8, tone: 'warm' },
  ],
  [
    { x: 0.95, y: 0.14, r: 0.9, tone: 'warm' },
    { x: 0.02, y: 0.55, r: 0.85, tone: 'soft' },
    { x: 0.85, y: 0.98, r: 0.8, tone: 'accent' },
  ],
  [
    { x: 0.5, y: 0.3, r: 0.9, tone: 'soft' },
    { x: 0.02, y: 0.8, r: 0.8, tone: 'accent' },
    { x: 1.0, y: 0.9, r: 0.75, tone: 'warm' },
  ],
];

/** Bottom of the shop graph: a vertical gradient with accent color mixed with white, topped with three halos (the radial gradient fades to transparent), the entire image is opaque. */
export function backdrop(width, height, variant = 0) {
  const glows = GLOWS[variant % GLOWS.length];
  const tones = {
    accent: [PALETTE.glow, 0.2],
    soft: [PALETTE.glowSoft, 0.36],
    warm: [PALETTE.glowWarm, 0.16],
  };
  const gradients = glows
    .map((glow, index) => {
      const [color, opacity] = tones[glow.tone];
      return `<radialGradient id="g${index}" gradientUnits="userSpaceOnUse" cx="${glow.x * width}" cy="${glow.y * height}" r="${glow.r * width}">
    <stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/>
    <stop offset="0.55" stop-color="${color}" stop-opacity="${opacity * 0.3}"/>
    <stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
    })
    .join('');
  return svg(
    width,
    height,
    `<defs><linearGradient id="base" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${PALETTE.background}"/><stop offset="1" stop-color="${PALETTE.backgroundDeep}"/></linearGradient>${gradients}</defs>
    <rect width="${width}" height="${height}" fill="url(#base)"/>
    ${glows.map((_, index) => `<rect width="${width}" height="${height}" fill="url(#g${index})"/>`).join('')}`,
  );
}
const PRIVACY_ICON = path.join(appRoot, 'src/ui/icons/cloud-off.svg');
const ICON = path.join(
  appRoot,
  'ios/PressayMobile/Images.xcassets/AppIcon.appiconset/PressayIcon-1024.png',
);
// The font stack and HeroUI font-sans have the same focus on the Apple platform.
const FONTS = {
  'en-US': {
    family: 'SF Pro Display',
    bold: 'SF Pro Display Bold',
    semibold: 'SF Pro Display Semibold',
  },
  'zh-Hans': {
    family: 'PingFang SC',
    bold: 'PingFang SC Semibold',
    semibold: 'PingFang SC Semibold',
  },
  'zh-Hant': {
    family: 'PingFang TC',
    bold: 'PingFang TC Semibold',
    semibold: 'PingFang TC Semibold',
  },
};

// Demo account for the network-disconnect fixture: The token never goes online, as long as the schema is met.
export const DEMO_USER = {
  id: '00000000-0000-4000-8000-00000000a11e',
  email: 'demo@pressay.invalid',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const DEMO_SESSION = {
  accessToken: 'offline-qa-access-token-store-screenshots',
  expiresAt: '2099-01-01T00:00:00.000Z',
};

/**
 * Demonstration data is generated according to the real file schema, returning the "relative `pressay/` path → content".
 * For the interface language, only localeOverride in device.json needs to be modified. The other device fields will follow the settings initially written in the App.
 */
export function seedFiles(locale, device = DEFAULT_MOBILE_DEVICE_FILE, { consent = true } = {}) {
  const account = path.posix.join('accounts', accountDirectoryName(DEMO_USER.id));
  // Historical moment before 9:41 in the status bar, falling in the morning of the same day according to local time zone.
  const latest = new Date();
  latest.setHours(9, 36, 0, 0);
  const minutesBefore = [0, 18, 52, 95, 140];
  const lines = locale.history.map((entry, index) =>
    serializeHistoryLine({
      kind: 'entry',
      entry: HISTORY_ENTRY_SCHEMA.parse({
        id: `store-screenshot-${index + 1}`,
        status: 'inserted',
        appName: null,
        ...entry,
        createdAt: new Date(latest.getTime() - minutesBefore[index] * 60_000).toISOString(),
      }),
    }),
  );
  return {
    // The desktop version promotion banner has nothing to do with product capabilities, so it should be hidden in the store image. The demo account is marked as having agreed to data transmission on the local machine; otherwise, it should pause at the consent page before reaching the homepage.
    // The privacy photo is taken from the consent page. That time, no consent record was written.
    [LOCAL_FILE.device]: JSON.stringify(
      MOBILE_DEVICE_FILE_SCHEMA.parse({
        ...device,
        localeOverride: locale.app,
        desktopBannerDismissed: true,
        consentOwnerIds: consent ? [DEMO_USER.id] : [],
        consentOwnerId: null,
      }),
    ),
    [LOCAL_FILE.auth]: JSON.stringify(
      AUTH_FILE_SCHEMA.parse({ session: DEMO_SESSION, userId: DEMO_USER.id }),
    ),
    [path.posix.join(account, LOCAL_FILE.account)]: JSON.stringify(
      ACCOUNT_FILE_SCHEMA.parse({
        user: DEMO_USER,
        // The row of language blocks on the keyboard when pressing "Hold Up Swipe" is used to determine the translation target ("Select Translation Target" in voice keyboard format).
        preferences: {
          ...DEFAULT_MY_PREFERENCES,
          historyRetention: 'forever',
          onboardingCompleted: true,
          translationLanguages: locale.shots.find((shot) => shot.scene === 'translate').languages,
        },
      }),
    ),
    [path.posix.join(account, LOCAL_FILE.historyApp)]: `${lines.join('\n')}\n`,
  };
}

/**
 * Files to be deleted before writing demonstration data (relative to `pressay/`): The account database is imported upon first opening of the history, and thereafter it is a read-only database;
 * When switching languages, the database is not deleted, and the newly written historical logs will not be imported. The historical pages will still be in the original language.
 */
export function staleSeedFiles() {
  const database = path.posix.join(
    'accounts',
    accountDirectoryName(DEMO_USER.id),
    LOCAL_FILE.database,
  );
  return [database, `${database}-wal`, `${database}-shm`];
}

/** The final version of the manuscript from Go Oral Chant removes the removed segments and does not create a separate version. */
export const keptText = (shot) =>
  shot.spoken
    .filter((segment) => !segment.removed)
    .map((segment) => segment.text)
    .join('');

export const escape = (text) =>
  text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
export const svg = (width, height, body) =>
  Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`,
  );

/** Pango typesetting (auto-wrapping, CJK, and strikeout); return PNG with a transparent background and specified dimensions. */
export async function pango(markup, font, { width, align = 'left', spacing = 0 } = {}) {
  const { data, info } = await sharp({
    text: { text: markup, font, width, align, spacing, rgba: true, wrap: 'word-char' },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

export const fonts = (store) => FONTS[store];

/** Play Store Icon: The app icon is scaled down to 512×512, with rounded corners provided by the store. */
export async function writeStoreIcon(destination) {
  await sharp(ICON).resize(512, 512).png().toFile(destination);
}

/** Play Promo Image: Same glow background as the store image. Application icon and slogan title are centered side by side. Size: 1024×500, without alpha. */
export async function writeFeatureGraphic(store, slogan, destination) {
  const [width, height, iconSize, gap] = [1024, 500, 240, 64];
  const mask = svg(
    iconSize,
    iconSize,
    `<rect width="${iconSize}" height="${iconSize}" rx="${Math.round(iconSize * 0.2237)}"/>`,
  );
  const icon = await sharp(ICON)
    .resize(iconSize, iconSize)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();
  const text = await pango(
    `<span foreground="${PALETTE.text}">${escape(slogan)}</span>`,
    `${FONTS[store].bold} 68`,
    { spacing: 10 },
  );
  const left = Math.round((width - iconSize - gap - text.width) / 2);
  await sharp({ create: { width, height, channels: 3, background: PALETTE.background } })
    .composite([
      { input: backdrop(width, height, 0) },
      { input: icon, left, top: Math.round((height - iconSize) / 2) },
      {
        input: text.input,
        left: left + iconSize + gap,
        top: Math.round((height - text.height) / 2),
      },
    ])
    .flatten({ background: PALETTE.background })
    .removeAlpha()
    .png()
    .toFile(destination);
}

/**
 * Finished Product Specification: "canvas" refers to the finished product size; "raw" is the pixel size of the interface screenshot. "Unit" converts the band coordinates recorded during collection into pixel values for the screenshot.
 * probeX refers to the column on the left edge that is scanned when looking at the top of the keyboard; scale refers to the fixed size within the card that is enlarged according to the canvas width.
 */
export function createComposer(spec) {
  const { width: WIDTH, height: HEIGHT } = spec.canvas;
  const RAW = spec.raw;
  const { title: TITLE, phone: PHONE, card: CARD, wave: WAVE, slogan: SLOGAN } = spec;
  const SCALE = spec.scale ?? 1;
  const PHONE_SCALE = PHONE.width / RAW.width;

  /** Title centered, only breaking to the next line at the specified `\n` (Chinese text breaks between phrases only), no automatic line breaks. */
  const title = (store, text, size) =>
    pango(
      `<span foreground="${PALETTE.text}">${escape(text)}</span>`,
      `${FONTS[store].bold} ${size}`,
      { align: 'centre', spacing: TITLE.spacing },
    );

  /** The title of the same language uses the same font size: decreasing the size from the upper limit until each line fits, and then not fitting at the lower limit, indicating that the text is too long. */
  async function titleSize(store, texts, size = TITLE.size) {
    for (; size >= TITLE.minSize; size -= 4) {
      const widths = await Promise.all(
        texts.map(async (text) => (await title(store, text, size)).width),
      );
      if (Math.max(...widths) <= TITLE.maxWidth) return size;
    }
    throw new Error(
      `${store} 的标题在 ${TITLE.minSize} 号字下仍有一行放不下，缩短文案或在短语之间加 \\n`,
    );
  }

  /** Card's acoustic signature: accent round vertical lines, consistent with the voice-waveform on the website. */
  function waveform() {
    const heights = WAVE.bars.map((bar) => bar * WAVE.scale);
    const height = Math.ceil(Math.max(...heights));
    const width = Math.ceil(WAVE.bars.length * WAVE.width + (WAVE.bars.length - 1) * WAVE.gap);
    const bars = heights.map(
      (barHeight, index) =>
        `<rect x="${index * (WAVE.width + WAVE.gap)}" y="${(height - barHeight) / 2}" width="${WAVE.width}" height="${barHeight}" rx="${WAVE.width / 2}" fill="${PALETTE.accent}"/>`,
    );
    return { input: svg(width, height, bars.join('')), width, height };
  }

  /** Surface card + border + soft projection (direct quote card from the illustration of the "Marketing Background" function in composition), with content arranged by the caller. */
  async function card(content, fill = PALETTE.card) {
    const width = WIDTH - CARD.margin * 2;
    const [paddingY, paddingX] = CARD.padding;
    const height = content.height + paddingY * 2;
    const blur = Math.round(36 * SCALE);
    const body = await sharp(
      svg(
        width,
        height,
        `<rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="${CARD.radius}" fill="${fill}" stroke="${PALETTE.cardBorder}" stroke-width="2"/>`,
      ),
    )
      .composite(
        content.layers.map((layer) => ({
          input: layer.input,
          left: paddingX + layer.left,
          top: paddingY + layer.top,
        })),
      )
      .png()
      .toBuffer();
    const shadow = await sharp(
      svg(
        width + blur * 4,
        height + blur * 4,
        `<rect x="${blur * 2}" y="${blur * 2 + Math.round(16 * SCALE)}" width="${width}" height="${height}" rx="${CARD.radius}" fill="${PALETTE.shadow}" fill-opacity="0.20"/>`,
      ),
    )
      .blur(blur)
      .png()
      .toBuffer();
    return { body, shadow, width, height, blur };
  }

  const innerWidth = () => WIDTH - CARD.margin * 2 - CARD.padding[1] * 2;

  /** Balanced line wrapping (same as CSS text-wrap: balance): minimizes the layout width without changing the number of lines, ensuring that the last line does not contain only one or two words. */
  async function balanced(markup, font, width) {
    const render = (candidate) => pango(markup, font, { width: candidate, spacing: CARD.spacing });
    const full = await render(width);
    let [low, high] = [Math.round(width / 2), width];
    while (high - low > 8) {
      const middle = Math.round((low + high) / 2);
      if ((await render(middle)).height > full.height) low = middle;
      else high = middle;
    }
    return render(high);
  }

  /**
   * Sound waves + a quote; the removed segments are presented according to the website's removed-word format (secondary text, default background, deleted lines).
   * No spaces in CJK; removed segments do not break lines internally: Pango splits the strike-out segments between CJK characters, not drawing lines at the end of the line;
   * When the Latin fragment breaks into lines at the space, both ends should be lined with a line, as usual.
   */
  async function spokenCard(store, segments) {
    const wave = waveform();
    const gap = Math.round(36 * SCALE);
    const markup = segments
      .map((segment) =>
        segment.removed
          ? `<span foreground="${PALETTE.muted}" background="${PALETTE.removed}" strikethrough="true"${/\s/u.test(segment.text) ? '' : ' allow_breaks="false"'}>${escape(segment.text)}</span>`
          : `<span foreground="${PALETTE.text}">${escape(segment.text)}</span>`,
      )
      .join('');
    const text = await balanced(
      markup,
      `${FONTS[store].family} ${CARD.text}`,
      innerWidth() - wave.width - gap,
    );
    const firstLine = CARD.text * 1.25;
    return card({
      height: Math.max(text.height, wave.height),
      layers: [
        { input: wave.input, left: 0, top: Math.max(0, Math.round((firstLine - wave.height) / 2)) },
        { input: text.input, left: wave.width + gap, top: 0 },
      ],
    });
  }

  /**
   * Privacy Banner: The text of "accent-foreground" is in dark background, with the cloud-off icon at the top, which represents the first commitment on the App's consent page.
   * The only real card in the eight cards—the privacy feature should be immediately visible, not through small text in the interface.
   */
  async function bannerCard(store, text) {
    const gap = Math.round(36 * SCALE);
    const size = Math.round(CARD.text * 1.5);
    // The line drawing is a 24-dimensional vector, rasterized according to the density of the final product size, without resizing the bitmap.
    const glyph = await sharp(PRIVACY_ICON, { density: (72 * size) / 24 })
      .resize(size, size)
      .ensureAlpha()
      .extractChannel('alpha')
      .toBuffer();
    const icon = await sharp({
      create: { width: size, height: size, channels: 3, background: PALETTE.accentInk },
    })
      .joinChannel(glyph)
      .png()
      .toBuffer();
    const label = await balanced(
      `<span foreground="${PALETTE.accentInk}">${escape(text)}</span>`,
      `${FONTS[store].semibold} ${CARD.text}`,
      innerWidth() - size - gap,
    );
    const height = Math.max(label.height, size);
    return card(
      {
        height,
        layers: [
          { input: icon, left: 0, top: Math.round((height - size) / 2) },
          { input: label.input, left: size + gap, top: Math.round((height - label.height) / 2) },
        ],
      },
      PALETTE.accent,
    );
  }

  /** Speed Comparison: WPM and scale bars for both input methods. The numbers are only from the homepage "Promotional Numbers". */
  async function speedCard(store, shot) {
    const width = innerWidth();
    const [barHeight, labelGap, rowGap] = [20, 20, 56].map((value) => Math.round(value * SCALE));
    const rows = [
      { label: shot.typing, wpm: shot.typingWpm, fill: PALETTE.typingBar, ink: PALETTE.text },
      { label: shot.voice, wpm: shot.voiceWpm, fill: PALETTE.voiceBar, ink: PALETTE.accent },
    ];
    const layers = [];
    let top = 0;
    for (const [index, row] of rows.entries()) {
      const label = await pango(
        `<span foreground="${PALETTE.text}">${escape(row.label)}</span>`,
        `${FONTS[store].family} ${CARD.text}`,
      );
      const value = await pango(
        `<span foreground="${row.ink}" font_weight="bold">${row.wpm}</span><span foreground="${PALETTE.muted}" size="60%"> wpm</span>`,
        `${FONTS['en-US'].family} ${Math.round(88 * SCALE)}`,
      );
      const lineHeight = Math.max(label.height, value.height);
      layers.push({ input: label.input, left: 0, top: top + lineHeight - label.height });
      layers.push({
        input: value.input,
        left: width - value.width,
        top: top + lineHeight - value.height,
      });
      top += lineHeight + labelGap;
      const barWidth = Math.round((width * row.wpm) / Math.max(...rows.map((item) => item.wpm)));
      layers.push({
        input: svg(
          width,
          barHeight,
          `<rect width="${barWidth}" height="${barHeight}" rx="${barHeight / 2}" fill="${row.fill}"/>`,
        ),
        left: 0,
        top,
      });
      top += barHeight + (index === rows.length - 1 ? 0 : rowGap);
    }
    return card({ height: top, layers });
  }

  /** Any app: Scene names are displayed in a list format. If there isn’t enough space, lines are automatically added. Only text is displayed; third-party icons are not shown. */
  async function placesCard(store, places) {
    const width = innerWidth();
    const [chipY, chipX, gap] = [24, 40, 24].map((value) => Math.round(value * SCALE));
    const chips = [];
    for (const place of places) {
      const text = await pango(
        `<span foreground="${PALETTE.accent}">${escape(place)}</span>`,
        `${FONTS[store].family} ${CARD.text}`,
      );
      const chipWidth = text.width + chipX * 2;
      const chipHeight = text.height + chipY * 2;
      const chip = await sharp(
        svg(
          chipWidth,
          chipHeight,
          `<rect width="${chipWidth}" height="${chipHeight}" rx="${chipHeight / 2}" fill="${PALETTE.chip}"/>`,
        ),
      )
        .composite([{ input: text.input, left: chipX, top: chipY }])
        .png()
        .toBuffer();
      chips.push({ input: chip, width: chipWidth, height: chipHeight });
    }
    const lines = [[]];
    for (const chip of chips) {
      const line = lines.at(-1);
      const used = line.reduce((sum, item) => sum + item.width + gap, 0);
      if (line.length && used + chip.width > width) lines.push([chip]);
      else line.push(chip);
    }
    const layers = [];
    let top = 0;
    for (const line of lines) {
      const lineWidth = line.reduce((sum, item) => sum + item.width, 0) + gap * (line.length - 1);
      let left = Math.round((width - lineWidth) / 2);
      for (const chip of line) {
        layers.push({ input: chip.input, left, top });
        left += chip.width + gap;
      }
      top += line[0].height + gap;
    }
    return card({ height: top - gap, layers });
  }

  async function rounded(input, width, height, radius) {
    const mask = svg(width, height, `<rect width="${width}" height="${height}" rx="${radius}"/>`);
    return sharp(input)
      .resize(width, height)
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  }

  async function shadowFor(width, height, radius) {
    return sharp(
      svg(
        width + 160,
        height + 160,
        `<rect x="80" y="112" width="${width}" height="${height}" rx="${radius}" fill="${PALETTE.shadow}" fill-opacity="0.30"/>`,
      ),
    )
      .blur(36)
      .png()
      .toBuffer();
  }

  /**
   * Interface screenshot outsourcing, with a light-colored border around it. The screen is cropped to the rounded corners of the real device. Simulator screenshots are rectangular with straight edges.
   * And iOS draws the keyboard border as a rounded corner concentric with the screen's rounded corner. In a right-angled screenshot, the lower left and lower right parts will show two layers of the host background color; only by cropping according to the screen's rounded corner can you get the actual appearance on the actual device.
   */
  async function framed(input, width, height, radius) {
    const bezel = Math.round(14 * SCALE);
    const screen = await rounded(input, width - bezel * 2, height - bezel * 2, radius - bezel);
    return sharp(
      svg(
        width,
        height,
        `<rect width="${width}" height="${height}" rx="${radius}" fill="${PALETTE.bezel}"/>`,
      ),
    )
      .composite([{ input: screen, left: bezel, top: bezel }])
      .png()
      .toBuffer();
  }

  /** Projections of cards wider than the canvas will extend beyond the edge of the canvas; sharp only accepts layers within the canvas, cutting off the parts outside the canvas. */
  async function clip(layer) {
    const { width, height } = await sharp(layer.input).metadata();
    const left = Math.max(0, layer.left);
    const top = Math.max(0, layer.top);
    const right = Math.min(WIDTH, layer.left + width);
    const bottom = Math.min(HEIGHT, layer.top + height);
    if (
      left === layer.left &&
      top === layer.top &&
      right === layer.left + width &&
      bottom === layer.top + height
    )
      return layer;
    const input = await sharp(layer.input)
      .extract({
        left: left - layer.left,
        top: top - layer.top,
        width: right - left,
        height: bottom - top,
      })
      .png()
      .toBuffer();
    return { input, left, top };
  }

  async function write(destination, layers, variant) {
    const visible = await Promise.all(layers.map(clip));
    const layered = await sharp({
      create: { width: WIDTH, height: HEIGHT, channels: 3, background: PALETTE.background },
    })
      .composite([{ input: backdrop(WIDTH, HEIGHT, variant) }, ...visible])
      .png()
      .toBuffer();
    await sharp(layered)
      .flatten({ background: PALETTE.background })
      .removeAlpha()
      .png()
      .toFile(destination);
    const metadata = await sharp(destination).metadata();
    if (metadata.width !== WIDTH || metadata.height !== HEIGHT || metadata.hasAlpha) {
      throw new Error(`${destination} 不是不带 alpha 的 ${WIDTH}×${HEIGHT}`);
    }
    process.stdout.write(
      `已生成 ${path.basename(path.dirname(destination))}/${path.basename(destination)}\n`,
    );
  }

  const titleLayer = (rendered) => ({
    input: rendered.input,
    left: Math.round((WIDTH - rendered.width) / 2),
    top: Math.round(TITLE.center - rendered.height / 2),
  });

  /** Keyboard edge (pixel screenshot): Scans from a known blank area below the input area (band coordinates) towards the left edge and down. The first line that deviates from the blank background is marked. */
  async function keyboardTop(file, below) {
    const { data, info } = await sharp(file)
      .extract({ left: RAW.probeX, top: 0, width: 1, height: RAW.height })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (y) => [0, 1, 2].map((channel) => data[y * info.channels + channel]);
    const start = Math.round(below * RAW.unit);
    const base = pixel(start);
    let differing = 0;
    for (let y = start; y < RAW.height; y += 1) {
      const distance = pixel(y).reduce(
        (sum, value, channel) => sum + Math.abs(value - base[channel]),
        0,
      );
      differing = distance > 24 ? differing + 1 : 0;
      if (differing === 3) return y - 2;
    }
    throw new Error(`${file} 里找不到键盘顶边`);
  }

  /** Slogan: Application icon, large title, and real keyboard area, without the phone screen; the keyboard is placed in the center of the remaining space below the title. */
  async function composeSlogan(store, shot, raw, destination) {
    const iconSize = SLOGAN.icon;
    const icon = await rounded(ICON, iconSize, iconSize, Math.round(iconSize * 0.2237));
    const heading = await title(
      store,
      shot.title,
      await titleSize(store, [shot.title], TITLE.slogan),
    );
    // When the collection end can directly recognize the top edge of the keyboard, it is recorded in band.keyboard (captured image pixels). Otherwise, it scans from below the input area.
    const top = raw.band.keyboard ?? (await keyboardTop(raw.file, raw.band.below));
    const keyboardWidth = SLOGAN.keyboardWidth;
    const keyboardHeight = Math.round(((RAW.height - top) * keyboardWidth) / RAW.width);
    const keyboard = await rounded(
      await sharp(raw.file)
        .extract({ left: 0, top, width: RAW.width, height: RAW.height - top })
        .png()
        .toBuffer(),
      keyboardWidth,
      keyboardHeight,
      SLOGAN.radius,
    );
    const keyboardLeft = Math.round((WIDTH - keyboardWidth) / 2);
    const iconTop = SLOGAN.iconTop;
    const headingTop = iconTop + iconSize + SLOGAN.gap;
    const keyboardTopOnCanvas = Math.round(
      (headingTop + heading.height + HEIGHT - keyboardHeight) / 2,
    );
    await write(
      destination,
      [
        { input: icon, left: Math.round((WIDTH - iconSize) / 2), top: iconTop },
        { input: heading.input, left: Math.round((WIDTH - heading.width) / 2), top: headingTop },
        {
          input: await shadowFor(keyboardWidth, keyboardHeight, SLOGAN.radius),
          left: keyboardLeft - 80,
          top: keyboardTopOnCanvas - 80,
        },
        { input: keyboard, left: keyboardLeft, top: keyboardTopOnCanvas },
      ],
      0,
    );
  }

  /** The remaining seven: Title + Full-screen real package screenshot; When there are cards, they are placed in the center of the band (blank area of the interface). */
  async function composeScreen(store, shot, raw, overlay, size, destination, variant) {
    const height = Math.round(RAW.height * PHONE_SCALE);
    const left = Math.round((WIDTH - PHONE.width) / 2);
    const layers = [
      titleLayer(await title(store, shot.title, size)),
      {
        input: await shadowFor(PHONE.width, height, PHONE.radius),
        left: left - 80,
        top: PHONE.top - 80,
      },
      { input: await framed(raw.file, PHONE.width, height, PHONE.radius), left, top: PHONE.top },
    ];
    if (overlay) {
      const toCanvas = (point) => PHONE.top + point * RAW.unit * PHONE_SCALE;
      const [bandTop, bandBottom] = [toCanvas(raw.band.top), toCanvas(raw.band.bottom)];
      if (overlay.height > bandBottom - bandTop)
        throw new Error(`${store}/${shot.file} 的卡片比界面空白区高，会盖住成稿`);
      const top = Math.round((bandTop + bandBottom - overlay.height) / 2);
      layers.push({
        input: overlay.shadow,
        left: CARD.margin - overlay.blur * 2,
        top: top - overlay.blur * 2,
      });
      layers.push({ input: overlay.body, left: CARD.margin, top });
    }
    await write(destination, layers, variant);
  }

  /** Eight languages: "raw" contains interface screenshots (paths or buffers) for each scenario, which are combined with "band" and sorted in the order of "screenshots.json" into a directory. */
  async function compose(store, locale, raw, directory) {
    const size = await titleSize(
      store,
      locale.shots.filter((shot) => shot.scene !== 'slogan').map((shot) => shot.title),
    );
    const screen = async (shot, name, overlay) =>
      composeScreen(
        store,
        shot,
        raw[name],
        overlay,
        size,
        path.join(directory, shot.file),
        locale.shots.indexOf(shot),
      );
    for (const shot of locale.shots) {
      if (shot.scene === 'slogan')
        await composeSlogan(store, shot, raw.speed, path.join(directory, shot.file));
      else if (shot.scene === 'speed') await screen(shot, 'speed', await speedCard(store, shot));
      else if (shot.scene === 'filler')
        await screen(shot, 'filler', await spokenCard(store, shot.spoken));
      else if (shot.scene === 'format')
        await screen(shot, 'format', await spokenCard(store, [{ text: shot.spoken }]));
      else if (shot.scene === 'write')
        await screen(shot, 'write', await spokenCard(store, [{ text: shot.instruction }]));
      else if (shot.scene === 'translate')
        await screen(shot, 'translate', await spokenCard(store, [{ text: shot.spoken }]));
      else if (shot.scene === 'anyApp')
        await screen(shot, 'anyApp', await placesCard(store, shot.places));
      else if (shot.scene === 'privacy')
        await screen(shot, 'privacy', await bannerCard(store, shot.banner));
      else throw new Error(`未知截图场景 ${shot.scene}`);
    }
  }

  return { compose, keyboardTop };
}
