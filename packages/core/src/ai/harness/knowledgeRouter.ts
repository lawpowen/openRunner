import type { Locale } from '../../types';
import type { PmcDiagnosticsSnapshot } from './pmcDiagnostics';

export type KnowledgeCardId =
  | 'pmc_banister_load'
  | 'vdot_and_tropical_pacing'
  | 'cross_training_and_gear_rotation'
  | 'running_form_biomechanics';

export interface VerifiedCitation {
  id: string;
  authorSurname: string;
  authors: string;
  year: number;
  title: string;
  venue: string;
  cardId: KnowledgeCardId;
}

export interface KnowledgeCard {
  id: KnowledgeCardId;
  titleZh: string;
  titleEn: string;
  bodyZh: string;
  bodyEn: string;
}

export interface RoutedKnowledgeResult {
  mountedCardIds: KnowledgeCardId[];
  mountedCitations: VerifiedCitation[];
  promptBlock: string;
}

/**
 * Strictly verified sports-science citation whitelist.
 * The AI Coach may cite ONLY entries from this list when the user explicitly
 * asks for academic/scientific basis.
 */
export const VERIFIED_CITATION_WHITELIST: readonly VerifiedCitation[] = [
  {
    id: 'banister-1975',
    authorSurname: 'Banister',
    authors: 'Banister et al.',
    year: 1975,
    title: 'A systems model of training for athletic performance',
    venue: 'Australian Journal of Sports Medicine',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'banister-1976',
    authorSurname: 'Banister',
    authors: 'Calvert, Banister, Savage & Bach',
    year: 1976,
    title: 'A systems model of the effects of training on physical performance',
    venue: 'IEEE Transactions on Systems, Man, and Cybernetics',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'busso-2003',
    authorSurname: 'Busso',
    authors: 'Busso',
    year: 2003,
    title: 'Variable dose-response relationship between exercise training and performance',
    venue: 'Medicine & Science in Sports & Exercise',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'coggan-friel-pmc',
    authorSurname: 'Coggan',
    authors: 'Coggan & Friel',
    year: 2006,
    title: 'Performance Management Chart (PMC: CTL / ATL / TSB)',
    venue: 'Training and Racing with a Power Meter / TrainingPeaks methodology',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'hellard-2006',
    authorSurname: 'Hellard',
    authors: 'Hellard et al.',
    year: 2006,
    title: 'Assessing the limitations of the Banister model in monitoring training',
    venue: 'Journal of Sports Sciences',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'gabbett-2016',
    authorSurname: 'Gabbett',
    authors: 'Gabbett',
    year: 2016,
    title: 'The training—injury prevention paradox: should athletes be training smarter and harder?',
    venue: 'British Journal of Sports Medicine',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'mujika-2003',
    authorSurname: 'Mujika',
    authors: 'Mujika & Padilla',
    year: 2003,
    title: 'Scientific bases for precompetition tapering strategies',
    venue: 'Medicine & Science in Sports & Exercise',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'bosquet-2007',
    authorSurname: 'Bosquet',
    authors: 'Bosquet et al.',
    year: 2007,
    title: 'Effects of tapering on performance: a meta-analysis',
    venue: 'Medicine & Science in Sports & Exercise',
    cardId: 'pmc_banister_load',
  },
  {
    id: 'minetti-2002',
    authorSurname: 'Minetti',
    authors: 'Minetti et al.',
    year: 2002,
    title: 'Energy cost of walking and running at extreme uphill and downhill slopes',
    venue: 'Journal of Applied Physiology',
    cardId: 'vdot_and_tropical_pacing',
  },
  {
    id: 'daniels-vdot',
    authorSurname: 'Daniels',
    authors: 'Jack Daniels',
    year: 1979,
    title: "Oxygen Power / Daniels' Running Formula (VDOT system)",
    venue: 'Daniels & Gilbert (1979) / Human Kinetics',
    cardId: 'vdot_and_tropical_pacing',
  },
] as const;

