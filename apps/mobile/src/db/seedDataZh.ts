import type { OpenRunnerPatchV1, OpenRunnerPlanV1 } from '@openrunner/core';
import type { AppStateSnapshot } from './seedData';

type PlanStep = OpenRunnerPlanV1['weeks'][number]['workouts'][number]['primary']['steps'][number];

const EXACT_ZH: Record<string, string> = {
  // Plan meta
  'Waterfront Half Marathon Sub-1:35 Build': '滨海半程马拉松破 1:35 冲刺计划',
  '4-week peak mesocycle targeting a sub-1:35 Half Marathon with VDOT 49.5 dynamic paces and A/B fatigue protection.':
    '针对半马破 1:35 的 4 周巅峰强化周期，内置 VDOT 49.5 动态配速与 A/B 抗疲劳备选方案。',
  'City Waterfront Half Marathon': '城市滨海半程马拉松',
  'openRunner Coach': 'openRunner 教练',

  // Phases
  'Aerobic Base': '有氧基础期',
  'Aerobic rhythm & light threshold intro': '建立有氧节奏并引入乳酸阈配速',
  'Threshold & VO2 Build': '阈值与最大摄氧量强化',
  'Build lactate clearance & 800m speed': '提升乳酸清除能力与 800m 速度耐力',
  'HM Race Specificity Peak': '半马专项巅峰期',
  'Peak weekly volume & 2km cruise intervals': '巅峰周跑量与 2km 巡航间歇',
  'Race Taper': '赛前减量期',
  'Shed fatigue while staying snappy for race day': '消除疲劳并保持竞赛肌肉弹性',

  // Week notes
  'Establish aerobic rhythm, crisp strides, and introduce lactate threshold pacing.':
    '建立轻松跑有氧节奏、轻快加速跑与乳酸阈配速体感。',
  'Introduce VO2max 800m intervals and race-specific Half Marathon tempo miles.':
    '引入最大摄氧量 800m 间歇与半马专项节奏跑。',

  // Workouts (titles & summaries)
  'Easy Aerobic 8km + 4×20s Strides': '有氧轻松跑 8km + 4×20s 加速跑',
  'Relaxed conversational aerobic run finished with fast, relaxed strides.':
    '保持轻松可交谈配速完成有氧跑，收尾衔接 4 组轻快放松加速跑。',
  '35 min Recovery Flush': '35 分钟排酸恢复跑',
  'Shorter shakeout option if legs feel stiff.': '腿部发紧时可切换为更短的轻松排酸跑。',
  'Threshold Cruise 4 × 1500m @ T': '阈值巡航间歇 4 × 1500m (T配速)',
  'Classic Jack Daniels cruise intervals with 60s float jog recoveries.':
    '经典丹尼尔斯乳酸阈巡航间歇，组间 60 秒慢跑恢复。',
  '20 min Continuous Tempo (Treadmill)': '20 分钟持续节奏跑（跑步机）',
  'Indoor-friendly steady tempo block.': '适合室内跑步机的稳定乳酸阈训练。',
  'Rest & Mobility': '休息与灵活性训练',
  'Full recovery day with hip & calf mobility.': '完全恢复日，辅以髋关节与小腿拉伸。',
  'Midweek Aerobic 9km': '周中有氧轻松跑 9km',
  'Controlled Zone 2 aerobic run.': '严格控制在 Z2 心率区间的稳态有氧跑。',
  '45 min Easy Spin / Cross-Train': '45 分钟轻松骑行 / 交叉训练',
  'Low-impact aerobic alternative.': '低冲击有氧替代方案。',
  'Recovery Shakeout 5.5km': '恢复慢跑 5.5km',
  'Keep effort effortless ahead of the weekend long run.': '周末长距离前保持极低体感强度。',
  'Long Aerobic Run 14km': '有氧长距离 14km',
  'Steady rolling waterfront long run.': '沿着起伏滨海路线完成的稳态长距离。',
  '11km Shortened Long Run': '11km 精简长距离',
  'Reduced volume option if short on time.': '时间紧张或疲劳时的减量备选。',
  'Rest Day': '休息日',
  'Full rest before Week 2 Build.': '第二周强化期前的完全休息。',
  'Easy Base 8km': '有氧基础跑 8km',
  'Relaxed start to build week.': '强化周的轻松开场。',
  'VO2max 6 × 800m @ I-Pace': '最大摄氧量间歇 6 × 800m (I配速)',
  'Fast aerobic power intervals on track or flat path with 400m jog recoveries.':
    '在操场或平坦步道完成高速有氧功率间歇，组间 400m 慢跑恢复。',
  'Fartlek 8 × (2min Hard / 2min Easy)': '法特莱克 8 × (2分快 / 2分慢)',
  'No-track road alternative by time.': '无操场时按时间执行的路跑备选方案。',
  'Recovery Jog 6.5km': '恢复慢跑 6.5km',
  'Easy aerobic flush after Tuesday intervals.': '周二间歇课后的轻松排酸慢跑。',
  '10km Fast-Finish Tempo (4km @ T)': '10km 后程加速节奏跑 (4km T配速)',
  'Settle into easy rhythm, then lock onto 4:15/km threshold pace.':
    '先进入有氧节奏，最后 4km 锁定 4:15/km 阈值配速。',
  '8km Steady Marathon Pace': '8km 稳定马配跑',
  'Easy 8km + 6×20s Strides': '有氧轻松跑 8km + 6×20s 加速跑',
  'Peak Intervals: 5 × 1000m @ I-Pace': '巅峰间歇：5 × 1000m (I配速)',
  'VO2max aerobic power repeats with 400m recovery jogs.':
    '高强度最大摄氧量间歇，组间 400m 慢跑恢复。',
  'HM Cruise Intervals: 3 × 2000m @ T': '半马巡航间歇：3 × 2000m (T配速)',
  'Race-specific lactate threshold repeats with 90s float recoveries.':
    '半马专项乳酸阈长间歇，组间 90 秒慢跑恢复。',
  'Easy 8km Aerobic Protect': '有氧保护轻松跑 8km（Plan B）',
  'Plan B fatigue shield — keep legs fresh for Saturday long run.':
    'Plan B 疲劳保护方案——为周六专项长距离留足腿力。',
  '18km HM Dress Rehearsal Long Run': '18km 半马实战模拟长距离',
  'Pre-Race Shakeout 3km': '赛前激活慢跑 3km',
  '15 min easy jog + 2 light strides.': '15 分钟轻松慢跑 + 2 组轻快加速。',
  'Rest & Carb Load': '休息与碳水储备',
  'Stay off your feet, lay out race kit & Vaporfly 3.': '减少站立走动，备好比赛装备与 Vaporfly 3。',
  'Final neuromuscular pop before race weekend.': '比赛周末前唤醒神经肌肉弹性。',
  'City Waterfront Half Marathon (21.1km)': '城市滨海半程马拉松 (21.1km)',
  'Target 1:34:00 (4:27/km). Controlled first 5km, lock in rhythm 5–16km, finish strong!':
    '目标 1:34:00（4:27/km）。前 5km 稳住配速，5–16km 锁定节奏，最后 5.1km 全力冲线！',

  // Common step & repeat labels
  'Easy Aerobic Run': '有氧轻松跑',
  'Neuromuscular Strides': '神经肌肉加速跑',
  'Fast Stride': '快步加速跑',
  'Easy Walk/Jog': '慢走 / 慢跑恢复',
  'Easy Flush Jog': '轻松排酸慢跑',
  'Easy Warmup': '轻松热身',
  '2km Easy Warmup': '2km 轻松热身',
  'Threshold Cruise Block': '乳酸阈巡航组',
  '800m VO2max Repeats': '800m 最大摄氧量间歇组',
  '2min On / 2min Off': '2 分钟快 / 2 分钟慢',
  '4×15s Strides': '4×15s 加速跑',
  'Opening 5km Controlled': '前 5km 稳健起跑',
  'Middle 11km Cruise': '中段 11km 巡航',
  'Final 5.1km Push': '末段 5.1km 冲刺',
  'Easy Cooldown': '轻松冷身',
  'Cooldown': '冷身放松',
  'Warmup': '热身',
  'Recovery': '恢复慢跑',

  // Activities & PRs
  'Waterfront Easy 8km': '滨海有氧轻松跑 8km',
  'Hill Progression 10km': '坡道渐速跑 10km',
  'Park Easy Aerobic 7.5km': '公园有氧轻松跑 7.5km',
  'Fast-Finish 10K Threshold Effort': '10K 后程加速阈值跑',
  '16km Progression Long Run': '16km 渐速长距离',
  'Easy Aerobic 9km + Strides': '有氧轻松跑 9km + 加速跑',
  'Spring Waterfront 5K': '春季滨海 5K 路跑赛',
  'Harbor Bridge Half Marathon': '海港大桥半程马拉松',
  'Cool morning breeze along the bay, legs felt bouncy.': '海湾晨风清凉，双腿回弹感很好。',
  'Strong climbs over the bluff, GAP stayed right on target.': '上坡配速稳健，GAP 坡度配速全程达标。',
  'Relaxed Zone 2 conversational miles.': '轻松的 Z2 心率有氧巡航。',
  'Strides felt sharp and controlled at the end.': '收尾加速跑利落且放松。',
  'Hit 4:14/km average across all four 1500m threshold reps!': '4 组 1500m 乳酸阈全部跑进 4:14/km！',
  'Felt phenomenal and rolled into a 41:42 GPS 10K best effort!': '体感极佳，顺势刷新 41:42 GPS 10K 最佳！',
  'Rolling coastal route, fueled with 1 gel at 45 min.': '海岸起伏路线，45 分钟补给 1 支能量胶。',
  'Phone GPS voice pacing was spot-on — ready to merge external .gpx/.fit HR.': '手机 GPS 语音配速非常精准——可随时导入手表 .gpx/.fit 心率合并。',
  'Held 4:13/km on the 4km tempo section with steady breathing.': '4km 节奏段稳住 4:13/km，呼吸节奏平稳。',
  'Closed final 4km at 4:28/km marathon pace — ready to merge .gpx/.fit HR & cadence.': '最后 4km 以 4:28/km 马配收尾——支持合并手表心率与步频。',
  'Smooth Week 3 opener with crisp strides; legs ready for Tuesday intervals.': '第三周轻松开场，腿部状态饱满，迎接周二间歇课。',

  // AI Proposal
  'Fatigue Shield: Switch Thu Threshold to Plan B & trim Week 3 by 10%':
    '疲劳保护：周四阈值课切至 Plan B，第三周跑量下调 10%',
  'Elevated 7-day acute load after the 16km progression run. Switching Thursday Threshold Cruise to Plan B (Easy 8km) and trimming Week 3 mileage by 10% keeps legs fresh for Saturday Dress Rehearsal.':
    '16km 渐速长距离后近 7 天急性负荷偏高。建议将周四阈值巡航间歇切换为 Plan B（轻松跑 8km），并将第三周总跑量微调下调 10%，以保证周六半马实战模拟长距离状态饱满。',
};

