import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AiProviderConfig } from '@openrunner/core';
import { useApp } from '../../store/AppContext';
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
  const { saveAiProvider, theme, locale, t } = useApp();
  const { colors, surface, spacing, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const accentSoftFg = isZine ? colors.textPrimary : colors.accent;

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

  useEffect(() => {
    if (!visible) return;
    setTestResult(null);
    setFormError(null);
    setShowKey(false);
    setApiKey('');

    if (editingProvider) {
      setName(editingProvider.name);
      setProviderType(editingProvider.providerType);
      setBaseUrl(editingProvider.baseUrl);
      setModelId(editingProvider.modelId);
      setIsDefault(editingProvider.isDefault);
      setActivePresetId(null);
      void hasProviderApiKey(editingProvider.id).then((exists) => {
        setHasExistingKey(exists);
      });
    } else {
      const defaultPreset = AI_PROVIDER_PRESETS[3] ?? AI_PROVIDER_PRESETS[0]!;
      setName(defaultPreset.label);
      setProviderType(defaultPreset.providerType);
      setBaseUrl(defaultPreset.baseUrl);
      setModelId(defaultPreset.modelId);
      setIsDefault(true);
      setHasExistingKey(false);
      setActivePresetId(defaultPreset.id);
    }
  }, [visible, editingProvider]);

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
      const candidateId = editingProvider?.id ?? `provider-test-${Date.now()}`;
      const result = await testProviderConnection(buildDraftConfig(candidateId));
      setTestResult(result);
    } finally {
      setIsTesting(false);
    }
  };

  const handleClearSavedKey = async (): Promise<void> => {
    if (!editingProvider) return;
    await deleteProviderApiKey(editingProvider.id);
    setHasExistingKey(false);
    setApiKey('');
  };

  const handleSave = async (): Promise<void> => {
    if (!validateFields()) return;
    setIsSaving(true);
    try {
      const providerId = editingProvider?.id ?? `provider-${Date.now()}`;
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

  const isLanEndpoint = providerType === 'openai_compat' && isLocalNetworkUrl(baseUrl);
  const switchThumbColor =
    theme.mode === 'dark' ? (isDefault ? '#09090B' : '#E4E4E7') : '#FFFFFF';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        <View
          style={[
            surface.cardStyle,
            styles.sheet,
            theme.shadows.elevated,
          ]}
        >
          {/* Header */}
          <View
            style={[
              styles.header,
              {
                borderBottomColor: colors.border,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.md,
              },
            ]}
          >
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {editingProvider
                  ? isZh
                    ? '编辑 AI 模型配置'
                    : 'Edit AI Provider'
                  : t('coach.addProvider')}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? 'API Key 仅加密保存在本地设备安全存储，绝不上传云端。'
                  : 'API keys stay encrypted in OS SecureStore on your device.'}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
            keyboardShouldPersistTaps="handled"
          >
            {/* 1-Tap Presets */}
            <View>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 8 }]}>
                {isZh ? '一键预设模板' : '1-TAP PROVIDER PRESETS'}
              </Text>
              <View style={styles.presetGrid}>
                {AI_PROVIDER_PRESETS.map((preset) => {
                  const selected = activePresetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => applyPreset(preset)}
                      style={({ pressed }) => [
                        styles.presetChip,
                        surface.subtleWellStyle,
                        {
                          backgroundColor: selected
                            ? colors.accentSoft
                            : pressed
                              ? colors.surfaceElevated
                              : surface.subtleWellStyle.backgroundColor,
                          borderColor: selected
                            ? isZine
                              ? colors.textPrimary
                              : colors.accent
                            : surface.subtleWellStyle.borderColor ?? 'transparent',
                          borderWidth: selected ? 1.5 : surface.subtleWellStyle.borderWidth ?? 0,
                          borderRadius: surface.buttonRadius,
                        },
                      ]}
                    >
                      <View style={styles.presetTop}>
                        <Text
                          numberOfLines={1}
                          style={[
                            typography.captionStrong,
                            { color: selected ? accentSoftFg : colors.textPrimary, flex: 1 },
                          ]}
                        >
                          {preset.label}
                        </Text>
                        {!preset.requiresApiKey ? (
                          <View
                            style={[
                              styles.lanPill,
                              {
                                backgroundColor: colors.emeraldSoft,
                                borderRadius: surface.pillRadius,
                              },
                            ]}
                          >
                            <Text style={[typography.micro, { color: colors.emerald, fontSize: 9 }]}>
                              LAN
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[typography.micro, { color: colors.textMuted, marginTop: 2 }]}
                      >
                        {preset.modelId}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Display Name */}
            <View>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
                {t('coach.providerName')}
              </Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="e.g. Home Ollama / Claude"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  surface.subtleWellStyle,
                  typography.body,
                  { color: colors.textPrimary },
                ]}
              />
            </View>

            {/* Protocol */}
            <View>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
                {t('coach.providerType')}
              </Text>
              <View style={[styles.protocolTrack, surface.subtleWellStyle]}>
                {PROTOCOL_OPTIONS.map((opt) => {
                  const active = providerType === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => setProviderType(opt.key)}
                      style={[
                        styles.protocolBtn,
                        {
                          backgroundColor: active ? colors.accent : 'transparent',
                          borderRadius: Math.max(4, surface.buttonRadius - 3),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.captionStrong,
                          { color: active ? colors.accentText : colors.textPrimary },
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
            <View>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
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
                  surface.subtleWellStyle,
                  typography.mono,
                  { color: colors.textPrimary },
                ]}
              />
              {isLanEndpoint ? (
                <View
                  style={[
                    styles.hintRow,
                    {
                      backgroundColor: colors.emeraldSoft,
                      borderRadius: surface.buttonRadius,
                      marginTop: 6,
                    },
                  ]}
                >
                  <Ionicons name="wifi-outline" size={14} color={colors.emerald} />
                  <Text style={[typography.micro, { color: colors.emerald, marginLeft: 6, flex: 1 }]}>
                    {t('coach.lanHint')}
                  </Text>
                </View>
              ) : null}
            </View>

            {/* Model ID */}
            <View>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 5 }]}>
                {t('coach.modelId')}
              </Text>
              <TextInput
                value={modelId}
                onChangeText={setModelId}
                placeholder="gpt-4o-mini / qwen2.5:14b / claude-3-5-sonnet-latest"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  surface.subtleWellStyle,
                  typography.mono,
                  { color: colors.textPrimary },
                ]}
              />
            </View>

            {/* API Key */}
            <View>
              <View style={styles.keyLabelRow}>
                <Text style={[typography.label, { color: colors.textSecondary }]}>
                  {t('coach.apiKey')}
                </Text>
                {hasExistingKey ? (
                  <Pressable onPress={() => { void handleClearSavedKey(); }}>
                    <Text style={[typography.micro, { color: colors.danger }]}>
                      {isZh ? '清除已存 Key' : 'Clear Saved Key'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.keyInputWrap}>
                <TextInput
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder={
                    hasExistingKey
                      ? isZh
                        ? '已保存于安全存储（留空保持不变）'
                        : 'Saved in SecureStore (leave blank to keep)'
                      : t('coach.apiKeyPlaceholder')
                  }
                  placeholderTextColor={colors.textMuted}
                  secureTextEntry={!showKey}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.input,
                    surface.subtleWellStyle,
                    typography.mono,
                    {
                      flex: 1,
                      color: colors.textPrimary,
                      paddingRight: 40,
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
                    size={18}
                    color={colors.textSecondary}
                  />
                </Pressable>
              </View>
            </View>

            {/* Default Provider Switch */}
            <View
              style={[
                styles.switchRow,
                { borderTopColor: colors.border },
              ]}
            >
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('coach.setDefault')}
                </Text>
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {isZh
                    ? '在 AI 教练对话中优先使用此模型接口'
                    : 'Use this provider as the active coach endpoint'}
                </Text>
              </View>
              <Switch
                value={isDefault}
                onValueChange={setIsDefault}
                trackColor={{ false: colors.borderStrong, true: colors.accent }}
                thumbColor={switchThumbColor}
              />
            </View>

            {/* Validation Error / Test Result Feedback */}
            {formError ? (
              <View
                style={[
                  styles.feedbackBox,
                  {
                    backgroundColor: colors.dangerSoft,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Ionicons name="alert-circle" size={16} color={colors.danger} />
                <Text style={[typography.caption, { color: colors.danger, marginLeft: 8, flex: 1 }]}>
                  {formError}
                </Text>
              </View>
            ) : null}

            {testResult ? (
              <View
                style={[
                  styles.feedbackBox,
                  {
                    backgroundColor: testResult.ok ? colors.emeraldSoft : colors.dangerSoft,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Ionicons
                  name={testResult.ok ? 'checkmark-circle' : 'close-circle'}
                  size={16}
                  color={testResult.ok ? colors.emerald : colors.danger}
                />
                <Text
                  style={[
                    typography.caption,
                    {
                      color: testResult.ok ? colors.emerald : colors.danger,
                      marginLeft: 8,
                      flex: 1,
                    },
                  ]}
                >
                  {testResult.ok
                    ? `${testResult.message} (${testResult.latencyMs}ms)`
                    : t('coach.connectionFail', { error: testResult.message })}
                </Text>
              </View>
            ) : null}
          </ScrollView>

          {/* Footer Actions */}
          <View
            style={[
              styles.footer,
              {
                borderTopColor: colors.border,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.md,
              },
            ]}
          >
            <Pressable
              onPress={() => {
                void handleTest();
              }}
              disabled={isTesting || isSaving}
              style={({ pressed }) => [
                styles.testBtn,
                surface.subtleWellStyle,
                {
                  borderRadius: surface.buttonRadius,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              {isTesting ? (
                <ActivityIndicator size="small" color={colors.sky} />
              ) : (
                <Ionicons name="pulse-outline" size={15} color={colors.sky} />
              )}
              <Text style={[typography.captionStrong, { color: colors.sky, marginLeft: 6 }]}>
                {isTesting ? t('coach.testing') : t('coach.testConnection')}
              </Text>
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
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              {isSaving ? (
                <ActivityIndicator size="small" color={colors.accentText} />
              ) : (
                <Ionicons name="save-outline" size={15} color={colors.accentText} />
              )}
              <Text style={[typography.bodyStrong, { color: colors.accentText, marginLeft: 6 }]}>
                {t('common.save')}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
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
    maxWidth: 540,
    width: '100%',
    alignSelf: 'center',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scrollBody: {
    flexShrink: 1,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    width: '48%',
    flexGrow: 1,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  presetTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  lanPill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  input: {
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  protocolTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
  },
  protocolBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
  },
  hintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  keyLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 5,
  },
  keyInputWrap: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
  },
  eyeBtn: {
    position: 'absolute',
    right: 10,
    padding: 4,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  feedbackBox: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  testBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  saveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
  },
});
