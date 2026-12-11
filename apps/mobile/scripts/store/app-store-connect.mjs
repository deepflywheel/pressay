import { resolveAppleApiCredentials } from '../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs';
import { spawnSync } from 'node:child_process';
import { createHash, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertRejectedItems, runIosReviewGate } from './ios-review/index.mjs';
import { assertStoreListing } from './check-store-listing.mjs';

const root = new URL('../../', import.meta.url);
const storedConfig = JSON.parse(
  await readFile(new URL('store/app-store/config.json', root), 'utf8'),
);
const buildOverride = process.env.PRESSAY_STORE_BUILD;
if (buildOverride && !/^\d+$/.test(buildOverride)) {
  throw new Error('PRESSAY_STORE_BUILD 必须是纯数字构建号');
}
const config = { ...storedConfig, ...(buildOverride ? { build: buildOverride } : {}) };
const command = process.argv[2] ?? 'status';
const reviewFile = process.env.PRESSAY_APP_STORE_REVIEW_FILE;
const needsReview = ['beta-review', 'submit-review', 'testflight', 'review'].includes(command);
if (needsReview && !reviewFile)
  throw new Error('请通过 PRESSAY_APP_STORE_REVIEW_FILE 指定审核配置');
const review = reviewFile ? JSON.parse(await readFile(reviewFile, 'utf8')) : undefined;
const ageRating = JSON.parse(
  await readFile(new URL('store/app-store/age-rating.json', root), 'utf8'),
);
const locales = Object.fromEntries(
  await Promise.all(
    ['en-US', 'zh-Hans', 'zh-Hant'].map(async (locale) => [
      locale,
      JSON.parse(await readFile(new URL(`store/app-store/${locale}.json`, root), 'utf8')),
    ]),
  ),
);
let iosReview;
if (command === 'testflight') iosReview = await runIosReviewGate('upload');
if (command === 'submit-review') iosReview = await runIosReviewGate('submit');
const apiRoot = 'https://api.appstoreconnect.apple.com';
const screenshotRoot =
  process.env.APP_STORE_SCREENSHOT_ROOT ??
  fileURLToPath(new URL('../../artifacts/mobile/app-store/screenshots/', root));

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function makeToken() {
  const credential = resolveAppleApiCredentials('app-store');
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'ES256', kid: credential.keyId, typ: 'JWT' })}.${encode({
    iss: credential.issuer,
    iat: now,
    exp: now + 600,
    aud: 'appstoreconnect-v1',
  })}`;
  const signer = createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer
    .sign({
      key: readFileSync(credential.keyPath),
      dsaEncoding: 'ieee-p1363',
    })
    .toString('base64url');
  return `${unsigned}.${signature}`;
}

async function request(path, options = {}) {
  const response = await fetch(`${apiRoot}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${makeToken()}`,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${path} 失败（${response.status}）：${JSON.stringify(body?.errors ?? body)}`,
    );
  }
  return body;
}

async function requestOptional(path) {
  try {
    return await request(path);
  } catch (error) {
    if (error instanceof Error && error.message.includes('失败（404）'))
      return { data: null, included: [] };
    throw error;
  }
}

async function context() {
  const appInfos = await request(`/v1/apps/${config.appId}/appInfos?include=appInfoLocalizations`);
  const versions = await request(
    `/v1/apps/${config.appId}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${config.version}&include=appStoreVersionLocalizations,build`,
  );
  const appInfo = appInfos.data[0];
  const version = versions.data[0];
  if (!appInfo || !version)
    throw new Error(`找不到 Pressay iOS ${config.version} 的 App Store 记录`);
  return {
    appInfo,
    appInfoLocalizations: appInfos.included ?? [],
    version,
    versionLocalizations:
      versions.included?.filter((item) => item.type === 'appStoreVersionLocalizations') ?? [],
  };
}