function zh(text: string | undefined): string | undefined {
  if (!text) return text;
  if (EXACT_ZH[text]) return EXACT_ZH[text];
  // Lightweight pattern fallbacks for dynamic step labels
  return text
    .replace(/\b(\d+)\s*×\s*(\d+(?:\.\d+)?)\s*m\b/g, '$1×$2m')
    .replace(/\bEasy Warmup\b/g, '轻松热身')
    .replace(/\bEasy Cooldown\b/g, '轻松冷身')
    .replace(/\bCooldown\b/g, '冷身放松')
    .replace(/\bWarmup\b/g, '热身')
    .replace(/\bThreshold Rep\b/g, '乳酸阈主课')
    .replace(/\bInterval Rep\b/g, '间歇冲刺')
    .replace(/\bRecovery Jog\b/g, '恢复慢跑')
    .replace(/\bFloat Recovery\b/g, '巡航恢复慢跑')
    .replace(/\bEasy Jog\b/g, '轻松慢跑')
    .replace(/\bHard Effort\b/g, '高强度段')
    .replace(/\bSteady Run\b/g, '稳态跑')
    .replace(/\bRest & Mobility\b/g, '休息与拉伸');
}

function localizeStepsZh(steps: PlanStep[]): PlanStep[] {
  return steps.map((step) => {
    if (step.kind === 'repeat') {
      return {
        ...step,
        label: zh(step.label) ?? step.label,
        steps: localizeStepsZh(step.steps),
      };
    }
    return {
      ...step,
      label: zh(step.label) ?? step.label,
      audioCue: step.audioCue ? zh(step.audioCue) : step.audioCue,
    };
  });
}

