import React, { useEffect, useState } from 'react';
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
import type { AiProviderConfig } from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { ToggleSwitch } from '../common/ToggleSwitch';
import {
  AI_PROVIDER_PRESETS,
  deleteProviderApiKey,
  hasProviderApiKey,
  isLocalNetworkUrl,
  saveProviderApiKey,
  testProviderConnection,
  type AiProviderPreset,
  type ProviderTestResult,
} from '../../services/aiClient';

export interface ProviderManagerModalProps {
  visible: boolean;
  editingProvider?: AiProviderConfig | null;
  onClose: () => void;
  onSaved?: (provider: AiProviderConfig) => void;
}

const PROTOCOL_OPTIONS: Array<{
  key: AiProviderConfig['providerType'];
  label: string;
}> = [
  { key: 'openai_compat', label: 'OpenAI-Compat' },
  { key: 'anthropic', label: 'Anthropic' },
  { key: 'gemini', label: 'Gemini' },
];

export function ProviderManagerModal({
  visible,
  editingProvider,
  onClose,
  onSaved,
}: ProviderManagerModalProps): React.ReactElement {
  const {
    aiProviders,
    activeAiProvider,
    saveAiProvider,
    deleteAiProvider,
    theme,
    locale,
    t,
  } = useCoreApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;
  const innerRadius = isZine || isChrono ? 6 : 10;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const [selectedExistingId, setSelectedExistingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [providerType, setProviderType] =
    useState<AiProviderConfig['providerType']>('openai_compat');
  const [baseUrl, setBaseUrl] = useState('');
  const [modelId, setModelId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasExistingKey, setHasExistingKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [isDefault, setIsDefault] = useState(true);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadProviderIntoForm = (provider: AiProviderConfig | null) => {
    setTestResult(null);
    setFormError(null);
    setShowKey(false);
    setApiKey('');

    if (provider) {
      setSelectedExistingId(provider.id);
      setName(provider.name);
      setProviderType(provider.providerType);
      setBaseUrl(provider.baseUrl);
      setModelId(provider.modelId);
      setIsDefault(provider.isDefault);
      setActivePresetId(null);
      void hasProviderApiKey(provider.id).then((exists) => {
        setHasExistingKey(exists);
      });
    } else {
      const defaultPreset =
        AI_PROVIDER_PRESETS.find((p) => p.id === 'preset-ollama') ??
        AI_PROVIDER_PRESETS[0]!;
      setSelectedExistingId(null);
      setName(defaultPreset.label);
      setProviderType(defaultPreset.providerType);
      setBaseUrl(defaultPreset.baseUrl);
      setModelId(defaultPreset.modelId);
      setIsDefault(true);
      setHasExistingKey(false);
      setActivePresetId(defaultPreset.id);
    }
  };

  useEffect(() => {
    if (!visible) return;
    loadProviderIntoForm(
      editingProvider !== undefined ? editingProvider : (activeAiProvider ?? null),
    );
  }, [visible, editingProvider, activeAiProvider]);

  const applyPreset = (preset: AiProviderPreset): void => {
    setActivePresetId(preset.id);
    setName(preset.label);
    setProviderType(preset.providerType);
    setBaseUrl(preset.baseUrl);
    setModelId(preset.modelId);
    setTestResult(null);
    setFormError(null);
  };

  const buildDraftConfig = (providerId: string): AiProviderConfig => ({
    id: providerId,
    name: name.trim(),
    providerType,
    baseUrl: baseUrl.trim(),
    modelId: modelId.trim(),
    apiKey: apiKey.trim() || undefined,
    isDefault,
  });

  const validateFields = (): boolean => {
    if (!name.trim()) {
      setFormError(isZh ? '请输入配置名称。' : 'Please enter a display name.');
      return false;
    }
    if (!baseUrl.trim() || !/^https?:\/\//i.test(baseUrl.trim())) {
      setFormError(
        isZh
          ? 'Base URL 必须以 http:// 或 https:// 开头。'
          : 'Base URL must start with http:// or https://.',
      );
      return false;
    }
    if (!modelId.trim()) {
      setFormError(isZh ? '请输入模型 ID。' : 'Please enter a model ID.');
      return false;
    }
    setFormError(null);
    return true;
  };

  const handleTest = async (): Promise<void> => {
    if (!validateFields()) return;
    setIsTesting(true);
    setTestResult(null);
    try {
      const candidateId = selectedExistingId ?? `provider-test-${Date.now()}`;
      const result = await testProviderConnection(buildDraftConfig(candidateId), locale);
      setTestResult(result);
    } finally {
      setIsTesting(false);
    }
  };

  const handleClearSavedKey = async (): Promise<void> => {
    if (!selectedExistingId) return;
    await deleteProviderApiKey(selectedExistingId);
    setHasExistingKey(false);
    setApiKey('');
  };

  const handleDeleteSelected = async (): Promise<void> => {
    if (!selectedExistingId || aiProviders.length <= 1) return;
    await deleteProviderApiKey(selectedExistingId);
    await deleteAiProvider(selectedExistingId);
    const remaining = aiProviders.find((p) => p.id !== selectedExistingId) ?? null;
    loadProviderIntoForm(remaining);
  };

  const handleSave = async (): Promise<void> => {
    if (!validateFields()) return;
    setIsSaving(true);
    try {
      const providerId = selectedExistingId ?? `provider-${Date.now()}`;
      if (apiKey.trim().length > 0) {
        await saveProviderApiKey(providerId, apiKey.trim());
      }
      const saved = await saveAiProvider({
        id: providerId,
        name: name.trim(),
        providerType,
        baseUrl: baseUrl.trim(),
        modelId: modelId.trim(),
        isDefault,
      });
      onSaved?.(saved);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const isLanEndpoint =
    (providerType === 'openai_compat' || providerType === 'gemini') &&
    isLocalNetworkUrl(baseUrl);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardSafeView isModal style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        <View style={[surface.cardStyle, styles.sheet, theme.shadows.elevated]}>
          {/* Compact Header */}
          <View style={[styles.header, { borderBottomColor: hairlineColor }]}>
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
                {isZh ? '自备 AI / 本地大模型' : 'BYO AI / LOCAL LLM'}
              </Text>
              <Text
                style={[
                  styles.modalTitle,
                  {
                    color: colors.textPrimary,
                    fontFamily: surface.displayFontFamily,
                  },
                ]}
              >
                {selectedExistingId
                  ? isZh
                    ? '管理 AI 模型网关'
                    : 'Manage AI Providers'
                  : t('coach.addProvider')}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* Saved Providers Switcher Strip */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '已保存的网关（点击切换编辑）' : 'SAVED PROVIDERS'}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.pillRow}
              >
                {aiProviders.map((provider) => {
                  const selected = selectedExistingId === provider.id;
                  const isActive = activeAiProvider?.id === provider.id;
                  return (
                    <Pressable
                      key={provider.id}
                      onPress={() => loadProviderIntoForm(provider)}
                      style={[
                        styles.savedPill,
                        {
                          backgroundColor: selected
                            ? colors.accent
                            : colors.surfaceMuted,
                          borderRadius: isZine || isChrono ? 6 : 999,
                          borderWidth: isZine ? 1.5 : 0,
                          borderColor: '#0D0D0D',
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.savedPillText,
                          {
                            color: selected
                              ? colors.accentText
                              : colors.textPrimary,
                          },
                        ]}
                      >
                        {isActive ? '● ' : ''}
                        {provider.name}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => loadProviderIntoForm(null)}
                  style={[
                    styles.savedPill,
                    {
                      backgroundColor:
                        selectedExistingId === null
                          ? colors.accent
                          : colors.surfaceMuted,
                      borderRadius: isZine || isChrono ? 6 : 999,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.savedPillText,
                      {
                        color:
                          selectedExistingId === null
                            ? colors.accentText
                            : colors.accent,
                      },
                    ]}
                  >
                    + {isZh ? '新增' : 'New'}
                  </Text>
                </Pressable>
              </ScrollView>
            </View>

            {/* 1-Tap Presets */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '一键预设' : '1-TAP PRESETS'}
              </Text>
              <View style={styles.presetWrap}>
                {AI_PROVIDER_PRESETS.map((preset) => {
                  const selected = activePresetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => applyPreset(preset)}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: selected
                            ? colors.accentSoft
                            : colors.surfaceMuted,
                          borderRadius: innerRadius,
                          borderWidth: selected ? 1.5 : 0,
                          borderColor: isZine ? '#0D0D0D' : colors.accent,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.presetTitle,
                          {
                            color: selected
                              ? isZine
                                ? colors.textPrimary
                                : colors.accent
                              : colors.textPrimary,
                          },
                        ]}
                      >
                        {preset.label}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.presetSub,
                          {
                            color: colors.textMuted,
                            fontFamily: typography.mono.fontFamily,
                          },
                        ]}
                      >
                        {preset.modelId}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Name */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {t('coach.providerName')}
              </Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={isZh ? '如：Desktop Qwen4 Strata / Claude' : 'Home Ollama / Claude'}
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: innerRadius,
                  },
                ]}
              />
            </View>

            {/* Protocol */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {t('coach.providerType')}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: innerRadius },
                ]}
              >
                {PROTOCOL_OPTIONS.map((opt) => {
                  const active = providerType === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => setProviderType(opt.key)}
                      style={[
                        styles.segBtn,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: Math.max(4, innerRadius - 2),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                          },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Base URL */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {t('coach.baseUrl')}
              </Text>
              <TextInput
                value={baseUrl}
                onChangeText={setBaseUrl}
                placeholder="https://api.openai.com/v1"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: innerRadius,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              />
              {isLanEndpoint ? (
                <Text style={[styles.hintText, { color: colors.success }]}>
                  ✓{' '}
                  {providerType === 'gemini'
                    ? isZh
                      ? '本地 / Homelab 代理地址，可直接免 Key 使用。'
                      : 'Local / Homelab proxy endpoint — ready without an API key.'
                    : t('coach.lanHint')}
                </Text>
              ) : null}
            </View>

            {/* Model ID */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {t('coach.modelId')}
              </Text>
              <TextInput
                value={modelId}
                onChangeText={setModelId}
                placeholder="gpt-4o-mini / qwen2.5:14b"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: innerRadius,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              />
            </View>

            {/* API Key */}
            <View style={styles.fieldGroup}>
              <View style={styles.keyLabelRow}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {t('coach.apiKey')}
                </Text>
                {hasExistingKey ? (
                  <Pressable onPress={() => { void handleClearSavedKey(); }}>
                    <Text style={[styles.inlineDanger, { color: colors.danger }]}>
                      {isZh ? '清除已存 Key' : 'Clear Key'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.keyWrap}>
                <TextInput
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder={
                    hasExistingKey
                      ? isZh
                        ? '已保存于设备安全存储（留空不变）'
                        : 'Saved in SecureStore (blank to keep)'
                      : t('coach.apiKeyPlaceholder')
                  }
                  placeholderTextColor={colors.textMuted}
                  secureTextEntry={!showKey}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.input,
                    {
                      flex: 1,
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: innerRadius,
                      fontFamily: typography.mono.fontFamily,
                      paddingRight: 36,
                    },
                  ]}
                />
                <Pressable
                  onPress={() => setShowKey((v) => !v)}
                  style={styles.eyeBtn}
                  hitSlop={8}
                >
                  <Ionicons
                    name={showKey ? 'eye-off-outline' : 'eye-outline'}
                    size={16}
                    color={colors.textSecondary}
                  />
                </Pressable>
              </View>
            </View>

            {/* Set Default & Delete Row */}
            <View
              style={[
                styles.bottomMetaRow,
                { borderTopColor: hairlineColor },
              ]}
            >
              <Pressable
                onPress={() => setIsDefault((v) => !v)}
                accessibilityRole="switch"
                accessibilityState={{ checked: isDefault }}
                style={styles.defaultToggle}
              >
                <Text style={[styles.defaultLabel, { color: colors.textPrimary }]}>
                  {t('coach.setDefault')}
                </Text>
                <ToggleSwitch interactive={false} value={isDefault} />
              </Pressable>

              {selectedExistingId && aiProviders.length > 1 ? (
                <Pressable
                  onPress={() => {
                    void handleDeleteSelected();
                  }}
                  hitSlop={8}
                >
                  <Text style={[styles.inlineDanger, { color: colors.danger }]}>
                    {isZh ? '删除此网关' : 'Delete'}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {formError ? (
              <Text style={[styles.feedbackText, { color: colors.danger }]}>
                ! {formError}
              </Text>
            ) : null}

            {testResult ? (
              <Text
                style={[
                  styles.feedbackText,
                  { color: testResult.ok ? colors.success : colors.danger },
                ]}
              >
                {testResult.ok
                  ? `✓ ${testResult.message} (${testResult.latencyMs}ms)`
                  : `! ${t('coach.connectionFail', { error: testResult.message })}`}
              </Text>
            ) : null}
          </ScrollView>

          {/* Footer Actions */}
          <View style={[styles.footer, { borderTopColor: hairlineColor }]}>
            <Pressable
              onPress={() => {
                void handleTest();
              }}
              disabled={isTesting || isSaving}
              style={({ pressed }) => [
                styles.testBtn,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: blockRadius,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              {isTesting ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text style={[styles.testBtnText, { color: colors.textPrimary }]}>
                  {t('coach.testConnection')}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                void handleSave();
              }}
              disabled={isSaving}
              style={({ pressed }) => [
                styles.saveBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: blockRadius,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: '#0D0D0D',
                },
              ]}
            >
              {isSaving ? (
                <ActivityIndicator size="small" color={colors.accentText} />
              ) : (
                <Text style={[styles.saveBtnText, { color: colors.accentText }]}>
                  {t('common.save')}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  sheet: {
    maxHeight: '90%',
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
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
  eyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
  },
  modalTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '800',
    marginTop: 1,
  },
  scrollBody: {
    flexShrink: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 12,
  },
  fieldGroup: {
    gap: 5,
  },
  fieldLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  pillRow: {
    gap: 6,
  },
  savedPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 165,
  },
  savedPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  presetWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  presetChip: {
    width: '48%',
    flexGrow: 1,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  presetTitle: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  presetSub: {
    fontSize: 10,
    lineHeight: 13,
    marginTop: 1,
  },
  input: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
    lineHeight: 16,
  },
  segTrack: {
    flexDirection: 'row',
    padding: 2,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 6,
    alignItems: 'center',
  },
  segText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  hintText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '600',
  },
  keyLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  keyWrap: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
  },
  eyeBtn: {
    position: 'absolute',
    right: 10,
    padding: 4,
  },
  bottomMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  defaultToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  defaultLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  defaultState: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  inlineDanger: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  feedbackText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  testBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  testBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  saveBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