async function retargetCandidateVersion() {
  const target = await request(
    `/v1/apps/${config.appId}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${encodeURIComponent(config.version)}&limit=50`,
  );
  if (target.data.length > 1) {
    throw new Error(`无法唯一定位当前内部候选 ${config.version}`);
  }
  if (target.data.length === 1) {
    if (target.data[0].attributes.appVersionState !== 'PREPARE_FOR_SUBMISSION') {
      throw new Error(`App Store ${config.version} 不是可编辑的内部候选，拒绝重定向`);
    }
    console.log(`App Store 内部候选记录已经是 ${config.version}`);
    return;
  }
  const sourceCandidateVersion = requireEnv('APP_STORE_SOURCE_CANDIDATE_VERSION');
  if (sourceCandidateVersion === config.version) {
    throw new Error('源候选标识与当前候选相同，但 App Store 中不存在当前候选记录');
  }
  const source = await request(
    `/v1/apps/${config.appId}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${encodeURIComponent(sourceCandidateVersion)}&limit=50`,
  );
  if (source.data.length !== 1) throw new Error(`无法唯一定位源内部候选 ${sourceCandidateVersion}`);
  if (source.data[0].attributes.appVersionState !== 'PREPARE_FOR_SUBMISSION') {
    throw new Error(`源内部候选 ${sourceCandidateVersion} 不是 PREPARE_FOR_SUBMISSION，拒绝重定向`);
  }
  await request(`/v1/appStoreVersions/${source.data[0].id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'appStoreVersions',
        id: source.data[0].id,
        attributes: { versionString: config.version },
      },
    }),
  });
  console.log(`已把 App Store 内部候选记录从 ${sourceCandidateVersion} 重定向为 ${config.version}`);
}

async function upsertAppInfoLocalization(appInfo, existing, locale, values) {
  const attributes = {
    name: values.name,
    subtitle: values.subtitle,
    privacyPolicyUrl: values.privacyPolicyUrl,
  };
  if (existing) {
    return request(`/v1/appInfoLocalizations/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: { type: 'appInfoLocalizations', id: existing.id, attributes },
      }),
    });
  }
  return request('/v1/appInfoLocalizations', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'appInfoLocalizations',
        attributes: { locale, ...attributes },
        relationships: { appInfo: { data: { type: 'appInfos', id: appInfo.id } } },
      },
    }),
  });
}

async function upsertVersionLocalization(version, existing, locale, values) {
  const { name: _name, subtitle: _subtitle, privacyPolicyUrl: _privacy, ...attributes } = values;
  if (existing) {
    return request(`/v1/appStoreVersionLocalizations/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: { type: 'appStoreVersionLocalizations', id: existing.id, attributes },
      }),
    });
  }
  return request('/v1/appStoreVersionLocalizations', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'appStoreVersionLocalizations',
        attributes: { locale, ...attributes },
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } },
      },
    }),
  });
}

async function sync() {
  assertStoreListing({ reviewFile: process.env.PRESSAY_APP_STORE_REVIEW_FILE });
  let current = await context();
  for (const [locale, values] of Object.entries(locales)) {
    await upsertAppInfoLocalization(
      current.appInfo,
      current.appInfoLocalizations.find((item) => item.attributes.locale === locale),
      locale,
      values,
    );
    console.log(`已同步 App 信息 ${locale}`);
  }
  // When adding new app information languages, App Store Connect will automatically create localized versions in the same language.
  // Must be reread before upserting to avoid treating automatically created records as non-existent.
  current = await context();
  for (const [locale, values] of Object.entries(locales)) {
    await upsertVersionLocalization(
      current.version,
      current.versionLocalizations.find((item) => item.attributes.locale === locale),
      locale,
      values,
    );
    console.log(`已同步版本信息 ${locale}`);
  }
  await request(`/v1/appStoreVersions/${current.version.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'appStoreVersions',
        id: current.version.id,
        attributes: { copyright: config.copyright },
      },
    }),
  });
  await request(`/v1/appInfos/${current.appInfo.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'appInfos',
        id: current.appInfo.id,
        relationships: {
          primaryCategory: { data: { type: 'appCategories', id: config.primaryCategory } },
          secondaryCategory: { data: { type: 'appCategories', id: config.secondaryCategory } },
        },
      },
    }),
  });
  await request(`/v1/apps/${config.appId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'apps',
        id: config.appId,
        attributes: { contentRightsDeclaration: config.contentRightsDeclaration },
      },
    }),
  });
  console.log('已同步版本版权与类别');
}

/**
 * Review information shared between the App Store and TestFlight: The review account is the identity for app store review.
 * The password is its fixed verification code, which is injected only at runtime; the value in App Store Connect is retained by default for phone.
 */
function reviewAttributes(existing) {
  const contactPhone = process.env[review.contact.phoneEnv] ?? existing?.contactPhone;
  if (!contactPhone) {
    throw new Error(
      `缺少环境变量 ${review.contact.phoneEnv}，且 App Store Connect 没有可保留的审核电话`,
    );
  }
  const demoAccountPassword = review.demoAccountRequired
    ? process.env[review.demoAccount.passwordEnv]
    : undefined;
  if (review.demoAccountRequired && !/^\d{6}$/u.test(demoAccountPassword ?? '')) {
    throw new Error(`缺少环境变量 ${review.demoAccount.passwordEnv}（审核账号的六位固定验证码）`);
  }
  return {
    contactFirstName: review.contact.firstName,
    contactLastName: review.contact.lastName,
    contactEmail: review.contact.email,
    contactPhone,
    demoAccountRequired: review.demoAccountRequired,
    ...(review.demoAccountRequired
      ? { demoAccountName: review.demoAccount.name, demoAccountPassword }
      : {}),
    notes: review.notes,
  };
}

