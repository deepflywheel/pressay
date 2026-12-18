import type { AstroComponentFactory } from 'astro/runtime/server/index.js';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { MAC_READY } from '../src/content/download';
import { SITE_LOCALES, type SiteLocale } from '../src/lib/site-locale';
import {
  PAGE_SLUGS,
  UNPREFIXED_PAGE_PATHS,
  localizedHomePaths,
  localizedPagePaths,
  type PageSlug,
} from '../src/lib/site-pages';
import { createContainer } from './support/container';

type AstroModule = { default: AstroComponentFactory; getStaticPaths?: () => unknown };
type RenderRun = {
  readonly path: string;
  readonly props?: Record<string, unknown>;
  readonly slots?: Record<string, string>;
  readonly page?: boolean;
  readonly contains: readonly string[];
  readonly excludes?: readonly string[];
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly firstRelease?: string;
};

const modules = import.meta.glob<AstroModule>('../src/**/*.astro', { eager: true });
// The test rendering will write the absolute paths of the source files and images into the markers (data-astro-source-file,/@fs/…).
// The checked-out directory name is not the page content. Excluded items are only compared with the HTML after removing it, to avoid misjudgment of the version number in the directory name.
const checkoutRoot = fileURLToPath(new URL('../../../', import.meta.url));
const container = await createContainer();

const localePath = (locale: SiteLocale): string =>
  ({
    'zh-CN': 'zh-hans',
    'en-US': 'en',
    'zh-TW': 'zh-hant',
  })[locale];

const localizedRuns = (path: string, contains: readonly string[]): RenderRun[] =>
  SITE_LOCALES.map((locale) => ({
    path: `/${localePath(locale)}${path}`,
    props: { locale },
    contains,
  }));