export function localizeSeedStateZh(state: AppStateSnapshot): AppStateSnapshot {
  const plans = state.plans.map((stored) => {
    const plan = {
      ...stored.plan,
      meta: {
        ...stored.plan.meta,
        title: zh(stored.plan.meta.title) ?? stored.plan.meta.title,
        description: zh(stored.plan.meta.description),
        author: zh(stored.plan.meta.author),
        goalRace: stored.plan.meta.goalRace
          ? {
              ...stored.plan.meta.goalRace,
              name: zh(stored.plan.meta.goalRace.name) ?? stored.plan.meta.goalRace.name,
            }
          : undefined,
      },
      phases: stored.plan.phases.map((phase) => ({
        ...phase,
        name: zh(phase.name) ?? phase.name,
        focus: zh(phase.focus),
      })),
      weeks: stored.plan.weeks.map((week) => ({
        ...week,
        notes: zh(week.notes),
        workouts: week.workouts.map((w) => ({
          ...w,
          primary: {
            ...w.primary,
            title: zh(w.primary.title) ?? w.primary.title,
            summary: zh(w.primary.summary),
            steps: localizeStepsZh(w.primary.steps),
          },
          alternative: w.alternative
            ? {
                ...w.alternative,
                title: zh(w.alternative.title) ?? w.alternative.title,
                summary: zh(w.alternative.summary),
                steps: localizeStepsZh(w.alternative.steps),
              }
            : undefined,
        })),
      })),
    };
    return {
      ...stored,
      plan,
      rawSourceJson: JSON.stringify(plan),
    };
  });

  const activities = state.activities.map((a) => ({
    ...a,
    title: zh(a.title) ?? a.title,
    notes: zh(a.notes),
  }));

  const prs = state.prs.map((pr) => ({
    ...pr,
    raceName: zh(pr.raceName),
  }));

  const proposals = state.proposals.map((p) => {
    let payloadJson = p.payloadJson;
    try {
      const parsed = JSON.parse(p.payloadJson) as OpenRunnerPatchV1;
      if (parsed && typeof parsed.rationale === 'string') {
        parsed.rationale = zh(parsed.rationale) ?? parsed.rationale;
        payloadJson = JSON.stringify(parsed, null, 2);
      }
    } catch {
      // Keep original payload
    }
    return {
      ...p,
      summary: zh(p.summary) ?? p.summary,
      payloadJson,
    };
  });

  return {
    ...state,
    profile: { ...state.profile, locale: 'zh-CN' },
    plans,
    activities,
    prs,
    proposals,
  };
}