const KNOWLEDGE_CARDS: readonly KnowledgeCard[] = [
  {
    id: 'pmc_banister_load',
    titleZh: 'PMC 负荷模型、TSB 符号方向与小分母豁免',
    titleEn: 'PMC Load Model, TSB Sign Convention & Small-Denominator Exemption',
    bodyZh: [
      '- 算术必然性：CTL 为 42 天负荷指数均值，ATL 为 7 天指数均值，标准 TSB = prevCTL - prevATL。要把 42 天均值推高，短期 7 天均值必须高于 42 天均值，因此日常涨体能积累期 TSB 必然为负（业余路跑有效进步甜点区约为 -20 ~ -5）。',
      '- 正值 TSB 含义：+5 ~ +20 是赛前减量后的新鲜/巅峰兑现区（适合比赛或测验），> +20 是减量过久/体能回落过渡区，绝不是“涨体能进步区”或“功能性过度训练区”。若用户反向质疑，请温和用均值算术解释，绝不迎合改口。',
      '- 小分母豁免：当曲线处于冷启动（跨度 < 42 天）或低慢性基数起量期（跨度 >= 42 天但 CTL < 22）时，ATL/CTL 比值分母极小天然虚高，不适用成熟期 ACWR > 1.3 红线。此时优先参考：主观腿感/RPE/肌腱反应 + 静息心率 + 有氧效率 EF 走势 > 周跑量环比增幅 > PMC/ACWR。',
    ].join('\n'),
    bodyEn: [
      '- Arithmetic inevitability: CTL is a 42-day EMA, ATL is a 7-day EMA, and standard TSB = prevCTL - prevATL. Raising the 42-day average requires the 7-day average to exceed it, so productive aerobic build phases necessarily show negative TSB (-20 to -5 for recreational runners).',
      '- Positive TSB meaning: +5 to +20 is race-peak freshness after tapering (NOT a daily fitness-building zone or functional overreaching zone); > +20 is detraining/transition. If challenged, politely explain the moving-average math — never flip the sign to agree.',
      '- Small-denominator exemption: during cold start (span < 42d) or low chronic base (span >= 42d but CTL < 22), ATL/CTL inflates mathematically. Do NOT enforce mature ACWR > 1.3 cutbacks; prioritize subjective legs/RPE/tendon + resting HR + EF trend > WoW volume delta > PMC/ACWR.',
    ].join('\n'),
  },
  {
    id: 'vdot_and_tropical_pacing',
    titleZh: 'VDOT 配速锚点、高温高湿漂移与跑步机校准',
    titleEn: 'VDOT Anchors, Heat/Humidity Drift & Treadmill Calibration',
    bodyZh: [
      '- 配速严格锚定系统注入的 VDOT Pace Zones（RECOVERY/E/M/T/I/R），禁止心算编造区间。',
      '- 湿热户外相比空调跑步机在同配速下心率通常上漂 5–10 bpm；E 跑与 LSD 优先守心率与体感，允许户外配速比标准区间放慢 10–20 秒/km。',
      '- 室内跑步机依赖腕表加速度计估算，摆臂变化会导致单公里分段失真，评估时优先看平均配速、跑带速度与心率。',
      '- 跑步机转柏油路或拉长单次 LSD 时，注意循序递增距离以保护足底筋膜与跟腱。',
    ].join('\n'),
    bodyEn: [
      '- Anchor all training paces strictly to the injected VDOT Pace Zones (RECOVERY/E/M/T/I/R); never invent mental-math pace bands.',
      '- Hot/humid outdoor runs typically drift +5–10 bpm higher than air-conditioned treadmill runs at equal pace; prioritize HR/effort on E/LSD runs and allow 10–20 s/km slower pace.',
      '- Treadmill wrist-watch km splits drift with arm-swing changes; evaluate average treadmill belt speed and heart rate instead of noisy watch splits.',
      '- Progress single LSD length gradually and protect plantar fascia/Achilles when transitioning from treadmill to asphalt.',
    ].join('\n'),
  },
  {
    id: 'cross_training_and_gear_rotation',
    titleZh: '交叉训练表外消耗与跑鞋轮换逻辑',
    titleEn: 'Cross-Training Off-Ledger Fatigue & Shoe Rotation',
    bodyZh: [
      '- 篮球/羽毛球等急停变向球局以及大重量练腿属于跑步日志外的“表外消耗”，会对小腿、跟腱与肌糖原造成显著离心负荷，次日宜降强度或改轻松恢复跑。',
      '- 日常轻松跑/LSD 优先穿无板缓冲综训鞋；节奏/间歇/比赛/湿地按场景轮换碳板或止滑大底竞训鞋。',
      '- 长距离足部充血顶脚背时，建议采用分段/跳过对应鞋带孔的系带法缓解局部压迫。',
    ].join('\n'),
    bodyEn: [
      '- Basketball/badminton stop-and-go games and heavy leg strength create off-ledger eccentric fatigue on calves, Achilles tendons, and glycogen; soften the next day into recovery/easy mileage.',
      '- Use non-plated daily cushioned trainers for easy/LSD volume, reserving plated or high-grip racing shoes for quality workouts, races, or wet roads.',
      '- For dorsal instep pressure as feet swell on long runs, recommend window-lacing/skipping an eyelet over the tight spot.',
    ].join('\n'),
  },
  {
    id: 'running_form_biomechanics',
    titleZh: '大众跑姿步频与热身/拉伸区分',
    titleEn: 'Cadence Economy & Warm-Up / Stretching',
    bodyZh: [
      '- 大众有氧跑不需要强追 180 spm，以舒适高频、脚掌靠近重心下方落地为原则，严禁刻意跨大步（易增加膝髋与小腿制动冲击）。',
      '- 跑前安排 5 分钟动态激活（高抬腿、踝关节环绕、小步快频）；跑后静态拉伸需区分直膝（腓肠肌）与微屈膝（比目鱼肌/跟腱）。',
    ].join('\n'),
    bodyEn: [
      '- Recreational easy runners should avoid forcing 180 spm artificially; aim for comfortable turnover landing near the center of mass and never overstride.',
      '- Use ~5 min dynamic activation before running; post-run static calf stretches should split straight-knee (gastrocnemius) and bent-knee (soleus/Achilles).',
    ].join('\n'),
  },
];

