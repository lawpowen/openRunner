import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  buildCoachChatSystemPrompt,
  buildContextBudgetReport,
  buildFullAthleteDigest,
  formatFullDigestForPrompt,
  toActivityDayKey,
  type CoachMemoryCategory,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import {
  compactChatSessionNow,
  type ChatSession,
} from '../../services/aiChatStore';
import { buildActivePlanSummary, buildAthleteContextSnapshot } from './athleteContext';
import { KeyboardSafeView } from '../common/KeyboardSafeView';

export interface CoachContextModalProps {
  visible: boolean;
  session: ChatSession;
  onClose: () => void;
  onTriggerOrganize: () => void;
}

type ModalTab = 'memory' | 'context';

const CATEGORY_OPTIONS: ReadonlyArray<{
  id: CoachMemoryCategory;
  zh: string;
  en: string;
}> = [
  { id: 'goal', zh: '目标', en: 'Goal' },
  { id: 'preference', zh: '偏好', en: 'Pref' },
  { id: 'injury', zh: '伤病', en: 'Injury' },
  { id: 'lifestyle', zh: '习惯', en: 'Habit' },
  { id: 'insight', zh: '洞察', en: 'Insight' },
  { id: 'data_summary', zh: '数据', en: 'Data' },
];

function getCategoryLabel(cat: CoachMemoryCategory, isZh: boolean): string {
  const found = CATEGORY_OPTIONS.find((c) => c.id === cat);
  return found ? (isZh ? found.zh : found.en) : cat;
}

