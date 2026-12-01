import type { ReactNode } from 'react';
import { Icon, type IconifyIcon } from '@iconify/react/offline';
import bell from '@iconify-icons/gravity-ui/bell';
import bookOpen from '@iconify-icons/gravity-ui/book-open';
import briefcase from '@iconify-icons/gravity-ui/briefcase';
import broadcastSignal from '@iconify-icons/gravity-ui/broadcast-signal';
import bulb from '@iconify-icons/gravity-ui/bulb';
import calculator from '@iconify-icons/gravity-ui/calculator';
import chartLineArrowUp from '@iconify-icons/gravity-ui/chart-line-arrow-up';
import circleDollar from '@iconify-icons/gravity-ui/circle-dollar';
import code from '@iconify-icons/gravity-ui/code';
import compass from '@iconify-icons/gravity-ui/compass';
import creditCard from '@iconify-icons/gravity-ui/credit-card';
import ellipsis from '@iconify-icons/gravity-ui/ellipsis';
import filmstrip from '@iconify-icons/gravity-ui/filmstrip';
import flag from '@iconify-icons/gravity-ui/flag';
import gear from '@iconify-icons/gravity-ui/gear';
import graduationCap from '@iconify-icons/gravity-ui/graduation-cap';
import headphones from '@iconify-icons/gravity-ui/headphones';
import heart from '@iconify-icons/gravity-ui/heart';
import house from '@iconify-icons/gravity-ui/house';
import magicWand from '@iconify-icons/gravity-ui/magic-wand';
import magnifier from '@iconify-icons/gravity-ui/magnifier';
import megaphone from '@iconify-icons/gravity-ui/megaphone';
import molecule from '@iconify-icons/gravity-ui/molecule';
import officeBadge from '@iconify-icons/gravity-ui/office-badge';
import pencilToSquare from '@iconify-icons/gravity-ui/pencil-to-square';
import persons from '@iconify-icons/gravity-ui/persons';
import scalesBalanced from '@iconify-icons/gravity-ui/scales-balanced';
import shapes3 from '@iconify-icons/gravity-ui/shapes-3';
import shoppingBag from '@iconify-icons/gravity-ui/shopping-bag';
import sparkles from '@iconify-icons/gravity-ui/sparkles';
import squareArticle from '@iconify-icons/gravity-ui/square-article';
import stethoscope from '@iconify-icons/gravity-ui/stethoscope';
import umbrella from '@iconify-icons/gravity-ui/umbrella';
import type { OnboardingSurveyQuestion } from '@pressay/contracts';

import type { SurveyChoice } from './survey-options.js';

const SOURCE_ICONS: Record<SurveyChoice<'source'>, IconifyIcon> = {
  ai_tools: sparkles,
  newsletter_blog_podcast: broadcastSignal,
  friend_colleague: persons,
  search_engine: magnifier,
  x: broadcastSignal,
  youtube: filmstrip,
  threads: squareArticle,
  linkedin: briefcase,
  instagram: shapes3,
  tiktok: filmstrip,
  facebook: persons,
  xiaohongshu: bookOpen,
  wechat: persons,
  douyin: filmstrip,
  bilibili: filmstrip,
  zhihu: bulb,
  other: ellipsis,
};

const ROLE_ICONS: Record<SurveyChoice<'role'>, IconifyIcon> = {
  operations: gear,
  marketing: megaphone,
  customer_support: headphones,
  consultant: briefcase,
  product_design: shapes3,
  educator: bookOpen,
  writer: pencilToSquare,
  sales: chartLineArrowUp,
  engineering_data: code,
  student: graduationCap,
  legal: scalesBalanced,
  leadership: compass,
  finance: circleDollar,
  healthcare: stethoscope,
  creator: magicWand,
  people_hr: officeBadge,
  other: ellipsis,
};

const INDUSTRY_ICONS: Record<SurveyChoice<'industry'>, IconifyIcon> = {
  consulting: bulb,
  legal: scalesBalanced,
  healthcare: stethoscope,
  insurance: umbrella,
  hospitality: bell,
  entertainment: filmstrip,
  media: squareArticle,
  government: flag,
  biotechnology: molecule,
  retail: shoppingBag,
  financial_services: creditCard,
  accounting: calculator,
  real_estate: house,
  marketing: megaphone,
  technology: code,
  nonprofit: heart,
  education: graduationCap,
  other: ellipsis,
};

const ICONS: { readonly [Q in OnboardingSurveyQuestion]: Record<SurveyChoice<Q>, IconifyIcon> } = {
  source: SOURCE_ICONS,
  role: ROLE_ICONS,
  industry: INDUSTRY_ICONS,
};

export function SurveyChoiceIcon<Q extends OnboardingSurveyQuestion>({
  question,
  choice,
}: {
  question: Q;
  choice: SurveyChoice<Q>;
}): ReactNode {
  // The tables for each question are organized with the complete set of options for that question as the key (covering all possible options). Using the table and the option values, it is guaranteed that all options will be covered.
  const icon = (ICONS[question] as Readonly<Record<string, IconifyIcon>>)[choice] as IconifyIcon;
  return <Icon icon={icon} width={16} height={16} className="shrink-0" aria-hidden="true" />;
}