async function syncReview() {
  const current = await context();
  const existing = await request(`/v1/appStoreVersions/${current.version.id}/appStoreReviewDetail`);
  const attributes = reviewAttributes(existing.data?.attributes);
  if (existing.data) {
    await request(`/v1/appStoreReviewDetails/${existing.data.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'appStoreReviewDetails',
          id: existing.data.id,
          attributes,
        },
      }),
    });
  } else {
    await request('/v1/appStoreReviewDetails', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'appStoreReviewDetails',
          attributes,
          relationships: {
            appStoreVersion: { data: { type: 'appStoreVersions', id: current.version.id } },
          },
        },
      }),
    });
  }
  console.log('已同步审核联系人和审核说明');
}

/** External Beta version App review information is displayed on the App, with one copy for each App. */
async function syncBetaReview() {
  const existing = await request(`/v1/apps/${config.appId}/betaAppReviewDetail`);
  if (!existing.data) throw new Error('App Store Connect 没有返回 Beta 版 App 审核信息');
  await request(`/v1/betaAppReviewDetails/${existing.data.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'betaAppReviewDetails',
        id: existing.data.id,
        attributes: reviewAttributes(existing.data.attributes),
      },
    }),
  });
  const synced = (await request(`/v1/apps/${config.appId}/betaAppReviewDetail`)).data.attributes;
  console.log(
    JSON.stringify(
      {
        demoAccountRequired: synced.demoAccountRequired,
        demoAccountName: synced.demoAccountName ?? null,
        demoAccountPasswordPresent: Boolean(synced.demoAccountPassword),
        notesPresent: Boolean(synced.notes),
      },
      null,
      2,
    ),
  );
}

async function syncAgeRating() {
  const current = await context();
  const declaration = await request(`/v1/appInfos/${current.appInfo.id}/ageRatingDeclaration`);
  await request(`/v1/ageRatingDeclarations/${declaration.data.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'ageRatingDeclarations',
        id: declaration.data.id,
        attributes: ageRating,
      },
    }),
  });
  console.log('已同步年龄分级问卷');
}

async function findUploadedBuild() {
  const response = await request(
    `/v1/builds?filter[app]=${config.appId}&include=preReleaseVersion,buildBetaDetail&sort=-uploadedDate&limit=20`,
  );
  const preReleaseVersions = new Map(
    (response.included ?? [])
      .filter((item) => item.type === 'preReleaseVersions')
      .map((item) => [item.id, item]),
  );
  const build = response.data.find((item) => {
    const preReleaseVersionId = item.relationships?.preReleaseVersion?.data?.id;
    return (
      item.attributes.version === config.build &&
      preReleaseVersions.get(preReleaseVersionId)?.attributes.version === config.version
    );
  });
  if (!build) return null;
  const betaDetail = (response.included ?? []).find(
    (item) =>
      item.type === 'buildBetaDetails' &&
      (item.relationships?.build?.data?.id === build.id || item.id === build.id),
  );
  return { build, betaDetail };
}

async function listUploadedBuilds() {
  const response = await request(
    `/v1/builds?filter[app]=${config.appId}&include=preReleaseVersion,buildBetaDetail&sort=-uploadedDate&limit=200`,
  );
  const preReleaseVersions = new Map(
    (response.included ?? [])
      .filter((item) => item.type === 'preReleaseVersions')
      .map((item) => [item.id, item.attributes.version]),
  );
  const betaDetails = new Map(
    (response.included ?? [])
      .filter((item) => item.type === 'buildBetaDetails')
      .map((item) => [item.relationships?.build?.data?.id ?? item.id, item]),
  );
  return response.data.map((build) => ({
    build,
    marketingVersion:
      preReleaseVersions.get(build.relationships?.preReleaseVersion?.data?.id) ?? null,
    betaDetail: betaDetails.get(build.id) ?? null,
  }));
}

async function inspectBuilds() {
  const builds = await listUploadedBuilds();
  console.log(
    JSON.stringify(
      builds.map(({ build, marketingVersion, betaDetail }) => ({
        id: build.id,
        version: marketingVersion,
        build: build.attributes.version,
        uploadedDate: build.attributes.uploadedDate,
        processingState: build.attributes.processingState,
        expired: build.attributes.expired,
        internalBetaState: betaDetail?.attributes.internalBuildState ?? null,
      })),
      null,
      2,
    ),
  );
}

async function syncBetaLocalizations() {
  const current = await request(`/v1/betaAppLocalizations?filter[app]=${config.appId}&limit=200`);
  for (const [locale, values] of Object.entries(locales)) {
    const existing = current.data.find((item) => item.attributes.locale === locale);
    const attributes = {
      description: values.description,
      feedbackEmail: review.contact.email,
      marketingUrl: values.marketingUrl,
      privacyPolicyUrl: values.privacyPolicyUrl,
    };
    if (existing) {
      await request(`/v1/betaAppLocalizations/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          data: {
            type: 'betaAppLocalizations',
            id: existing.id,
            attributes,
          },
        }),
      });
    } else {
      await request('/v1/betaAppLocalizations', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'betaAppLocalizations',
            attributes: { locale, ...attributes },
            relationships: { app: { data: { type: 'apps', id: config.appId } } },
          },
        }),
      });
    }
    console.log(`已同步 TestFlight 信息 ${locale}`);
  }
}