export function CoachContextModal({
  visible,
  session,
  onClose,
  onTriggerOrganize,
}: CoachContextModalProps): React.ReactElement {
  const {
    profile,
    plans,
    activePlan,
    activities,
    prs,
    shoes,
    dailyFitness,
    updateCoachMemory,
    recalculateAllMetrics,
    theme,
    locale,
    unitSystem,
  } = useCoreApp();
  const { colors, surface, typography, skinId, mode } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const hairline = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const panelRadius = isZine || isChrono ? 6 : 12;
  const controlRadius = isZine || isChrono ? 6 : 10;
  const chipRadius = isZine || isChrono ? 6 : 8;
  const innerSegRadius = Math.max(4, controlRadius - 3);
  const numericFont = surface.numericFontFamily;

  const [tab, setTab] = useState<ModalTab>('memory');
  const [newCategory, setNewCategory] = useState<CoachMemoryCategory>('goal');
  const [newContent, setNewContent] = useState('');
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<CoachMemoryCategory>('goal');
  const [editContent, setEditContent] = useState('');
  const [recalcBusy, setRecalcBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const memory = profile.coachMemory ?? { entries: [], updatedAt: '' };

  const budget = useMemo(() => {
    if (!visible) return null;
    const athleteCtx = buildAthleteContextSnapshot({
      profile,
      prs,
      activities,
      dailyFitness,
      shoes,
    });
    const planSummary = activePlan ? buildActivePlanSummary(activePlan) : null;
    const digest = buildFullAthleteDigest({
      profile,
      prs,
      activities,
      dailyFitness,
      shoes,
      activePlanTitle: activePlan?.plan.meta.title,
    });
    const fullDigestText = formatFullDigestForPrompt(digest, unitSystem);
    const baseSystem = buildCoachChatSystemPrompt(athleteCtx, planSummary, locale, {
      fullDigestText,
      enableAgentTools: true,
    });
    const memoryText = [
      memory.runnerSummary ?? '',
      ...memory.entries.map((e) => `[${e.category}] ${e.content}`),
    ]
      .filter(Boolean)
      .join('\n');

    return buildContextBudgetReport({
      systemText: baseSystem,
      memoryText,
      summaryText: session.contextSummary ?? '',
      messages: session.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        createdAt: m.createdAt,
        isError: Boolean(m.errorText) || m.id.startsWith('err-'),
        toolSummaries: m.toolExecutions?.map((te) => `${te.name}: ${te.summary}`),
      })),
      summarizedCount: session.summarizedCount ?? 0,
      recommendedLimit: 12000,
    });
  }, [
    visible,
    profile,
    prs,
    activities,
    dailyFitness,
    shoes,
    activePlan,
    unitSystem,
    locale,
    memory,
    session,
    plans.length,
  ]);

  const handleAddMemory = async () => {
    const trimmed = newContent.trim();
    if (!trimmed) return;
    const nowIso = new Date().toISOString();
    await updateCoachMemory((prev) => ({
      ...prev,
      entries: [
        {
          id: `mem-user-${Date.now()}`,
          category: newCategory,
          content: trimmed,
          source: 'user' as const,
          updatedAt: nowIso,
        },
        ...prev.entries,
      ].slice(0, 60),
      updatedAt: nowIso,
    }));
    setNewContent('');
    setNotice(isZh ? '已保存至跑者记忆' : 'Saved to Coach Memory');
    setTimeout(() => setNotice(null), 2200);
  };

  const handleRemoveMemory = async (id: string) => {
    await updateCoachMemory((prev) => ({
      ...prev,
      entries: prev.entries.filter((e) => e.id !== id),
      updatedAt: new Date().toISOString(),
    }));
    if (editingEntryId === id) {
      setEditingEntryId(null);
      setEditContent('');
    }
  };

  const handleStartEditSummary = () => {
    setSummaryDraft(memory.runnerSummary ?? '');
    setEditingSummary(true);
  };

  const handleCancelEditSummary = () => {
    setEditingSummary(false);
    setSummaryDraft('');
  };

  const handleSaveSummary = async () => {
    const trimmed = summaryDraft.trim();
    const nowIso = new Date().toISOString();
    await updateCoachMemory((prev) => ({
      ...prev,
      runnerSummary: trimmed || undefined,
      updatedAt: nowIso,
    }));
    setEditingSummary(false);
    setSummaryDraft('');
    setNotice(isZh ? '已更新长期跑者画像' : 'Runner dossier updated');
    setTimeout(() => setNotice(null), 2200);
  };

  const handleStartEditMemory = (entry: {
    id: string;
    category: CoachMemoryCategory;
    content: string;
  }) => {
    setEditingEntryId(entry.id);
    setEditCategory(entry.category);
    setEditContent(entry.content);
  };

  const handleCancelEditMemory = () => {
    setEditingEntryId(null);
    setEditContent('');
  };

  const handleSaveEditMemory = async (id: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) return;
    const nowIso = new Date().toISOString();
    await updateCoachMemory((prev) => ({
      ...prev,
      entries: prev.entries.map((e) =>
        e.id === id
          ? {
              ...e,
              category: editCategory,
              content: trimmed,
              source: 'user' as const,
              updatedAt: nowIso,
            }
          : e,
      ),
      updatedAt: nowIso,
    }));
    setEditingEntryId(null);
    setEditContent('');
    setNotice(isZh ? '已更新记忆条目' : 'Memory entry updated');
    setTimeout(() => setNotice(null), 2200);
  };

  const handleClose = () => {
    setEditingSummary(false);
    setSummaryDraft('');
    setEditingEntryId(null);
    setEditContent('');
    onClose();
  };

  const handleRecalc = async () => {
    if (recalcBusy) return;
    setRecalcBusy(true);
    setNotice(null);
    try {
      const report = await recalculateAllMetrics({
        forceActivityLoad: true,
        recomputeFitnessCurve: true,
        recomputeShoes: true,
        rescanPrs: true,
      });
      setNotice(
        isZh
          ? `已重算 ${report.updatedActivities} 次负荷 · CTL ${report.after.ctl.toFixed(1)} · ATL ${report.after.atl.toFixed(1)} · TSB ${report.after.tsb >= 0 ? '+' : ''}${report.after.tsb.toFixed(1)}`
          : `Recalculated ${report.updatedActivities} runs · CTL ${report.after.ctl.toFixed(1)} · TSB ${report.after.tsb.toFixed(1)}`,
      );
      setTimeout(() => setNotice(null), 4000);
    } finally {
      setRecalcBusy(false);
    }
  };

  const handleCompactNow = () => {
    compactChatSessionNow(session.id);
    setNotice(isZh ? '已完成旧对话滚动压缩' : 'Context compacted');
    setTimeout(() => setNotice(null), 2500);
  };

  const totalPct = budget
    ? Math.min(100, Math.round((budget.totalTokens / Math.max(1, budget.recommendedLimit)) * 100))
    : 0;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <KeyboardSafeView isModal style={styles.modalWrap}>
          <View
            style={[
              surface.cardStyle,
              styles.sheet,
              { backgroundColor: colors.surface },
            ]}
          >
            {/* Header */}
            <View style={[styles.header, { borderBottomColor: hairline }]}>
              <Text
                style={[
                  styles.title,
                  { color: colors.textPrimary, fontFamily: surface.displayFontFamily },
                ]}
              >
                {isZh ? '跑者记忆与上下文' : 'Memory & Context'}
              </Text>
              <Pressable
                onPress={handleClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '关闭' : 'Close'}
                style={[
                  styles.closeBtn,
                  { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
                ]}
              >
                <Ionicons name="close" size={18} color={colors.textPrimary} />
              </Pressable>
            </View>

            {/* 2-Segment Track */}
            <View style={styles.segWrap}>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: controlRadius },
                ]}
              >
                {(
                  [
                    {
                      id: 'memory' as const,
                      label: isZh
                        ? `跑者记忆 (${memory.entries.length})`
                        : `Memory (${memory.entries.length})`,
                    },
                    {
                      id: 'context' as const,
                      label: isZh ? '对话上下文' : 'Context',
                    },
                  ] as const
                ).map((item) => {
                  const active = tab === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => {
                        setEditingSummary(false);
                        setEditingEntryId(null);
                        setTab(item.id);
                      }}
                      style={[
                        styles.segBtn,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: innerSegRadius,
                          shadowOpacity: active ? (mode === 'dark' ? 0.24 : 0.08) : 0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segLabel,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '600' : '500',
                          },
                        ]}
                      >
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {notice ? (
              <View style={[styles.noticeBar, { backgroundColor: colors.emeraldSoft, borderRadius: chipRadius }]}>
                <Ionicons name="checkmark-circle" size={15} color={colors.emerald} />
                <Text style={[styles.noticeText, { color: colors.emerald }]}>{notice}</Text>
              </View>
            ) : null}

            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {tab === 'memory' ? (
                <>
                  {/* Synthesized Runner Dossier */}
                  <View
                    style={[
                      styles.summaryBlock,
                      { backgroundColor: colors.surfaceMuted, borderRadius: panelRadius },
                    ]}
                  >
                    <View style={styles.blockTopRow}>
                      <Text style={[styles.blockLabel, { color: colors.textSecondary }]}>
                        {isZh ? '长期跑者画像' : 'RUNNER DOSSIER'}
                      </Text>
                      <View style={styles.blockHeaderRight}>
                        {memory.lastOrganizedAt ? (
                          <Text
                            style={[
                              styles.metaText,
                              { color: colors.textMuted, fontFamily: numericFont },
                            ]}
                          >
                            {toActivityDayKey(memory.lastOrganizedAt)}
                          </Text>
                        ) : null}
                        {!editingSummary ? (
                          <Pressable
                            onPress={handleStartEditSummary}
                            hitSlop={8}
                            accessibilityRole="button"
                            accessibilityLabel={isZh ? '编辑跑者画像' : 'Edit runner dossier'}
                            style={({ pressed }) => [
                              styles.inlineEditBtn,
                              { opacity: pressed ? 0.65 : 1 },
                            ]}
                          >
                            <Ionicons name="create-outline" size={13} color={colors.accent} />
                            <Text style={[styles.inlineEditText, { color: colors.accent }]}>
                              {isZh ? '编辑' : 'Edit'}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                    {editingSummary ? (
                      <View style={styles.inlineEditor}>
                        <TextInput
                          value={summaryDraft}
                          onChangeText={setSummaryDraft}
                          multiline
                          autoFocus
                          textAlignVertical="top"
                          placeholder={
                            isZh
                              ? '描述你的跑步背景、目标赛事、伤病史或训练偏好…'
                              : 'Describe your running background, goals, injuries, or preferences…'
                          }
                          placeholderTextColor={colors.textMuted}
                          style={[
                            styles.multilineInput,
                            {
                              backgroundColor: colors.surface,
                              color: colors.textPrimary,
                              borderRadius: controlRadius,
                            },
                          ]}
                        />
                        <View style={styles.inlineEditorActions}>
                          <Pressable
                            onPress={handleCancelEditSummary}
                            style={({ pressed }) => [
                              styles.inlineActionBtn,
                              {
                                backgroundColor: colors.surface,
                                borderRadius: chipRadius,
                                opacity: pressed ? 0.72 : 1,
                              },
                            ]}
                          >
                            <Text style={[styles.inlineActionText, { color: colors.textSecondary }]}>
                              {isZh ? '取消' : 'Cancel'}
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void handleSaveSummary()}
                            style={({ pressed }) => [
                              styles.inlineActionBtn,
                              {
                                backgroundColor: pressed ? colors.accentPressed : colors.accent,
                                borderRadius: chipRadius,
                              },
                            ]}
                          >
                            <Text style={[styles.inlineActionText, { color: colors.accentText }]}>
                              {isZh ? '保存' : 'Save'}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <Text style={[styles.summaryText, { color: colors.textPrimary }]}>
                        {memory.runnerSummary?.trim() ||
                          (isZh
                            ? '点击下方「AI 整理全部数据」，教练会分析全部跑步历史、PR 与负荷状态，并长期记住你的特征与偏好。'
                            : 'Tap "AI Organize Data" to synthesize your full run history, PRs, and habits into persistent memory.')}
                      </Text>
                    )}
                  </View>

                  {/* 2 Quick Actions */}
                  <View style={styles.actionRow}>
                    <Pressable
                      onPress={() => {
                        handleClose();
                        onTriggerOrganize();
                      }}
                      style={({ pressed }) => [
                        styles.actionBtn,
                        {
                          backgroundColor: pressed ? colors.accentPressed : colors.accent,
                          borderRadius: controlRadius,
                        },
                      ]}
                    >
                      <Ionicons name="sparkles-outline" size={14} color={colors.accentText} />
                      <Text style={[styles.actionBtnText, { color: colors.accentText }]}>
                        {isZh ? 'AI 整理全部数据' : 'AI Organize Data'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleRecalc()}
                      disabled={recalcBusy}
                      style={({ pressed }) => [
                        styles.actionBtn,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderRadius: controlRadius,
                          opacity: recalcBusy ? 0.6 : pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      {recalcBusy ? (
                        <ActivityIndicator size="small" color={colors.textPrimary} />
                      ) : (
                        <Ionicons name="refresh-outline" size={14} color={colors.textPrimary} />
                      )}
                      <Text style={[styles.actionBtnText, { color: colors.textPrimary }]}>
                        {isZh ? '重算负荷/体能' : 'Recalc Metrics'}
                      </Text>
                    </Pressable>
                  </View>

                  {/* Add Manual Memory Entry */}
                  <View style={styles.addBlock}>
                    <Text style={[styles.blockLabel, { color: colors.textSecondary }]}>
                      {isZh ? '添加记忆条目' : 'ADD NOTE'}
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                      {CATEGORY_OPTIONS.map((opt) => {
                        const active = newCategory === opt.id;
                        return (
                          <Pressable
                            key={opt.id}
                            onPress={() => setNewCategory(opt.id)}
                            style={[
                              styles.catChip,
                              {
                                backgroundColor: active ? colors.accentSoft : colors.surfaceMuted,
                                borderRadius: chipRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.catChipText,
                                {
                                  color: active ? colors.accent : colors.textSecondary,
                                  fontWeight: active ? '700' : '500',
                                },
                              ]}
                            >
                              {isZh ? opt.zh : opt.en}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                    <View style={styles.addInputRow}>
                      <TextInput
                        value={newContent}
                        onChangeText={setNewContent}
                        placeholder={isZh ? '例如：目标 2027 春季半马破 2:00 / 左膝怕连续下坡' : 'e.g., Target sub-2:00 HM / left knee sensitive to downhills'}
                        placeholderTextColor={colors.textMuted}
                        style={[
                          styles.input,
                          {
                            backgroundColor: colors.surfaceMuted,
                            color: colors.textPrimary,
                            borderRadius: controlRadius,
                          },
                        ]}
                      />
                      <Pressable
                        onPress={() => void handleAddMemory()}
                        disabled={newContent.trim().length === 0}
                        style={[
                          styles.saveMiniBtn,
                          {
                            backgroundColor:
                              newContent.trim().length > 0 ? colors.accent : colors.surfaceMuted,
                            borderRadius: controlRadius,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.saveMiniText,
                            {
                              color:
                                newContent.trim().length > 0
                                  ? colors.accentText
                                  : colors.textMuted,
                            },
                          ]}
                        >
                          {isZh ? '保存' : 'Save'}
                        </Text>
                      </Pressable>
                    </View>
                  </View>

                  {/* Memory Entries List (hairline-separated, zero nested borders) */}
                  <View style={[styles.listWrap, { borderTopColor: hairline }]}>
                    {memory.entries.length === 0 ? (
                      <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                        {isZh ? '暂无记忆条目' : 'No saved memory entries yet.'}
                      </Text>
                    ) : (
                      memory.entries.map((entry, idx) => {
                        const isEditing = editingEntryId === entry.id;
                        return (
                          <View
                            key={entry.id}
                            style={[
                              styles.memRow,
                              idx > 0
                                ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }
                                : null,
                            ]}
                          >
                            {isEditing ? (
                              <View style={styles.memEditBlock}>
                                <ScrollView
                                  horizontal
                                  showsHorizontalScrollIndicator={false}
                                  contentContainerStyle={styles.chipRow}
                                >
                                  {CATEGORY_OPTIONS.map((opt) => {
                                    const active = editCategory === opt.id;
                                    return (
                                      <Pressable
                                        key={opt.id}
                                        onPress={() => setEditCategory(opt.id)}
                                        style={[
                                          styles.catChip,
                                          {
                                            backgroundColor: active
                                              ? colors.accentSoft
                                              : colors.surfaceMuted,
                                            borderRadius: chipRadius,
                                          },
                                        ]}
                                      >
                                        <Text
                                          style={[
                                            styles.catChipText,
                                            {
                                              color: active ? colors.accent : colors.textSecondary,
                                              fontWeight: active ? '700' : '500',
                                            },
                                          ]}
                                        >
                                          {isZh ? opt.zh : opt.en}
                                        </Text>
                                      </Pressable>
                                    );
                                  })}
                                </ScrollView>
                                <TextInput
                                  value={editContent}
                                  onChangeText={setEditContent}
                                  multiline
                                  autoFocus
                                  textAlignVertical="top"
                                  style={[
                                    styles.memEditInput,
                                    {
                                      backgroundColor: colors.surfaceMuted,
                                      color: colors.textPrimary,
                                      borderRadius: controlRadius,
                                    },
                                  ]}
                                />
                                <View style={styles.inlineEditorActions}>
                                  <Pressable
                                    onPress={handleCancelEditMemory}
                                    style={({ pressed }) => [
                                      styles.inlineActionBtn,
                                      {
                                        backgroundColor: colors.surfaceMuted,
                                        borderRadius: chipRadius,
                                        opacity: pressed ? 0.72 : 1,
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.inlineActionText,
                                        { color: colors.textSecondary },
                                      ]}
                                    >
                                      {isZh ? '取消' : 'Cancel'}
                                    </Text>
                                  </Pressable>
                                  <Pressable
                                    onPress={() => void handleSaveEditMemory(entry.id)}
                                    disabled={editContent.trim().length === 0}
                                    style={({ pressed }) => [
                                      styles.inlineActionBtn,
                                      {
                                        backgroundColor:
                                          editContent.trim().length > 0
                                            ? pressed
                                              ? colors.accentPressed
                                              : colors.accent
                                            : colors.surfaceMuted,
                                        borderRadius: chipRadius,
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.inlineActionText,
                                        {
                                          color:
                                            editContent.trim().length > 0
                                              ? colors.accentText
                                              : colors.textMuted,
                                        },
                                      ]}
                                    >
                                      {isZh ? '保存' : 'Save'}
                                    </Text>
                                  </Pressable>
                                </View>
                              </View>
                            ) : (
                              <>
                                <View
                                  style={[
                                    styles.catBadge,
                                    { backgroundColor: colors.surfaceMuted, borderRadius: 6 },
                                  ]}
                                >
                                  <Text style={[styles.catBadgeText, { color: colors.textSecondary }]}>
                                    {getCategoryLabel(entry.category, isZh)}
                                  </Text>
                                </View>
                                <View style={{ flex: 1, gap: 2 }}>
                                  <Text style={[styles.memText, { color: colors.textPrimary }]}>
                                    {entry.content}
                                  </Text>
                                  <Text
                                    style={[
                                      styles.metaText,
                                      { color: colors.textMuted, fontFamily: numericFont },
                                    ]}
                                  >
                                    {entry.source === 'ai' ? 'AI' : isZh ? '手动' : 'Manual'} ·{' '}
                                    {toActivityDayKey(entry.updatedAt)}
                                  </Text>
                                </View>
                                <View style={styles.memRowActions}>
                                  <Pressable
                                    onPress={() => handleStartEditMemory(entry)}
                                    hitSlop={8}
                                    accessibilityRole="button"
                                    accessibilityLabel={isZh ? '编辑记忆条目' : 'Edit memory entry'}
                                    style={{ padding: 4 }}
                                  >
                                    <Ionicons
                                      name="create-outline"
                                      size={15}
                                      color={colors.textMuted}
                                    />
                                  </Pressable>
                                  <Pressable
                                    onPress={() => void handleRemoveMemory(entry.id)}
                                    hitSlop={8}
                                    accessibilityRole="button"
                                    accessibilityLabel={isZh ? '删除记忆条目' : 'Delete memory entry'}
                                    style={{ padding: 4 }}
                                  >
                                    <Ionicons
                                      name="trash-outline"
                                      size={15}
                                      color={colors.textMuted}
                                    />
                                  </Pressable>
                                </View>
                              </>
                            )}
                          </View>
                        );
                      })
                    )}
                  </View>
                </>
              ) : (
                budget ? (
                  <>
                    {/* Token Budget Panel */}
                    <View
                      style={[
                        styles.summaryBlock,
                        { backgroundColor: colors.surfaceMuted, borderRadius: panelRadius },
                      ]}
                    >
                      <View style={styles.blockTopRow}>
                        <Text style={[styles.blockLabel, { color: colors.textSecondary }]}>
                          {isZh ? '四层上下文预算' : 'CONTEXT BUDGET'}
                        </Text>
                        <Text
                          style={[
                            styles.budgetTotal,
                            {
                              color: budget.needsCompaction ? colors.warning : colors.textPrimary,
                              fontFamily: numericFont,
                            },
                          ]}
                        >
                          {budget.totalTokens} / {budget.recommendedLimit} tok
                        </Text>
                      </View>

                      <View style={[styles.barTrack, { backgroundColor: colors.surface }]}>
                        <View
                          style={[
                            styles.barFill,
                            {
                              width: `${totalPct}%`,
                              backgroundColor: budget.needsCompaction ? colors.warning : colors.accent,
                            },
                          ]}
                        />
                      </View>

                      <View style={styles.budgetGrid}>
                        <View style={styles.budgetRow}>
                          <Text style={[styles.budgetLabel, { color: colors.textSecondary }]}>
                            {isZh ? '系统提示 + 全量摘要' : 'System + Full Digest'}
                          </Text>
                          <Text style={[styles.budgetVal, { color: colors.textPrimary, fontFamily: numericFont }]}>
                            {budget.systemTokens}
                          </Text>
                        </View>
                        <View style={styles.budgetRow}>
                          <Text style={[styles.budgetLabel, { color: colors.textSecondary }]}>
                            {isZh ? '长期跑者记忆' : 'Coach Memory'}
                          </Text>
                          <Text style={[styles.budgetVal, { color: colors.textPrimary, fontFamily: numericFont }]}>
                            {budget.memoryTokens}
                          </Text>
                        </View>
                        <View style={styles.budgetRow}>
                          <Text style={[styles.budgetLabel, { color: colors.textSecondary }]}>
                            {isZh ? `历史滚动摘要 (${budget.summarizedMessages} 条)` : `Rolling Summary (${budget.summarizedMessages})`}
                          </Text>
                          <Text style={[styles.budgetVal, { color: colors.textPrimary, fontFamily: numericFont }]}>
                            {budget.summaryTokens}
                          </Text>
                        </View>
                        <View style={styles.budgetRow}>
                          <Text style={[styles.budgetLabel, { color: colors.textSecondary }]}>
                            {isZh ? `近期完整对话 (${budget.activeRecentMessages} 条)` : `Recent Window (${budget.activeRecentMessages})`}
                          </Text>
                          <Text style={[styles.budgetVal, { color: colors.textPrimary, fontFamily: numericFont }]}>
                            {budget.historyTokens}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <Pressable
                      onPress={handleCompactNow}
                      style={({ pressed }) => [
                        styles.fullActionBtn,
                        {
                          backgroundColor: pressed ? colors.accentPressed : colors.accent,
                          borderRadius: controlRadius,
                        },
                      ]}
                    >
                      <Ionicons name="layers-outline" size={15} color={colors.accentText} />
                      <Text style={[styles.actionBtnText, { color: colors.accentText }]}>
                        {isZh ? '立即压缩旧对话' : 'Compact Older Turns'}
                      </Text>
                    </Pressable>

                    {/* Rolling Summary Preview */}
                    <View
                      style={[
                        styles.summaryBlock,
                        { backgroundColor: colors.surfaceMuted, borderRadius: panelRadius },
                      ]}
                    >
                      <Text style={[styles.blockLabel, { color: colors.textSecondary }]}>
                        {isZh ? '当前压缩摘要' : 'ROLLING SUMMARY'}
                      </Text>
                      <Text style={[styles.summaryText, { color: colors.textPrimary }]}>
                        {session.contextSummary?.trim() ||
                          (isZh
                            ? '当前对话较短，系统会在超过 10 条或接近上下文预算时自动压缩更早消息。'
                            : 'Conversation is still short. Older turns auto-compact once past 10 messages or the token budget.')}
                      </Text>
                    </View>
                  </>
                ) : null
              )}
            </ScrollView>
          </View>
        </KeyboardSafeView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalWrap: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '86%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    padding: 0,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  closeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  segTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  noticeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  noticeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    flex: 1,
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 16,
    gap: 12,
    paddingBottom: 24,
  },
  summaryBlock: {
    padding: 12,
    gap: 8,
  },
  blockTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  blockHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inlineEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  inlineEditText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  inlineEditor: {
    gap: 8,
  },
  multilineInput: {
    minHeight: 72,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 12.5,
    lineHeight: 18,
  },
  inlineEditorActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  inlineActionBtn: {
    height: 30,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineActionText: {
    fontSize: 11.5,
    lineHeight: 14,
    fontWeight: '600',
  },
  blockLabel: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  summaryText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  fullActionBtn: {
    width: '100%',
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  actionBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  addBlock: {
    gap: 8,
  },
  chipRow: {
    gap: 6,
  },
  catChip: {
    paddingHorizontal: 10,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  catChipText: {
    fontSize: 11,
    lineHeight: 14,
  },
  addInputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    height: 36,
    paddingHorizontal: 12,
    fontSize: 12.5,
  },
  saveMiniBtn: {
    height: 36,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveMiniText: {
    fontSize: 12,
    fontWeight: '700',
  },
  listWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  emptyText: {
    fontSize: 12,
    paddingVertical: 16,
    textAlign: 'center',
  },
  memRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 10,
  },
  memRowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  memEditBlock: {
    flex: 1,
    gap: 8,
  },
  memEditInput: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 12.5,
    lineHeight: 18,
  },
  catBadge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    marginTop: 1,
  },
  catBadgeText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  memText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  metaText: {
    fontSize: 10,
    lineHeight: 13,
    fontVariant: ['tabular-nums'],
  },
  budgetTotal: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  barTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  barFill: {
    height: 6,
    borderRadius: 3,
  },
  budgetGrid: {
    gap: 6,
    marginTop: 2,
  },
  budgetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  budgetLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  budgetVal: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