const cases: Record<string, readonly RenderRun[]> = {
  '../src/components/billing-page.astro': ['subscribe', 'billing', 'return'].flatMap((mode) =>
    localizedRuns(
      mode === 'return'
        ? '/billing/return/'
        : mode === 'billing'
          ? '/billing-subscription/'
          : `/${mode}/`,
      [`data-billing-page="${mode}"`, 'noindex, nofollow, noarchive'],
    ).map((run) => ({ ...run, props: { ...run.props, mode } })),
  ),
  '../src/components/refund-page.astro': localizedRuns('/refund/', [
    'pressay@deepflywheel.com',
    '<h1',
  ]),
  '../src/pages/[locale]/billing/return.astro': localizedRuns('/billing/return/', [
    'data-billing-page="return"',
    'noindex, nofollow, noarchive',
  ]),
  '../src/components/desktop-login-page.astro': localizedRuns('/desktop-login/', [
    'data-desktop-login',
    'data-open',
    'noindex, nofollow, noarchive',
  ]),
  '../src/components/desktop-completion-page.astro': localizedRuns('/login-complete/', [
    'data-completion-title',
    'data-completion-open',
    'noindex, nofollow, noarchive',
  ]),
  '../src/components/claim-pro-page.astro': localizedRuns('/claim-pro/', [
    'data-claim-title',
    'data-claim-message',
    'noindex, nofollow, noarchive',
    '/login/?next=',
    '/subscribe/',
  ]),
  '../src/components/app-compatibility.astro': [
    {
      path: '/',
      props: { locale: 'zh-CN', download: '/Pressay.dmg' },
      contains: [
        'data-app-marquee',
        'data-marquee-direction="right"',
        'data-marquee-direction="left"',
        'data-app="slack"',
        'data-app="gmail"',
      ],
      excludes: ['<small', 'app-brand'],
    },
  ],
  '../src/components/brand.astro': [
    { path: '/', props: { size: 30 }, contains: ['viewBox="0 0 48 48"'] },
    {
      path: '/',
      props: { size: 30, withWordmark: true },
      contains: ['aria-label="Pressay"', 'viewBox="0 0 251 56"'],
    },
    {
      path: '/',
      props: { wordmarkOnly: true },
      contains: ['viewBox="64.61 7 182.57 45.01"'],
      excludes: ['text-accent'],
    },
  ],
  '../src/components/download-page.astro': [
    ...localizedRuns('/download/', [
      'Pressay-1.7.0.dmg',
      'Pressay-1.7.0-windows.exe',
      '/download/ready/',
      '/download/windows/ready/',
      '/updates/',
    ]),
  ],
  '../src/components/download-label.astro': [
    {
      path: '/en/',
      props: { locale: 'en-US' },
      contains: [
        'data-download-label',
        'data-windows-label="Download for Windows"',
        '>Download Pressay<',
      ],
    },
    {
      path: '/zh-hans/',
      props: { locale: 'zh-CN' },
      contains: ['data-windows-label="下载 Windows 版"', '>下载 Pressay<'],
    },
    {
      path: '/zh-hant/',
      props: { locale: 'zh-TW' },
      contains: ['data-windows-label="下載 Windows 版"', '>下載 Pressay<'],
    },
  ],
  '../src/components/footer.astro': localizedRuns('/', ['/contact/', '<footer']),
  '../src/components/contact-page.astro': localizedRuns('/contact/', [
    'data-contact-page',
    'mailto:pressay@deepflywheel.com',
    'id="contact-about"',
    'id="contact-email"',
  ]),
  '../src/components/device-art.astro': [
    {
      path: '/',
      props: { device: 'computer' },
      contains: ['aria-hidden="true"', 'class="download-computer"', '/images/ridge.webp'],
      excludes: ['class="download-phone"'],
    },
    {
      path: '/',
      props: { device: 'phone' },
      contains: ['aria-hidden="true"', 'class="download-phone"', '/images/shore.webp'],
      excludes: ['class="download-computer"'],
    },
  ],
  // The background color is provided by the theme surface, and the template does not request a background image.
  '../src/components/scene-backdrop.astro': [
    {
      path: '/',
      props: {},
      contains: ['class="scene-backdrop" aria-hidden="true"'],
      excludes: ['fetchpriority'],
    },
  ],
  '../src/components/install-ready.astro': [
    {
      path: '/en/download/ready/',
      props: {
        locale: 'en-US',
        title: MAC_READY.title,
        description: MAC_READY.description,
        steps: MAC_READY.steps,
        installerUrl: 'https://pressay.ai/releases/desktop/macos/1.0.1/Pressay-1.0.1.dmg',
      },
      contains: [
        'Install Pressay',
        'data-shot="mac-dock"',
        'Pressay-1.0.1.dmg</strong>',
        'data-download-file',
      ],
    },
  ],
  // Each interface diagram is rendered once; the system's name varies depending on the language. The file names in the diagrams and the DMG titles do not include version numbers.
  '../src/components/install-shot.astro': [
    {
      path: '/zh-hant/download/ready/',
      props: { locale: 'zh-TW', shot: 'mac-dock', file: 'Pressay-1.1.0.dmg' },
      contains: ['下載項目', 'dock-calendar'],
    },
    {
      path: '/en/download/ready/',
      props: { locale: 'en-US', shot: 'mac-dmg', file: 'Pressay-1.1.0.dmg' },
      contains: ['>Pressay</span>', 'Applications', 'dmg-background'],
      excludes: ['1.1.0'],
    },
    {
      path: '/zh-hans/download/ready/',
      props: { locale: 'zh-CN', shot: 'mac-applications', file: 'Pressay-1.1.0.dmg' },
      contains: ['应用程序', 'finder-row-selected'],
    },
    {
      path: '/en/download/windows/ready/',
      props: { locale: 'en-US', shot: 'windows-downloads', file: 'Pressay-1.1.0-windows.exe' },
      contains: ['>Pressay-windows.exe<', 'Open file'],
      excludes: ['1.1.0'],
    },
    {
      path: '/en/download/windows/ready/',
      props: {
        locale: 'en-US',
        shot: 'windows-downloads',
        file: 'Pressay-1.1.0-beta.2-windows.exe',
      },
      contains: ['>Pressay-windows.exe<'],
      excludes: ['beta'],
    },
    {
      path: '/zh-hans/download/windows/ready/',
      props: { locale: 'zh-CN', shot: 'windows-setup', file: 'Pressay-1.1.0-windows.exe' },
      contains: ['Pressay 安装', '正在安装，请稍候…'],
    },
  ],
  '../src/components/header.astro': [
    // The language menu is a HeroUI Dropdown interactive island: The trigger button is rendered during the construction phase. Menu items such as "Follow System" are loaded only when the menu is opened. The text is delivered through the props of the island.
    {
      path: '/en/help/',
      props: { locale: 'en-US', pathname: '/en/help/' },
      contains: [
        'data-language-trigger',
        'Follow system ({value})',
        '/en/download/',
        'data-mac-download',
      ],
    },
    {
      path: '/en/download/',
      props: { hideCta: true, locale: 'en-US', pathname: '/en/download/' },
      contains: ['data-language-trigger'],
      excludes: ['data-mac-download'],
    },
  ],
  '../src/components/help-doc.astro': [
    {
      path: '/en/help/',
      props: {
        heading: 'Help',
        tocLabel: 'Contents',
        sections: [
          {
            id: 'capture',
            title: 'Capture',
            description: 'Capture help',
            items: [{ question: 'How?', answer: 'Speak.' }],
          },
        ],
      },
      slots: { default: '<p data-footnote>Footnote</p>' },
      contains: ['href="#capture"', 'How?', 'data-footnote'],
    },
  ],
  '../src/components/help-page.astro': localizedRuns('/help/', [
    'href="#',
    'pressay@deepflywheel.com',
  ]),
  '../src/components/hero-demo.astro': localizedRuns('/', [
    'data-speed-demo',
    'data-type-text',
    'waveform',
  ]),
  '../src/components/dictation.astro': localizedRuns('/', [
    'data-cleanup-page="filler"',
    'data-cleanup-page="formatting"',
    'data-spoken-source',
    'data-feature-result',
  ]),
  '../src/components/home-modes.astro': localizedRuns('/', [
    'id="modes"',
    'id="dictation"',
    'id="translation"',
    'id="commands"',
    'class="language-grid"',
    'class="example"',
  ]),
  '../src/components/text-field.astro': localizedRuns('/', ['data-text-field']),
  '../src/components/voice-demo.astro': [
    {
      path: '/',
      props: { locale: 'zh-CN', text: '你好' },
      contains: ['data-voice-demo', 'data-voice-text', '你好'],
    },
  ],
  '../src/components/mac-download.astro': localizedRuns('/download/ready/', [
    'data-download-file',
    'Pressay-1.7.0.dmg',
  ]),
  '../src/components/windows-ready.astro': localizedRuns('/download/windows/ready/', [
    'data-download-file',
    'Pressay-1.7.0-windows.exe',
  ]),
  '../src/pages/[locale]/download/ready.astro': [
    {
      path: '/en/download/ready/',
      props: { locale: 'en-US' },
      page: true,
      contains: ['data-download-file'],
    },
  ],
  '../src/pages/[locale]/download/windows/ready.astro': [
    {
      path: '/en/download/windows/ready/',
      props: { locale: 'en-US' },
      page: true,
      contains: ['data-download-file'],
    },
  ],
  '../src/components/app-window.astro': [
    {
      path: '/',
      props: { app: 'WhatsApp', icon: 'WhatsApp', label: '示意' },
      slots: { default: '<p>原文</p>' },
      contains: [
        'app-window',
        'app-window-header',
        '/app-icons/WhatsApp.webp',
        'WhatsApp',
        'aria-label="示意"',
        '原文',
      ],
    },
  ],
  '../src/components/feature-stack.astro': [
    {
      path: '/',
      props: { instruction: '改得更简洁一点。' },
      slots: { source: '<p>原文</p>', result: '<p>结果</p>' },
      contains: [
        'data-feature-source',
        'data-spoken-source',
        'data-feature-result',
        '原文',
        '改得更简洁一点。',
        '结果',
        'waveform',
      ],
      excludes: ['flow-arrow', 'voice-capsule', 'data-playing'],
    },
  ],
  '../src/components/scene-speech.astro': [
    {
      path: '/',
      contains: ['waveform'],
      excludes: ['scene-instruction', 'scene-shortcut', '<kbd', '<q'],
    },
  ],
  '../src/components/selection-pointer.astro': [
    { path: '/', contains: ['selection-pointer', 'aria-hidden="true"'] },
  ],
  '../src/components/voice-waveform.astro': [
    { path: '/', contains: ['waveform', '--bar-height'], excludes: ['data-playing'] },
  ],
  '../src/components/voice-capsule.astro': [
    {
      path: '/',
      contains: ['waveform'],
      excludes: ['capsule-label', 'capsule-stop', 'capsule-cancel', 'capsule-confirm', '<svg'],
    },
  ],
  '../src/components/reading-index.astro': [
    {
      path: '/en/help/',
      props: { label: 'Contents', items: [{ id: 'intro', title: 'Intro' }] },
      contains: ['href="#intro"', 'Intro'],
    },
  ],
  '../src/components/reply-demo.astro': localizedRuns('/', [
    'class="reply-answer"',
    'data-reply="complete"',
    '/images/ridge.webp',
    'reply-play',
  ]),
  '../src/components/home-page.astro': [
    ...localizedRuns('/', [
      'data-platform-cta',
      'data-speed-demo',
      'id="dictation"',
      'class="reply-demo"',
      'href="https://github.com/deepflywheel/pressay"',
    ]),
    {
      path: '/',
      props: { locale: 'zh-CN' },
      contains: [
        '开源、隐私优先的 AI 语音输入法',
        '我在西门。你别绕了，我去找你。',
        '支持 100 多种语言',
      ],
      excludes: ['速度比打字快 4 倍', '每周节省 1 天'],
    },
    {
      path: '/en/',
      props: { locale: 'en-US' },
      contains: ['Open-source dictation.', 'Let’s meet at three tomorrow.'],
      excludes: ['4× faster than typing.'],
    },
  ],
  '../src/components/platform-list.astro': [
    {
      path: '/',
      props: { download: '/Pressay.dmg' },
      contains: [
        'href="/Pressay.dmg"',
        'data-mac-download',
        'data-windows-download',
        'data-ios-download',
        'data-android-download',
        'platform-icons/windows.svg',
        'platform-icons/android.svg',
      ],
      excludes: ['<small', 'disabled'],
    },
  ],
  '../src/components/home-devices.astro': SITE_LOCALES.map((locale) => ({
    path: `/${localePath(locale)}/`,
    props: { locale, download: `/${localePath(locale)}/download/` },
    contains: [
      'id="devices"',
      'id="download-cta"',
      'data-download-label',
      `href="/${localePath(locale)}/download/"`,
      ...['macos', 'windows', 'ios', 'android'].map(
        (id) => `href="/${localePath(locale)}/download/#${id}"`,
      ),
      'id="ask"',
      'aria-describedby="assistant-hint"',
    ],
    excludes: ['disabled', 'autosend=1'],
  })),
  '../src/components/home-privacy.astro': localizedRuns('/', [
    'id="privacy"',
    'aria-labelledby="privacy-title"',
    'class="privacy-points"',
    'href="https://github.com/deepflywheel/pressay"',
    'data-privacy-point="retention"',
    'data-privacy-point="training"',
    'data-privacy-point="history"',
  ]),
  '../src/components/legal-page.astro': [
    ...localizedRuns('/privacy/', [
      '<article',
      '<h2',
      '<h3',
      'mailto:pressay@deepflywheel.com',
    ]).map((run) => ({ ...run, props: { ...run.props, kind: 'privacy' } })),
    ...localizedRuns('/data-controls/', ['<ul', 'mailto:pressay@deepflywheel.com']).map((run) => ({
      ...run,
      props: { ...run.props, kind: 'data-controls' },
    })),
    ...localizedRuns('/terms/', ['<h2', 'mailto:pressay@deepflywheel.com']).map((run) => ({
      ...run,
      props: { ...run.props, kind: 'terms' },
    })),
  ],
  '../src/components/localized-login-page.astro': localizedRuns('/login/', [
    'data-email-form',
    'data-code-form',
  ]),
  '../src/components/not-found-page.astro': localizedRuns('/404/', [
    '>404<',
    'min-h-[calc(100vh-64px)]',
  ]),
  '../src/components/pricing-page.astro': localizedRuns('/pricing/', [
    'data-plan-cta="pro"',
    'data-plan-cta="free"',
    'data-plan="enterprise"',
    'data-faq',
  ]),
  '../src/components/trust-page.astro': localizedRuns('/trust/', [
    'data-trust-scenarios',
    'id="third-party-services"',
    'href="#your-controls"',
  ]),
  '../src/components/status-page.astro': localizedRuns('/status/', [
    'data-health-title',
    'data-api-label',
    'data-voice-label',
  ]),
  '../src/components/updates-page.astro': [
    // The activated version is patch 1.0 (patches 1.0.1 to 1.0.4 are merged into 1.0). The current version is 1.0, and the patch version number is not displayed. Version 1.1 is not activated and is not listed.
    ...localizedRuns('/updates/', ['v1.0<', 'data-release-version="1.0"']).map((run) => ({
      ...run,
      firstRelease: '1.0',
      excludes: ['v1.0.1', 'v1.0.4', 'data-release-version="1.1"'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.0.4',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.0.4',
      },
    })),
    ...localizedRuns('/updates/', ['v0.9<']).map((run) => ({
      ...run,
      excludes: ['data-release-version="1.0"'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '0.9.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '0.9.0',
      },
    })),
    // The macOS version 1.0.0-beta.* is displayed on the page as "v1.0", without the "Beta" designation.
    ...localizedRuns('/updates/', ['v1.0<', 'data-release-version="1.0"']).map((run) => ({
      ...run,
      firstRelease: '1.0',
      excludes: ['1.0 Beta'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.0.0-beta.1',
        PRESSAY_WINDOWS_RELEASE_VERSION: '0.9.0',
      },
    })),
    // 1.1 is a full-platform update: Both macOS and Windows will activate 1.1, and it is listed above 1.0. The changes are only in the title and three items.
    ...localizedRuns('/updates/', [
      'v1.1<',
      'data-release-version="1.0"',
      'data-release-version="0.1"',
    ]).map((run) => ({
      ...run,
      firstRelease: '1.1',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.1.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.1.0',
      },
    })),
    // 1.2 Similarly, the page only becomes active when both macOS and Windows are activated, preceding 1.1 in order.
    ...localizedRuns('/updates/', [
      'v1.2<',
      'data-release-version="1.1"',
      'data-release-version="1.0"',
    ]).map((run) => ({
      ...run,
      firstRelease: '1.2',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.2.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.2.0',
      },
    })),
    // 1.3 Similarly, both macOS and Windows must be activated before proceeding to the next page. This section is listed after 1.2.
    ...localizedRuns('/updates/', [
      'v1.3<',
      'data-release-version="1.2"',
      'data-release-version="1.1"',
    ]).map((run) => ({
      ...run,
      firstRelease: '1.3',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.3.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.3.0',
      },
    })),
    // 1.4 Similarly, both macOS and Windows must be activated before proceeding to the next page. This section is ranked above 1.3.
    ...localizedRuns('/updates/', [
      'v1.4<',
      'data-release-version="1.3"',
      'data-release-version="1.2"',
    ]).map((run) => ({
      ...run,
      firstRelease: '1.4',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.4.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.4.0',
      },
    })),
    ...localizedRuns('/updates/', ['v1.7<', 'data-release-version="1.6"']).map((run) => ({
      ...run,
      firstRelease: '1.7',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.7.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.7.0',
      },
    })),
    ...localizedRuns('/updates/', ['v1.6<', 'data-release-version="1.5"']).map((run) => ({
      ...run,
      firstRelease: '1.6',
      excludes: ['data-release-version="1.7"'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.6.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.6.0',
      },
    })),
    ...localizedRuns('/updates/', ['v1.5<', 'data-release-version="1.4"']).map((run) => ({
      ...run,
      firstRelease: '1.5',
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.5.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.5.0',
      },
    })),
    // Either an older Windows build or a macOS prerelease keeps 1.4 as the current update.
    ...[
      { mac: '1.5.0', windows: '1.4.2' },
      { mac: '1.5.0-beta.1', windows: '1.5.0' },
    ].flatMap(({ mac, windows }) =>
      localizedRuns('/updates/', ['v1.4<']).map((run) => ({
        ...run,
        firstRelease: '1.4',
        excludes: ['data-release-version="1.5"'],
        environment: {
          PRESSAY_MACOS_RELEASE_VERSION: mac,
          PRESSAY_WINDOWS_RELEASE_VERSION: windows,
        },
      })),
    ),
    // Only when macOS is activated to version 1.4, version 1.3 remains the current version.
    ...localizedRuns('/updates/', ['v1.3<']).map((run) => ({
      ...run,
      firstRelease: '1.3',
      excludes: ['v1.4<'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.4.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.3.1',
      },
    })),
    // Only when macOS is activated to version 1.3, version 1.2 remains the current version.
    ...localizedRuns('/updates/', ['v1.2<']).map((run) => ({
      ...run,
      firstRelease: '1.2',
      excludes: ['v1.3<'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.3.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.2.1',
      },
    })),
    // Only when macOS is activated to version 1.2, version 1.1 remains the current version.
    ...localizedRuns('/updates/', ['v1.1<']).map((run) => ({
      ...run,
      firstRelease: '1.1',
      excludes: ['v1.2<'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.2.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.1.0',
      },
    })),
    // Only when macOS is activated at version 1.1, the current version remains 1.0.
    ...localizedRuns('/updates/', ['v1.0<']).map((run) => ({
      ...run,
      firstRelease: '1.0',
      excludes: ['v1.1<'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.1.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.0.4',
      },
    })),
    // Patches are not issued separately: Patches for two platforms upgraded to 1.1 still have the current version of 1.1, without a patch version number.
    ...localizedRuns('/updates/', ['v1.1<', 'data-release-version="1.0"']).map((run) => ({
      ...run,
      firstRelease: '1.1',
      excludes: ['v1.1.2'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.1.2',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.1.2',
      },
    })),
    // Pre-release versions lower than the official version with the same core are not considered activated at version 1.1.
    {
      path: '/en/updates/',
      props: { locale: 'en-US' },
      contains: ['v1.0<'],
      firstRelease: '1.0',
      excludes: ['v1.1<'],
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '1.1.0-beta.1',
        PRESSAY_WINDOWS_RELEASE_VERSION: '1.1.0',
      },
    },
    {
      path: '/en/updates/',
      props: { locale: 'en-US' },
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '0.8.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '0.9.0',
      },
      contains: ['v0.8<'],
      excludes: ['v0.9<'],
    },
    {
      path: '/en/updates/',
      props: { locale: 'en-US' },
      environment: {
        PRESSAY_MACOS_RELEASE_VERSION: '0.9.0',
        PRESSAY_WINDOWS_RELEASE_VERSION: '0.8.0',
      },
      contains: ['v0.8<'],
      excludes: ['v0.9<'],
    },
  ],
  '../src/layouts/base.astro': [
    {
      path: '/en/test/',
      props: {
        title: 'Test',
        description: 'Description',
        noIndex: true,
        hideFooter: true,
        hideHeaderCta: true,
        mainClass: 'test-main',
      },
      slots: { default: '<p data-slot>Body</p>' },
      contains: ['lang="en-US"', 'noindex, nofollow, noarchive', 'data-slot', 'class="test-main"'],
      excludes: ['<footer'],
    },
    {
      path: '/zh-hant/test/',
      props: { title: '測試', description: '描述', locale: 'zh-TW' },
      slots: { default: '正文' },
      contains: ['lang="zh-Hant-TW"', '<footer', '正文'],
    },
  ],
  '../src/layouts/prose.astro': [
    {
      path: '/en/legal/',
      props: {
        title: 'Policy',
        description: 'Policy description',
        heading: 'Policy',
        updated: '2026-08-01',
        locale: 'en-US',
      },
      slots: { default: '<h2>Terms</h2>' },
      contains: ['Last updated', 'August 1, 2026', '<h2>Terms</h2>'],
    },
    {
      path: '/zh-hans/legal/',
      props: { title: '政策', description: '说明', heading: '政策', locale: 'zh-CN' },
      slots: { default: '<p>正文</p>' },
      contains: ['<p>正文</p>'],
      excludes: ['最近更新:'],
    },
    {
      path: '/zh-hans/legal/',
      props: { title: '政策', description: '说明', heading: '政策', updated: '2026-08-01' },
      slots: { default: '<p>正文</p>' },
      contains: ['最近更新', '2026年8月1日'],
    },
  ],
  '../src/components/locale-gateway.astro': [
    {
      path: '/',
      page: true,
      contains: [
        'href="/en/"',
        'href="/zh-hans/"',
        '<link rel="canonical" href="https://pressay.ai/"',
      ],
      excludes: ['noindex'],
    },
    {
      path: '/privacy/',
      page: true,
      props: { path: 'privacy/' },
      contains: [
        'href="/zh-hans/privacy/"',
        'href="https://pressay.ai/zh-hant/privacy/"',
        'name="robots" content="noindex"',
        'hreflang="x-default" href="https://pressay.ai/"',
      ],
      excludes: ['rel="canonical"'],
    },
  ],
  '../src/pages/404.astro': [
    { path: '/404/', page: true, contains: ['>404<', 'lang="zh-CN"', 'location.replace'] },
  ],
  '../src/pages/[...path].astro': UNPREFIXED_PAGE_PATHS.map((path) => ({
    path: `/${path}/`,
    page: true,
    props: { path: `${path}/` },
    contains: [
      `href="/en/${path}/"`,
      `href="/zh-hans/${path}/"`,
      `href="/zh-hant/${path}/"`,
      'content="noindex"',
    ],
  })),
  '../src/pages/[locale]/[slug].astro': PAGE_SLUGS.map((slug: PageSlug) => ({
    path: `/en/${slug}/`,
    page: true,
    props: { locale: 'en-US', slug },
    contains: ['<title>', '<main'],
  })),
  '../src/pages/[locale]/index.astro': SITE_LOCALES.map((locale) => ({
    path: `/${localePath(locale)}/`,
    page: true,
    props: { locale },
    contains: ['data-platform-cta', '<title>'],
  })),
  '../src/pages/en/404.astro': [
    { path: '/en/404/', page: true, contains: ['>404<', 'lang="en-US"'] },
  ],
  '../src/pages/get.astro': [
    {
      path: '/get/',
      page: true,
      contains: [
        'content="noindex"',
        'href="https://play.google.com/store/apps/details?id=com.deepflywheel.pressay"',
        'href="https://testflight.apple.com/join/gNFpgVwc"',
        'Join the beta on',
        'href="/download/"',
      ],
      excludes: ['.apk', 'apps.apple.com', 'data-store-pending'],
    },
  ],
  '../src/pages/index.astro': [
    {
      path: '/',
      page: true,
      contains: ['aria-label="Language"', 'href="/en/"', 'hreflang="x-default"'],
    },
  ],
  '../src/pages/zh-hans/404.astro': [
    { path: '/zh-hans/404/', page: true, contains: ['>404<', 'lang="zh-CN"'] },
  ],
  '../src/pages/zh-hant/404.astro': [
    { path: '/zh-hant/404/', page: true, contains: ['>404<', 'lang="zh-Hant-TW"'] },
  ],
};