async function ensureInternalBetaGroup(buildId) {
  const groups = await request(`/v1/betaGroups?filter[app]=${config.appId}&limit=200`);
  let group = groups.data.find(
    (item) => item.attributes.name === config.testFlightGroup && item.attributes.isInternalGroup,
  );
  if (!group) {
    group = (
      await request('/v1/betaGroups', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'betaGroups',
            attributes: {
              name: config.testFlightGroup,
              isInternalGroup: true,
              feedbackEnabled: true,
            },
            relationships: { app: { data: { type: 'apps', id: config.appId } } },
          },
        }),
      })
    ).data;
    console.log(`已创建内部测试组 ${config.testFlightGroup}`);
  }
  const builds = await request(`/v1/betaGroups/${group.id}/relationships/builds`);
  if (!builds.data.some((item) => item.id === buildId)) {
    await request(`/v1/betaGroups/${group.id}/relationships/builds`, {
      method: 'POST',
      body: JSON.stringify({
        data: [{ type: 'builds', id: buildId }],
      }),
    });
    console.log(`已把 build ${config.build} 加入内部测试组`);
  }
  return group;
}

async function ensureBetaTester(group) {
  const email = process.env.APP_TESTER_EMAIL;
  if (!email) {
    console.log('未设置 APP_TESTER_EMAIL，跳过测试账号关联');
    return null;
  }
  const testers = await request(
    `/v1/betaTesters?filter[email]=${encodeURIComponent(email)}&limit=20`,
  );
  let tester = testers.data.find(
    (item) => item.attributes.email.toLowerCase() === email.toLowerCase(),
  );
  if (!tester) {
    tester = (
      await request('/v1/betaTesters', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'betaTesters',
            attributes: { email },
            relationships: {
              betaGroups: { data: [{ type: 'betaGroups', id: group.id }] },
            },
          },
        }),
      })
    ).data;
    console.log(`已创建 TestFlight 测试账号 ${email}`);
    return tester;
  }
  const groupTesters = await request(`/v1/betaGroups/${group.id}/relationships/betaTesters`);
  if (!groupTesters.data.some((item) => item.id === tester.id)) {
    await request(`/v1/betaGroups/${group.id}/relationships/betaTesters`, {
      method: 'POST',
      body: JSON.stringify({
        data: [{ type: 'betaTesters', id: tester.id }],
      }),
    });
    console.log(`已把 ${email} 加入 ${group.attributes.name}`);
  }
  return tester;
}

function printBuildStatus(uploaded) {
  if (!uploaded) {
    console.log(
      JSON.stringify(
        { version: config.version, build: config.build, processingState: 'NOT_VISIBLE' },
        null,
        2,
      ),
    );
    return;
  }
  console.log(
    JSON.stringify(
      {
        id: uploaded.build.id,
        version: config.version,
        build: uploaded.build.attributes.version,
        uploadedDate: uploaded.build.attributes.uploadedDate,
        processingState: uploaded.build.attributes.processingState,
        expired: uploaded.build.attributes.expired,
        autoNotifyEnabled: uploaded.betaDetail?.attributes.autoNotifyEnabled ?? null,
        internalBetaState: uploaded.betaDetail?.attributes.internalBuildState ?? null,
        externalBetaState: uploaded.betaDetail?.attributes.externalBuildState ?? null,
      },
      null,
      2,
    ),
  );
}

async function configureTestFlight() {
  await syncBetaLocalizations();
  const uploaded = await findUploadedBuild();
  printBuildStatus(uploaded);
  if (!uploaded || uploaded.build.attributes.processingState !== 'VALID') {
    throw new Error('Apple 尚未完成 build 处理，请稍后重试 store:testflight');
  }
  const group = await ensureInternalBetaGroup(uploaded.build.id);
  const tester = await ensureBetaTester(group);
  console.log(
    JSON.stringify(
      {
        groupId: group.id,
        groupName: group.attributes.name,
        buildId: uploaded.build.id,
        tester: tester?.attributes.email ?? null,
      },
      null,
      2,
    ),
  );
}

