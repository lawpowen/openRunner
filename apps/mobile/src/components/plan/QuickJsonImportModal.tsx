import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import type { OpenRunnerPlanV1, ParseRepairResult } from '@openrunner/core';
import {
  extractPlanShoeSpecs,
  formatDistance,
  formatDuration,
  parseAndRepairPlanJson,
} from '@openrunner/core';
import { useApp, useTheme, type StoredTrainingPlan } from '../../store/AppContext';
import {
  buildSampleImportPlanJson,
  formatShortDate,
  getPhaseTypeLabel,
  pl,
} from './planHelpers';

export interface QuickJsonImportModalProps {
  visible: boolean;
  onClose: () => void;
  onImported: (plan: StoredTrainingPlan) => void;
}

export function QuickJsonImportModal({
  visible,
  onClose,
  onImported,
}: QuickJsonImportModalProps): React.ReactElement {
  const { savePlan, shoes, unitSystem, locale, t } = useApp();
  const { theme } = useTheme();

  const [rawJson, setRawJson] = useState('');
  const [result, setResult] = useState<ParseRepairResult<OpenRunnerPlanV1> | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [copiedRepair, setCopiedRepair] = useState(false);

  const handleValidate = (inputText: string = rawJson) => {
    setCopiedRepair(false);
    const parsed = parseAndRepairPlanJson(inputText);
    setResult(parsed);
  };

  const handleLoadSample = () => {
    const sample = buildSampleImportPlanJson();
    setRawJson(sample);
    handleValidate(sample);
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) {
        setRawJson(text);
        handleValidate(text);
      }
    } catch {
      // Ignore clipboard permission errors on restricted environments
    }
  };

  const handleClear = () => {
    setRawJson('');
    setResult(null);
    setCopiedRepair(false);
  };

  const handleCopyRepairPrompt = async (repairPrompt: string) => {
    try {
      await Clipboard.setStringAsync(repairPrompt);
      setCopiedRepair(true);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSavePlan = async () => {
    if (!result || !result.ok || isSaving) return;
    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const storedPlan: StoredTrainingPlan = {
        id: `plan-${Date.now()}`,
        status: 'active',
        plan: result.data,
        rawSourceJson: rawJson,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const saved = await savePlan(storedPlan, { setActive: true });
      setRawJson('');
      setResult(null);
      onImported(saved);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const previewSummary =
    result && result.ok
      ? (() => {
          const plan = result.data;
          let totalWorkouts = 0;
          let totalDistanceMeters = 0;
          for (const w of plan.weeks) {
            for (const workout of w.workouts) {
              if (workout.type !== 'rest') totalWorkouts += 1;
            }
            if (w.targetDistanceMeters) {
              totalDistanceMeters += w.targetDistanceMeters;
            } else {
              for (const workout of w.workouts) {
                totalDistanceMeters += workout.primary.estimatedDistanceMeters ?? 0;
              }
            }
          }
          const detectedShoes = extractPlanShoeSpecs(plan);
          const existingShoeNames = new Set(shoes.map((s) => s.name.trim().toLowerCase()));
          const newShoes = detectedShoes.filter(
            (s) => !existingShoeNames.has(s.name.trim().toLowerCase()),
          );
          return {
            plan,
            weekCount: plan.weeks.length,
            totalWorkouts,
            totalDistanceMeters,
            detectedShoes,
            newShoes,
          };
        })()
      : null;

  const btnRadius = theme.surface.buttonRadius;
  const hasInput = rawJson.trim().length > 0;
  const canSave = Boolean(result && result.ok && !isSaving);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.sheet,
            theme.surface.cardStyle,
            theme.shadows.elevated,
          ]}
        >
          {/* Header */}
          <View
            style={[
              styles.header,
              { borderBottomColor: theme.colors.border },
            ]}
          >
            <View style={styles.headerTextCol}>
              <View style={styles.headerTitleRow}>
                <Ionicons name="code-slash" size={17} color={theme.colors.accent} />
                <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                  {t('coach.jsonImportTitle')}
                </Text>
              </View>
              <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {pl(
                  locale,
                  'Paste OpenRunnerPlanV1 JSON from ChatGPT, Claude, Gemini, or load a sample template.',
                  '粘贴来自 ChatGPT / Claude / Gemini 的 OpenRunnerPlanV1 JSON，或直接载入示例模板。',
                )}
              </Text>
            </View>

            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, theme.surface.subtleWellStyle]}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Quick Toolbar */}
            <View style={styles.toolbarRow}>
              <Pressable
                onPress={handleLoadSample}
                style={({ pressed }) => [
                  styles.toolBtn,
                  theme.surface.subtleWellStyle,
                  {
                    borderRadius: btnRadius,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Ionicons name="document-text-outline" size={13} color={theme.colors.accent} />
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                  {pl(locale, 'Load Sample', '载入示例模板')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handlePasteClipboard();
                }}
                style={({ pressed }) => [
                  styles.toolBtn,
                  theme.surface.subtleWellStyle,
                  {
                    borderRadius: btnRadius,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Ionicons name="clipboard-outline" size={13} color={theme.colors.textSecondary} />
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                  {pl(locale, 'Paste', '粘贴')}
                </Text>
              </Pressable>

              {rawJson.length > 0 && (
                <Pressable
                  onPress={handleClear}
                  style={({ pressed }) => [
                    styles.toolBtn,
                    theme.surface.subtleWellStyle,
                    {
                      borderRadius: btnRadius,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Ionicons name="trash-outline" size={13} color={theme.colors.textMuted} />
                  <Text
                    style={[
                      theme.typography.captionStrong,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {pl(locale, 'Clear', '清空')}
                  </Text>
                </Pressable>
              )}
            </View>

            {/* Raw JSON Input Box */}
            <TextInput
              value={rawJson}
              onChangeText={(text) => {
                setRawJson(text);
                if (result !== null) setResult(null);
              }}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              textAlignVertical="top"
              placeholder={t('coach.pasteJsonPlaceholder')}
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.jsonInput,
                theme.typography.mono,
                theme.surface.subtleWellStyle,
                {
                  color: theme.colors.textPrimary,
                  borderWidth: result === null ? StyleSheet.hairlineWidth : 1.5,
                  borderColor:
                    result === null
                      ? theme.colors.border
                      : result.ok
                        ? theme.colors.emerald
                        : theme.colors.danger,
                },
              ]}
            />

            {/* Validate Action Button */}
            <Pressable
              onPress={() => handleValidate()}
              disabled={!hasInput}
              style={({ pressed }) => [
                styles.validateBtn,
                {
                  backgroundColor: hasInput
                    ? theme.colors.textPrimary
                    : theme.colors.surfaceMuted,
                  borderRadius: btnRadius,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Ionicons
                name="shield-checkmark-outline"
                size={16}
                color={hasInput ? theme.colors.textInverse : theme.colors.textMuted}
              />
              <Text
                style={[
                  theme.typography.bodyStrong,
                  {
                    color: hasInput ? theme.colors.textInverse : theme.colors.textMuted,
                  },
                ]}
              >
                {t('coach.validatePreview')}
              </Text>
            </Pressable>

            {/* Validation Errors Display */}
            {result && !result.ok && (
              <View
                style={[
                  styles.feedbackStrip,
                  {
                    backgroundColor: theme.colors.dangerSoft,
                    borderLeftColor: theme.colors.danger,
                    borderRadius: btnRadius,
                  },
                ]}
              >
                <View style={styles.feedbackHeader}>
                  <Ionicons name="alert-circle" size={16} color={theme.colors.danger} />
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.danger }]}>
                    {t('coach.validationFailed', { count: result.errors.length })}
                  </Text>
                </View>

                <View style={styles.errorList}>
                  {result.errors.slice(0, 8).map((err, idx) => (
                    <View key={`${err.path}-${idx}`} style={styles.errorItem}>
                      <Text
                        style={[
                          theme.typography.monoStrong,
                          { color: theme.colors.danger, fontSize: 11 },
                        ]}
                      >
                        {err.path}
                      </Text>
                      <Text style={[theme.typography.caption, { color: theme.colors.textPrimary }]}>
                        {err.message}
                      </Text>
                    </View>
                  ))}
                  {result.errors.length > 8 && (
                    <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                      +{result.errors.length - 8}{' '}
                      {pl(locale, 'more issues', '项更多错误')}
                    </Text>
                  )}
                </View>

                <Pressable
                  onPress={() => {
                    void handleCopyRepairPrompt(result.repairPrompt);
                  }}
                  style={[
                    styles.copyRepairBtn,
                    {
                      backgroundColor: theme.colors.surface,
                      borderRadius: btnRadius,
                    },
                  ]}
                >
                  <Ionicons name="copy-outline" size={13} color={theme.colors.danger} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.danger }]}>
                    {copiedRepair
                      ? t('common.copied')
                      : pl(locale, 'Copy LLM Auto-Repair Prompt', '复制 AI 修复提示词')}
                  </Text>
                </Pressable>
              </View>
            )}

            {/* Auto-Repair Warnings Banner */}
            {result && result.ok && result.warnings.length > 0 && (
              <View
                style={[
                  styles.feedbackStrip,
                  {
                    backgroundColor: theme.colors.amberSoft,
                    borderLeftColor: theme.colors.amber,
                    borderRadius: btnRadius,
                  },
                ]}
              >
                <View style={styles.feedbackHeader}>
                  <Ionicons name="construct-outline" size={15} color={theme.colors.amber} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    {t('coach.repairApplied')} ({result.warnings.length})
                  </Text>
                </View>
                {result.warnings.map((w, idx) => (
                  <Text
                    key={idx}
                    style={[theme.typography.caption, { color: theme.colors.textPrimary }]}
                  >
                    • {w}
                  </Text>
                ))}
              </View>
            )}

            {/* Valid Plan Summary Preview */}
            {previewSummary && (
              <View
                style={[
                  styles.feedbackStrip,
                  {
                    backgroundColor: theme.colors.emeraldSoft,
                    borderLeftColor: theme.colors.emerald,
                    borderRadius: btnRadius,
                  },
                ]}
              >
                <View style={styles.previewHeaderRow}>
                  <Ionicons name="checkmark-circle" size={17} color={theme.colors.emerald} />
                  <Text
                    style={[
                      theme.typography.bodyStrong,
                      { color: theme.colors.textPrimary, flex: 1 },
                    ]}
                  >
                    {previewSummary.plan.meta.title}
                  </Text>
                </View>

                {previewSummary.plan.meta.description ? (
                  <Text
                    numberOfLines={2}
                    style={[theme.typography.caption, { color: theme.colors.textSecondary }]}
                  >
                    {previewSummary.plan.meta.description}
                  </Text>
                ) : null}

                {/* Plan Quick Stats */}
                <View style={styles.previewStatsRow}>
                  <View
                    style={[
                      styles.previewStatPill,
                      {
                        backgroundColor: theme.colors.surface,
                        borderRadius: Math.max(4, btnRadius - 4),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: theme.colors.textPrimary, fontSize: 12 },
                      ]}
                    >
                      {previewSummary.weekCount} {pl(locale, 'Weeks', '周')}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.previewStatPill,
                      {
                        backgroundColor: theme.colors.surface,
                        borderRadius: Math.max(4, btnRadius - 4),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: theme.colors.textPrimary, fontSize: 12 },
                      ]}
                    >
                      {previewSummary.totalWorkouts} {pl(locale, 'Runs', '次训练')}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.previewStatPill,
                      {
                        backgroundColor: theme.colors.surface,
                        borderRadius: Math.max(4, btnRadius - 4),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        theme.typography.monoStrong,
                        { color: theme.colors.emerald, fontSize: 12 },
                      ]}
                    >
                      {formatDistance(previewSummary.totalDistanceMeters, unitSystem, 0)}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.previewStatPill,
                      {
                        backgroundColor: theme.colors.surface,
                        borderRadius: Math.max(4, btnRadius - 4),
                      },
                    ]}
                  >
                    <Text
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.textSecondary, fontSize: 11 },
                      ]}
                    >
                      {(previewSummary.plan.meta.pacePolicy ?? 'dynamic') === 'locked'
                        ? pl(locale, 'Locked Paces', '锁定配速')
                        : pl(locale, 'Dynamic Paces', '动态配速')}
                    </Text>
                  </View>
                </View>

                {/* Goal Race & Phases */}
                {previewSummary.plan.meta.goalRace?.name && (
                  <View style={styles.previewGoalLine}>
                    <Ionicons name="trophy-outline" size={13} color={theme.colors.accent} />
                    <Text style={[theme.typography.caption, { color: theme.colors.textPrimary }]}>
                      {previewSummary.plan.meta.goalRace.name}
                      {previewSummary.plan.meta.goalRace.date
                        ? ` · ${formatShortDate(previewSummary.plan.meta.goalRace.date, locale)}`
                        : ''}
                      {previewSummary.plan.meta.goalRace.targetTimeSec
                        ? ` · ${formatDuration(previewSummary.plan.meta.goalRace.targetTimeSec)}`
                        : ''}
                    </Text>
                  </View>
                )}

                {previewSummary.detectedShoes.length > 0 && (
                  <View style={styles.previewGoalLine}>
                    <Ionicons name="footsteps-outline" size={13} color={theme.colors.emerald} />
                    <Text style={[theme.typography.caption, { color: theme.colors.textPrimary, flex: 1 }]}>
                      {previewSummary.newShoes.length > 0
                        ? pl(
                            locale,
                            `${previewSummary.detectedShoes.length} shoe(s) linked · auto-creating ${previewSummary.newShoes.length} new (${previewSummary.newShoes.map((s) => s.name).join(', ')})`,
                            `关联 ${previewSummary.detectedShoes.length} 双跑鞋 · 将自动新建 ${previewSummary.newShoes.length} 双（${previewSummary.newShoes.map((s) => s.name).join('、')}）`,
                          )
                        : pl(
                            locale,
                            `Matched ${previewSummary.detectedShoes.length} existing shoe(s) from rotation`,
                            `已匹配现有鞋柜中的 ${previewSummary.detectedShoes.length} 双跑鞋`,
                          )}
                    </Text>
                  </View>
                )}

                <View style={styles.previewPhasesRow}>
                  {previewSummary.plan.phases.map((phase) => {
                    const token = theme.colors.phases[phase.type];
                    return (
                      <View
                        key={phase.id}
                        style={[
                          styles.previewPhaseChip,
                          {
                            backgroundColor: theme.colors.surface,
                            borderRadius: theme.surface.pillRadius,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.previewPhaseDot,
                            { backgroundColor: token.solid },
                          ]}
                        />
                        <Text
                          style={[
                            theme.typography.micro,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {getPhaseTypeLabel(phase.type, t)} (W{phase.startWeek}
                          {phase.endWeek !== phase.startWeek ? `–${phase.endWeek}` : ''})
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            )}
          </ScrollView>

          {/* Footer Save Bar */}
          <View
            style={[
              styles.footer,
              { borderTopColor: theme.colors.border },
            ]}
          >
            <Pressable
              onPress={onClose}
              style={[
                styles.cancelBtn,
                theme.surface.subtleWellStyle,
                { borderRadius: btnRadius },
              ]}
            >
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.textSecondary }]}>
                {t('common.cancel')}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void handleSavePlan();
              }}
              disabled={!canSave}
              style={({ pressed }) => [
                styles.importBtn,
                {
                  backgroundColor: !canSave
                    ? theme.colors.surfaceMuted
                    : pressed
                      ? theme.colors.accentPressed
                      : theme.colors.accent,
                  borderRadius: btnRadius,
                },
              ]}
            >
              <Ionicons
                name="checkmark-done"
                size={16}
                color={!canSave ? theme.colors.textMuted : theme.colors.accentText}
              />
              <Text
                style={[
                  theme.typography.bodyStrong,
                  {
                    color: !canSave ? theme.colors.textMuted : theme.colors.accentText,
                  },
                ]}
              >
                {isSaving
                  ? t('common.loading')
                  : t('coach.applyGeneratedPlan')}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 14,
  },
  sheet: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTextCol: {
    flex: 1,
    gap: 3,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollArea: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 16,
    gap: 12,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  jsonInput: {
    minHeight: 160,
    maxHeight: 240,
    padding: 12,
    fontSize: 12,
    lineHeight: 17,
  },
  validateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
  },
  feedbackStrip: {
    borderLeftWidth: 3,
    padding: 12,
    gap: 8,
  },
  feedbackHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorList: {
    gap: 6,
  },
  errorItem: {
    gap: 1,
  },
  copyRepairBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  previewHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  previewStatsRow: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  previewStatPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  previewGoalLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  previewPhasesRow: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  previewPhaseChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  previewPhaseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  importBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
  },
});