describe('Astro 生产模板可执行覆盖', () => {
  it('每个生产 Astro 模块都有实际渲染场景', () => {
    expect(Object.keys(cases).sort()).toEqual(Object.keys(modules).sort());
  });

  it('动态页面自身的 getStaticPaths 执行完整三语路由', () => {
    expect(modules['../src/pages/[locale]/[slug].astro']?.getStaticPaths?.()).toEqual(
      localizedPagePaths(),
    );
    expect(modules['../src/pages/[locale]/index.astro']?.getStaticPaths?.()).toEqual(
      localizedHomePaths(),
    );
    expect(modules['../src/pages/[locale]/billing/return.astro']?.getStaticPaths?.()).toEqual(
      localizedHomePaths(),
    );
    // The prefixless gateway covers each content page.
    expect(modules['../src/pages/[...path].astro']?.getStaticPaths?.()).toEqual(
      UNPREFIXED_PAGE_PATHS.map((path) => ({ params: { path }, props: { path: `${path}/` } })),
    );
    const readyPaths = [
      { params: { locale: 'zh-hans' }, props: { locale: 'zh-CN' } },
      { params: { locale: 'en' }, props: { locale: 'en-US' } },
      { params: { locale: 'zh-hant' }, props: { locale: 'zh-TW' } },
    ];

    expect(modules['../src/pages/[locale]/download/ready.astro']?.getStaticPaths?.()).toEqual(
      readyPaths,
    );
    expect(
      modules['../src/pages/[locale]/download/windows/ready.astro']?.getStaticPaths?.(),
    ).toEqual(readyPaths);
  });

  for (const [modulePath, runs] of Object.entries(cases)) {
    it(`${modulePath} 通过 Astro Container 渲染并满足行为契约`, async () => {
      const component = modules[modulePath]?.default;

      expect(component, `${modulePath} 未由 Astro/Vite 编译`).toBeDefined();
      for (const run of runs) {
        const previousEnvironment = Object.fromEntries(
          Object.keys(run.environment ?? {}).map((key) => [key, process.env[key]]),
        );
        try {
          for (const [key, value] of Object.entries(run.environment ?? {})) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
          const html = await container.renderToString(component!, {
            request: new Request(new URL(run.path, 'https://pressay.ai')),
            props: run.props,
            slots: run.slots,
            partial: !run.page,
          });
          expect(html.trim(), `${modulePath} ${run.path} 渲染为空`).not.toBe('');
          expect(html, '官网正文直接显示，不依赖滚动显影').not.toContain('data-reveal');
          for (const expected of run.contains)
            expect(html, `${modulePath} ${run.path} 缺 ${expected}`).toContain(expected);
          const visible = html.replaceAll(checkoutRoot, '/');
          for (const excluded of run.excludes ?? [])
            expect(visible, `${modulePath} ${run.path} 不应含 ${excluded}`).not.toContain(excluded);
          if (run.firstRelease) {
            expect(/data-release-version="([^"]+)"/u.exec(html)?.[1]).toBe(run.firstRelease);
            const firstArticle = html.split('<article')[1]?.split('</article>')[0] ?? '';
            expect(firstArticle.match(/<li\b/gu)).toHaveLength(3);
            expect(firstArticle).toContain('data-slot="card"');
            expect(firstArticle).toContain('<time');
            expect(firstArticle).not.toContain('data-release-check');
            expect(firstArticle).not.toContain('✓');
          }
        } finally {
          for (const [key, value] of Object.entries(previousEnvironment)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
        }
      }
    });
  }
});