async function configureCommercial() {
  const currentAvailability = await requestOptional(`/v1/apps/${config.appId}/appAvailabilityV2`);
  if (!currentAvailability.data) {
    const territories = await request('/v1/territories?limit=200');
    const selectedIds = new Set(config.initialTerritories);
    for (const id of selectedIds) {
      if (!territories.data.some((item) => item.id === id)) {
        throw new Error(`App Store Connect 不支持销售地区 ${id}`);
      }
    }
    const inline = territories.data.map((territory, index) => ({
      type: 'territoryAvailabilities',
      id: `\${territory-${index + 1}}`,
      attributes: { available: selectedIds.has(territory.id), preOrderEnabled: false },
      relationships: { territory: { data: { type: 'territories', id: territory.id } } },
    }));
    await request('/v2/appAvailabilities', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'appAvailabilities',
          attributes: { availableInNewTerritories: false },
          relationships: {
            app: { data: { type: 'apps', id: config.appId } },
            territoryAvailabilities: {
              data: inline.map((item) => ({ type: item.type, id: item.id })),
            },
          },
        },
        included: inline,
      }),
    });
    console.log(`已配置首发销售地区：${config.initialTerritories.join(', ')}`);
  } else {
    console.log('销售地区已经存在，未覆盖现有设置');
  }

  const currentPrice = await requestOptional(`/v1/apps/${config.appId}/appPriceSchedule`);
  const manualPrices = currentPrice.data
    ? await request(`/v1/appPriceSchedules/${currentPrice.data.id}/manualPrices?limit=1`)
    : { data: [] };
  const automaticPrices = currentPrice.data
    ? await request(`/v1/appPriceSchedules/${currentPrice.data.id}/automaticPrices?limit=1`)
    : { data: [] };
  if (!currentPrice.data || (manualPrices.data.length === 0 && automaticPrices.data.length === 0)) {
    const pricePoints = await request(
      `/v1/apps/${config.appId}/appPricePoints?filter[territory]=${config.baseTerritory}&limit=200`,
    );
    const free = pricePoints.data.find((item) => Number(item.attributes.customerPrice) === 0);
    if (!free) throw new Error(`${config.baseTerritory} 没有找到免费价格点`);
    const priceId = '${initial-free-price}';
    await request('/v1/appPriceSchedules', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'appPriceSchedules',
          relationships: {
            app: { data: { type: 'apps', id: config.appId } },
            baseTerritory: { data: { type: 'territories', id: config.baseTerritory } },
            manualPrices: { data: [{ type: 'appPrices', id: priceId }] },
          },
        },
        included: [
          {
            type: 'appPrices',
            id: priceId,
            attributes: { startDate: null, endDate: null },
            relationships: { appPricePoint: { data: { type: 'appPricePoints', id: free.id } } },
          },
        ],
      }),
    });
    console.log(`已配置免费下载，基准地区 ${config.baseTerritory}`);
  } else {
    console.log('价格计划已经存在，未覆盖现有设置');
  }
}

async function attachBuild() {
  const current = await context();
  const uploaded = await findUploadedBuild();
  printBuildStatus(uploaded);
  if (!uploaded || uploaded.build.attributes.processingState !== 'VALID') {
    throw new Error('Apple 尚未完成 build 处理，暂时不能绑定 App Store 候选记录');
  }
  if (current.version.relationships.build.data?.id === uploaded.build.id) {
    console.log(`App Store 候选记录已经绑定 build ${config.build}`);
    return;
  }
  await request(`/v1/appStoreVersions/${current.version.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'appStoreVersions',
        id: current.version.id,
        relationships: { build: { data: { type: 'builds', id: uploaded.build.id } } },
      },
    }),
  });
  console.log(`已把 build ${config.build} 绑定到 App Store 候选记录 ${config.version}`);
}

async function cancelReview() {
  const submissions = await request(`/v1/apps/${config.appId}/reviewSubmissions?limit=50`);
  const active = submissions.data.find((item) =>
    ['WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(item.attributes.state),
  );
  if (!active) {
    console.log('没有需要撤回的审核 submission');
    return;
  }
  await request(`/v1/reviewSubmissions/${active.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'reviewSubmissions',
        id: active.id,
        attributes: { canceled: true },
      },
    }),
  });
  console.log(`已申请撤回审核 submission ${active.id}`);
}