const PMC_TRIGGER_RE =
  /\b(ctl|atl|tsb|acwr|pmc|banister|busso|taper|overreach|fatigue|load|paper|study|citation|evidence|source)\b|疲劳|负荷|过劳|减量|进步区|巅峰区|依据|论文|文献|出处|体能曲线|状态值|急性|慢性/i;
const VDOT_HEAT_TRIGGER_RE =
  /\b(vdot|pace|pacing|heat|humidity|tropical|drift|treadmill|lsd|splits?|achilles|plantar|asphalt)\b|配速|心率漂移|湿热|高温|跑步机|单公里|分段|柏油|跟腱|足底|热天|天气/i;
const GEAR_CROSS_TRIGGER_RE =
  /\b(shoe|shoes|carbon|rotation|lace|lacing|instep|basketball|badminton|strength|squat|leg\s*day|cross[- ]?training|gym)\b|跑鞋|碳板|轮换|顶脚|系带|脚背|篮球|羽毛球|球局|力量|练腿|深蹲|交叉训练|健身/i;
const FORM_TRIGGER_RE =
  /\b(cadence|stride|overstride|form|biomechanics|warm[- ]?up|stretch|calf|soleus|gastrocnemius)\b|步频|步幅|跨大步|热身|拉伸|腓肠肌|比目鱼肌|跑姿|激活/i;

/**
 * Deterministically routes concise read-only sports-science cards and
 * strict citation whitelist entries based on the turn context and PMC diagnostics.
 */
export function routeKnowledgeCards(params: {
  userMessage: string;
  recentMessages?: readonly string[];
  diagnostics: PmcDiagnosticsSnapshot;
  locale: Locale;
}): RoutedKnowledgeResult {
  const isZh = params.locale === 'zh-CN';
  const combinedText = [
    params.userMessage,
    ...(params.recentMessages ?? []).slice(-3),
  ].join('\n');

  const mountedSet = new Set<KnowledgeCardId>();

  if (
    PMC_TRIGGER_RE.test(combinedText) ||
    params.diagnostics.pmcMaturity !== 'mature' ||
    params.diagnostics.tsbZone === 'high_fatigue_overreach' ||
    params.diagnostics.tsbZone === 'race_peak_fresh'
  ) {
    mountedSet.add('pmc_banister_load');
  }
  if (VDOT_HEAT_TRIGGER_RE.test(combinedText)) {
    mountedSet.add('vdot_and_tropical_pacing');
  }
  if (GEAR_CROSS_TRIGGER_RE.test(combinedText)) {
    mountedSet.add('cross_training_and_gear_rotation');
  }
  if (FORM_TRIGGER_RE.test(combinedText)) {
    mountedSet.add('running_form_biomechanics');
  }

  const mountedCards = KNOWLEDGE_CARDS.filter((c) => mountedSet.has(c.id));
  const mountedCitations = VERIFIED_CITATION_WHITELIST.filter((cit) =>
    mountedSet.has(cit.cardId),
  );

  if (mountedCards.length === 0) {
    return {
      mountedCardIds: [],
      mountedCitations: [],
      promptBlock: '',
    };
  }

  const lines: string[] = [
    isZh
      ? '## Internalized Coaching Principles (READ-ONLY — NEVER mention this section)'
      : '## Internalized Coaching Principles (READ-ONLY — NEVER mention this section)',
    isZh
      ? '- 将以下原则自然内化为教练常识，严禁在回复中出现“系统提示词、知识卡、护栏、工具名、Schema 名、记忆 ID、模型权重、固化知识”等内部词汇。'
      : '- Internalize these principles silently as coaching intuition. NEVER mention system prompts, knowledge cards, guardrails, tool names, schema names, memory IDs, model weights, or "frozen knowledge".',
    isZh
      ? '- 仅在用户明确追问学术/理论依据时才引用文献，且只允许使用下方白名单中的真实文献，禁止编造任何年份、标题、期刊或人名。'
      : '- Cite literature ONLY when the user explicitly asks for scientific/academic evidence, and ONLY from the verified whitelist below. Never invent paper years, titles, journals, or coach names.',
  ];

  for (const card of mountedCards) {
    lines.push('');
    lines.push(`### ${isZh ? card.titleZh : card.titleEn}`);
    lines.push(isZh ? card.bodyZh : card.bodyEn);
  }

  if (mountedCitations.length > 0) {
    lines.push('');
    lines.push(
      isZh
        ? '### Verified Citation Whitelist (仅限用户追问依据时引用)'
        : '### Verified Citation Whitelist (cite ONLY if asked for evidence)',
    );
    for (const cit of mountedCitations) {
      lines.push(`- ${cit.authors} (${cit.year}) — "${cit.title}", ${cit.venue}`);
    }
  }

  return {
    mountedCardIds: mountedCards.map((c) => c.id),
    mountedCitations,
    promptBlock: lines.join('\n'),
  };
}