async function retireOldBuilds() {
  const current = await context();
  const uploaded = await findUploadedBuild();
  if (!uploaded || uploaded.build.attributes.processingState !== 'VALID') {
    throw new Error('候选 build 尚未通过 Apple 处理');
  }
  if (current.version.relationships.build.data?.id !== uploaded.build.id) {
    throw new Error(`App Store 候选记录尚未绑定 build ${config.build}，拒绝停用旧构建`);
  }
  const builds = await listUploadedBuilds();
  const oldBuilds = builds.filter(
    (item) => item.build.id !== uploaded.build.id && !item.build.attributes.expired,
  );
  for (const item of oldBuilds) {
    await request(`/v1/builds/${item.build.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'builds',
          id: item.build.id,
          attributes: { expired: true },
        },
      }),
    });
    console.log(
      `已停用 TestFlight ${item.marketingVersion ?? '?'} (${item.build.attributes.version})`,
    );
  }
  if (oldBuilds.length === 0) console.log('没有需要停用的旧 TestFlight 构建');
}

async function retireSelectedBuilds() {
  const requested = new Set(
    requireEnv('APPLE_RETIRE_BUILD_NUMBERS')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  if (requested.has(config.build)) throw new Error(`拒绝停用当前候选 build ${config.build}`);
  const builds = await listUploadedBuilds();
  const selected = builds.filter(
    (item) =>
      item.marketingVersion === config.version &&
      requested.has(item.build.attributes.version) &&
      !item.build.attributes.expired,
  );
  const found = new Set(selected.map((item) => item.build.attributes.version));
  const missing = [...requested].filter((build) => !found.has(build));
  if (missing.length > 0) throw new Error(`找不到可停用的 build：${missing.join(', ')}`);
  for (const item of selected) {
    await request(`/v1/builds/${item.build.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'builds',
          id: item.build.id,
          attributes: { expired: true },
        },
      }),
    });
    console.log(`已停用 TestFlight ${item.marketingVersion} (${item.build.attributes.version})`);
  }
}

/** Manual confirmation: If there is no valid confirmation in the iOS critical path, the submission will be rejected for review. Only the current HEAD ledger will be considered. */
function assertIosManualAttestation() {
  const cli = fileURLToPath(new URL('../distribution/transaction/attestation.mjs', root));
  const result = spawnSync(process.execPath, [cli, 'check', '--platforms', 'ios'], {
    stdio: 'inherit',
  });
  if (result.status !== 0)
    throw new Error('iOS 关键路径缺少有效的人工确认，拒绝提交 App Store 审核');
}

async function submitReview() {
  assertIosManualAttestation();
  assertStoreListing({
    appStoreScreenshots: screenshotRoot,
    reviewFile: process.env.PRESSAY_APP_STORE_REVIEW_FILE,
  });
  if (requireEnv('APP_PRIVACY_PUBLISHED') !== '1') {
    throw new Error(
      '提交前必须在 App Store Connect 发布 App Privacy，并设置 APP_PRIVACY_PUBLISHED=1',
    );
  }
  const current = await context();
  const uploaded = await findUploadedBuild();
  if (!uploaded || uploaded.build.attributes.processingState !== 'VALID') {
    throw new Error('候选 build 尚未通过 Apple 处理');
  }
  if (current.version.relationships.build.data?.id !== uploaded.build.id) {
    throw new Error(`App Store 候选记录尚未绑定 build ${config.build}`);
  }

  const submissionPage = await request(`/v1/apps/${config.appId}/reviewSubmissions?limit=50`);
  if (submissionPage.links?.next) throw new Error('审核单未完整读取，禁止重新提交');
  const currentSubmissions = submissionPage.data.filter(
    (item) => item.attributes.platform === 'IOS',
  );
  // Rejected review tickets will not be created as new tickets: The same version has already been assigned to this ticket, so new tickets will not be added to it.
  let submission =
    currentSubmissions.find((item) => item.attributes.state === 'UNRESOLVED_ISSUES') ??
    currentSubmissions.find((item) => item.attributes.state === 'READY_FOR_REVIEW');
  if (!submission) {
    submission = (
      await request('/v1/reviewSubmissions', {
        method: 'POST',
        body: JSON.stringify({
          data: {
            type: 'reviewSubmissions',
            attributes: { platform: 'IOS' },
            relationships: { app: { data: { type: 'apps', id: config.appId } } },
          },
        }),
      })
    ).data;
    console.log(`已创建审核 submission ${submission.id}`);
  }

  const items = await request(
    `/v1/reviewSubmissions/${submission.id}/items?include=appStoreVersion&limit=200`,
  );
  if (items.links?.next) throw new Error('审核条目未完整读取，禁止解决或重新提交');
  assertRejectedItems(items.data, current.version.id, iosReview.report, iosReview.base);
  await syncReview();
  // Only items that are currently in the current version, have been fixed item by item, and have evidence can be marked as resolved.
  for (const item of items.data.filter((item) => item.attributes.state === 'REJECTED')) {
    await request(`/v1/reviewSubmissionItems/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          type: 'reviewSubmissionItems',
          id: item.id,
          attributes: { resolved: true },
        },
      }),
    });
    console.log(`已把被拒条目 ${item.id} 标记为已处理`);
  }
  if (
    !items.data.some((item) => item.relationships.appStoreVersion?.data?.id === current.version.id)
  ) {
    await request('/v1/reviewSubmissionItems', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'reviewSubmissionItems',
          relationships: {
            reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
            appStoreVersion: { data: { type: 'appStoreVersions', id: current.version.id } },
          },
        },
      }),
    });
    console.log(`已把 iOS ${config.version} 加入审核 submission`);
  }

  await request(`/v1/reviewSubmissions/${submission.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'reviewSubmissions',
        id: submission.id,
        attributes: { submitted: true },
      },
    }),
  });
  console.log(`已提交 Pressay iOS ${config.version} build ${config.build} 给 Apple 审核`);
}

async function uploadScreenshot(setId, filePath) {
  const content = await readFile(filePath);
  const fileName = filePath.split('/').at(-1);
  const reservation = (
    await request('/v1/appScreenshots', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          type: 'appScreenshots',
          attributes: { fileName, fileSize: content.length },
          relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } } },
        },
      }),
    })
  ).data;
  for (const operation of reservation.attributes.uploadOperations) {
    const response = await fetch(operation.url, {
      method: operation.method,
      headers: Object.fromEntries(
        operation.requestHeaders.map((header) => [header.name, header.value]),
      ),
      body: content.subarray(operation.offset, operation.offset + operation.length),
    });
    if (!response.ok) throw new Error(`上传 ${fileName} 分片失败（${response.status}）`);
  }
  await request(`/v1/appScreenshots/${reservation.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        type: 'appScreenshots',
        id: reservation.id,
        attributes: {
          uploaded: true,
          sourceFileChecksum: createHash('md5').update(content).digest('hex'),
        },
      },
    }),
  });
  console.log(`已上传截图 ${fileName}`);
  return reservation.id;
}

/**
 * Replace the entire language category (ios store「Store Screenshots»): First, delete any existing screenshots in that language. Then, upload the new screenshots in the order specified in screenshots.json.
 * It will only be considered synchronized after Apple completes processing. Reusing the old diagram by file name will prevent new diagrams with the same name from being uploaded.
 */
async function syncScreenshots() {
  assertStoreListing({ appStoreScreenshots: screenshotRoot });
  const shots = JSON.parse(
    await readFile(new URL('store/app-store/screenshots.json', root), 'utf8'),
  );
  const current = await context();
  for (const locale of Object.keys(locales)) {
    const localization = current.versionLocalizations.find(
      (item) => item.attributes.locale === locale,
    );
    if (!localization) throw new Error(`缺少版本本地化 ${locale}`);
    const setResponse = await request(
      `/v1/appStoreVersionLocalizations/${localization.id}/appScreenshotSets?include=appScreenshots&limit=200`,
    );
    let set = setResponse.data.find(
      (item) => item.attributes.screenshotDisplayType === config.screenshotDisplayType,
    );
    if (!set) {
      set = (
        await request('/v1/appScreenshotSets', {
          method: 'POST',
          body: JSON.stringify({
            data: {
              type: 'appScreenshotSets',
              attributes: { screenshotDisplayType: config.screenshotDisplayType },
              relationships: {
                appStoreVersionLocalization: {
                  data: { type: 'appStoreVersionLocalizations', id: localization.id },
                },
              },
            },
          }),
        })
      ).data;
    }
    const files = shots[locale].shots.map((shot) => `${screenshotRoot}/${locale}/${shot.file}`);
    await Promise.all(files.map((file) => stat(file)));
    for (const old of set.relationships?.appScreenshots?.data ?? []) {
      await request(`/v1/appScreenshots/${old.id}`, { method: 'DELETE' });
    }
    const ids = [];
    for (const file of files) ids.push(await uploadScreenshot(set.id, file));
    await request(`/v1/appScreenshotSets/${set.id}/relationships/appScreenshots`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: ids.map((id) => ({ type: 'appScreenshots', id })),
      }),
    });
    for (let attempt = 0; ; attempt += 1) {
      const states = await Promise.all(
        ids.map(
          async (id) =>
            (await request(`/v1/appScreenshots/${id}`)).data.attributes.assetDeliveryState?.state,
        ),
      );
      if (states.every((state) => state === 'COMPLETE')) break;
      if (states.includes('FAILED'))
        throw new Error(`${locale} 截图被 Apple 处理失败：${states.join(', ')}`);
      if (attempt === 60)
        throw new Error(`${locale} 截图 3 分钟仍未处理完成：${states.join(', ')}`);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    console.log(`已整组替换 ${locale} 的 ${ids.length} 张截图`);
  }
}

async function inspectReleaseStatus() {
  const current = await context();
  const reviewDetail = await request(
    `/v1/appStoreVersions/${current.version.id}/appStoreReviewDetail`,
  );
  const availability = await requestOptional(
    `/v1/apps/${config.appId}/appAvailabilityV2?include=territoryAvailabilities`,
  );
  const priceSchedule = await requestOptional(
    `/v1/apps/${config.appId}/appPriceSchedule?include=baseTerritory,manualPrices`,
  );
  const manualPrices = priceSchedule.data
    ? await request(
        `/v1/appPriceSchedules/${priceSchedule.data.id}/manualPrices?include=appPricePoint,territory&limit=200`,
      )
    : { data: [], included: [] };
  const automaticPrices = priceSchedule.data
    ? await request(
        `/v1/appPriceSchedules/${priceSchedule.data.id}/automaticPrices?include=appPricePoint,territory&limit=200`,
      )
    : { data: [], included: [] };
  const pricePoints = new Map(
    [...(manualPrices.included ?? []), ...(automaticPrices.included ?? [])]
      .filter((item) => item.type === 'appPricePoints')
      .map((item) => [item.id, item]),
  );
  const submissions = await request(
    `/v1/apps/${config.appId}/reviewSubmissions?include=items&limit=50`,
  );
  const screenshots = {};
  for (const localization of current.versionLocalizations) {
    const sets = await request(
      `/v1/appStoreVersionLocalizations/${localization.id}/appScreenshotSets?include=appScreenshots&limit=200`,
    );
    const set = sets.data.find(
      (item) => item.attributes.screenshotDisplayType === config.screenshotDisplayType,
    );
    const ids = new Set(set?.relationships.appScreenshots.data.map((item) => item.id) ?? []);
    screenshots[localization.attributes.locale] = (sets.included ?? [])
      .filter((item) => ids.has(item.id))
      .map((item) => ({
        fileName: item.attributes.fileName,
        state: item.attributes.assetDeliveryState?.state,
      }));
  }
  const detail = reviewDetail.data?.attributes;
  console.log(
    JSON.stringify(
      {
        appState: current.appInfo.attributes.appStoreState,
        versionState: current.version.attributes.appVersionState,
        releaseType: current.version.attributes.releaseType,
        earliestReleaseDate: current.version.attributes.earliestReleaseDate ?? null,
        versionId: current.version.id,
        buildId: current.version.relationships.build.data?.id ?? null,
        review: detail
          ? {
              contactNamePresent: Boolean(detail.contactFirstName && detail.contactLastName),
              contactEmailPresent: Boolean(detail.contactEmail),
              contactPhonePresent: Boolean(detail.contactPhone),
              demoAccountRequired: detail.demoAccountRequired,
              notesPresent: Boolean(detail.notes),
            }
          : null,
        availability: availability.data
          ? {
              id: availability.data.id,
              availableInNewTerritories: availability.data.attributes.availableInNewTerritories,
              territoryCount: availability.included?.length ?? 0,
            }
          : null,
        priceSchedule: priceSchedule.data
          ? {
              id: priceSchedule.data.id,
              baseTerritory: priceSchedule.data.relationships.baseTerritory.data.id,
              manualPrices: manualPrices.data.map((item) => ({
                territory: item.relationships.territory.data.id,
                customerPrice:
                  pricePoints.get(item.relationships.appPricePoint.data.id)?.attributes
                    .customerPrice ?? null,
                startDate: item.attributes.startDate ?? null,
                endDate: item.attributes.endDate ?? null,
              })),
              automaticPrices: automaticPrices.data.map((item) => ({
                territory: item.relationships.territory.data.id,
                customerPrice:
                  pricePoints.get(item.relationships.appPricePoint.data.id)?.attributes
                    .customerPrice ?? null,
                startDate: item.attributes.startDate ?? null,
                endDate: item.attributes.endDate ?? null,
              })),
            }
          : null,
        screenshots,
        submissions: submissions.data.map((item) => ({
          id: item.id,
          state: item.attributes.state,
          submittedDate: item.attributes.submittedDate,
        })),
      },
      null,
      2,
    ),
  );
}

if (command === 'sync') await sync();
else if (command === 'retarget-candidate') await retargetCandidateVersion();
else if (command === 'review') await syncReview();
else if (command === 'beta-review') await syncBetaReview();
else if (command === 'age-rating') await syncAgeRating();
else if (command === 'build-status') printBuildStatus(await findUploadedBuild());
else if (command === 'builds') await inspectBuilds();
else if (command === 'testflight') await configureTestFlight();
else if (command === 'commercial') await configureCommercial();
else if (command === 'attach-build') await attachBuild();
else if (command === 'cancel-review') await cancelReview();
else if (command === 'retire-old-builds') await retireOldBuilds();
else if (command === 'retire-selected-builds') await retireSelectedBuilds();
else if (command === 'submit-review') await submitReview();
else if (command === 'screenshots') await syncScreenshots();
else if (command === 'release-status') await inspectReleaseStatus();
else if (command === 'status') {
  const current = await context();
  console.log(
    JSON.stringify(
      {
        appState: current.appInfo.attributes.appStoreState,
        versionState: current.version.attributes.appVersionState,
        build: current.version.relationships.build.data?.id ?? null,
        appInfoLocales: current.appInfoLocalizations.map((item) => item.attributes.locale),
        versionLocales: current.versionLocalizations.map((item) => item.attributes.locale),
      },
      null,
      2,
    ),
  );
} else throw new Error(`未知命令：${command}`);
