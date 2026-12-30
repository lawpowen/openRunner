import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../store/AppContext';

export interface MarkdownTextProps {
  content: string;
  baseColor?: string;
}

type MdBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang?: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: Array<{ num: string; text: string }> }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function sanitizeMarkdownInput(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function estimateTextWidthPx(raw: string): number {
  const plain = raw
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
  const longestLine = plain.split('\n').reduce((best, line) => (line.length > best.length ? line : best), '');
  let width = 0;
  for (const ch of longestLine) {
    width += ch.charCodeAt(0) > 127 ? 13 : 7.5;
  }
  return width;
}

function computeTableColWidths(headers: string[], rows: string[][]): number[] {
  return headers.map((header, colIdx) => {
    let maxEst = estimateTextWidthPx(header);
    for (const row of rows) {
      const cellEst = estimateTextWidthPx(row[colIdx] ?? '');
      if (cellEst > maxEst) maxEst = cellEst;
    }
    return Math.max(72, Math.min(176, Math.ceil(maxEst + 20)));
  });
}

function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = sanitizeMarkdownInput(raw).split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block ```
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing ```
      while (codeLines.length > 0 && codeLines[0]!.trim() === '') {
        codeLines.shift();
      }
      while (codeLines.length > 0 && codeLines[codeLines.length - 1]!.trim() === '') {
        codeLines.pop();
      }
      if (codeLines.length > 0) {
        blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      }
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      i += 1;
      continue;
    }

    // Markdown table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1]!)
    ) {
      const headers = splitTableRow(trimmed);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        const parsedRow = splitTableRow(lines[i]!);
        if (parsedRow.some((cell) => cell.length > 0)) {
          rows.push(parsedRow);
        }
        i += 1;
      }
      if (headers.some((h) => h.length > 0)) {
        blocks.push({ type: 'table', headers, rows });
      }
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*+•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*+•]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: Array<{ num: string; text: string }> = [];
      while (i < lines.length) {
        const m = /^(\d+)[.)]\s+(.+)$/.exec(lines[i]!.trim());
        if (!m) break;
        items.push({ num: `${m[1]}.`, text: m[2]! });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (merge consecutive plain lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const nextTrimmed = lines[i]!.trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        /^(#{1,6})\s+/.test(nextTrimmed) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^[-*+•]\s+/.test(nextTrimmed) ||
        /^\d+[.)]\s+/.test(nextTrimmed) ||
        (nextTrimmed.includes('|') &&
          i + 1 < lines.length &&
          isTableSeparatorLine(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInlineMarkdown(
  text: string,
  opts: {
    baseColor: string;
    accentColor: string;
    codeBg: string;
    monoFamily?: string;
  },
): React.ReactNode[] {
  const tokenRegex =
    /(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\n]+\*)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    keyIdx += 1;

    if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      const inner = token.slice(2, -2);
      const renderedInner =
        /`[^`]+`|\*[^*\n]+\*|~~[^~]+~~/.test(inner)
          ? renderInlineMarkdown(inner, opts)
          : inner;
      nodes.push(
        <Text key={`b-${keyIdx}`} style={{ fontWeight: '800', color: opts.baseColor }}>
          {renderedInner}
        </Text>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <Text
          key={`s-${keyIdx}`}
          style={{ textDecorationLine: 'line-through', opacity: 0.7 }}
        >
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      const codeInner = token.slice(1, -1).replace(/\*\*([^*]+)\*\*/g, '$1');
      nodes.push(
        <Text
          key={`c-${keyIdx}`}
          style={{
            fontFamily: opts.monoFamily,
            backgroundColor: opts.codeBg,
            color: opts.accentColor,
            fontSize: 12,
          }}
        >
          {` ${codeInner} `}
        </Text>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        nodes.push(
          <Text
            key={`l-${keyIdx}`}
            style={{ color: opts.accentColor, textDecorationLine: 'underline' }}
          >
            {linkMatch[1]}
          </Text>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <Text key={`i-${keyIdx}`} style={{ fontStyle: 'italic' }}>
          {token.slice(1, -1)}
        </Text>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownText({
  content,
  baseColor,
}: MarkdownTextProps): React.ReactElement {
  const { theme } = useTheme();
  const { colors, typography } = theme;
  const textColor = baseColor ?? colors.textPrimary;
  const inlineOpts = {
    baseColor: textColor,
    accentColor: colors.accent,
    codeBg: colors.surfaceMuted,
    monoFamily: typography.mono.fontFamily,
  };

  const blocks = parseMarkdownBlocks(content);

  return (
    <View style={styles.root}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            const fontSize =
              block.level === 1
                ? 16.5
                : block.level === 2
                  ? 15
                  : block.level === 3
                    ? 13.5
                    : block.level === 4
                      ? 13
                      : 12.5;
            return (
              <Text
                key={idx}
                style={[
                  styles.heading,
                  {
                    fontSize,
                    lineHeight: fontSize + 6,
                    color: textColor,
                    marginTop: idx === 0 ? 0 : 6,
                  },
                ]}
              >
                {renderInlineMarkdown(block.text, inlineOpts)}
              </Text>
            );
          }

          case 'hr':
            return (
              <View
                key={idx}
                style={[styles.hr, { backgroundColor: colors.border }]}
              />
            );

          case 'blockquote':
            return (
              <View
                key={idx}
                style={[
                  styles.blockquote,
                  {
                    borderLeftColor: colors.accent,
                    backgroundColor: colors.surfaceMuted,
                  },
                ]}
              >
                <Text style={[styles.body, { color: colors.textSecondary }]}>
                  {renderInlineMarkdown(block.lines.join('\n'), inlineOpts)}
                </Text>
              </View>
            );

          case 'code':
            return (
              <View
                key={idx}
                style={[
                  styles.codeBlock,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                  },
                ]}
              >
                {block.lang ? (
                  <Text
                    style={[
                      styles.codeLang,
                      {
                        color: colors.textMuted,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  >
                    {block.lang}
                  </Text>
                ) : null}
                <ScrollView
                  horizontal
                  nestedScrollEnabled
                  showsHorizontalScrollIndicator={false}
                  style={styles.horizontalScroll}
                  contentContainerStyle={styles.horizontalScrollContent}
                >
                  <Text
                    style={[
                      styles.codeText,
                      {
                        color: textColor,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  >
                    {block.code}
                  </Text>
                </ScrollView>
              </View>
            );

          case 'ul':
            return (
              <View key={idx} style={styles.listStack}>
                {block.items.map((item, j) => (
                  <View key={j} style={styles.listRow}>
                    <Text style={[styles.listBullet, { color: colors.accent }]}>•</Text>
                    <Text style={[styles.body, styles.listText, { color: textColor }]}>
                      {renderInlineMarkdown(item, inlineOpts)}
                    </Text>
                  </View>
                ))}
              </View>
            );

          case 'ol':
            return (
              <View key={idx} style={styles.listStack}>
                {block.items.map((item, j) => (
                  <View key={j} style={styles.listRow}>
                    <Text
                      style={[
                        styles.listNumber,
                        { color: colors.accent, fontFamily: typography.mono.fontFamily },
                      ]}
                    >
                      {item.num}
                    </Text>
                    <Text style={[styles.body, styles.listText, { color: textColor }]}>
                      {renderInlineMarkdown(item.text, inlineOpts)}
                    </Text>
                  </View>
                ))}
              </View>
            );

          case 'table': {
            const colWidths = computeTableColWidths(block.headers, block.rows);
            return (
              <ScrollView
                key={idx}
                horizontal
                nestedScrollEnabled
                showsHorizontalScrollIndicator={false}
                style={[styles.tableScroll, { borderColor: colors.border }]}
                contentContainerStyle={styles.horizontalScrollContent}
              >
                <View>
                  <View
                    style={[
                      styles.tableRow,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderBottomColor: colors.border,
                      },
                    ]}
                  >
                    {block.headers.map((h, ci) => (
                      <Text
                        key={ci}
                        style={[
                          styles.tableCell,
                          styles.tableHeaderText,
                          { width: colWidths[ci], color: textColor },
                        ]}
                      >
                        {renderInlineMarkdown(h, inlineOpts)}
                      </Text>
                    ))}
                  </View>
                  {block.rows.map((row, ri) => (
                    <View
                      key={ri}
                      style={[
                        styles.tableRow,
                        {
                          borderBottomColor: colors.border,
                          borderBottomWidth: ri === block.rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
                        },
                      ]}
                    >
                      {block.headers.map((_, ci) => (
                        <Text
                          key={ci}
                          style={[
                            styles.tableCell,
                            { width: colWidths[ci], color: textColor },
                          ]}
                        >
                          {renderInlineMarkdown(row[ci] ?? '', inlineOpts)}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            );
          }

          case 'paragraph':
          default:
            return (
              <Text key={idx} style={[styles.body, { color: textColor }]}>
                {renderInlineMarkdown(block.text, inlineOpts)}
              </Text>
            );
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: '100%',
    alignSelf: 'stretch',
    gap: 6,
  },
  horizontalScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  horizontalScrollContent: {
    flexGrow: 0,
  },
  heading: {
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  body: {
    fontSize: 13,
    lineHeight: 20,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
  blockquote: {
    borderLeftWidth: 3,
    paddingLeft: 10,
    paddingVertical: 6,
    paddingRight: 8,
    borderRadius: 4,
  },
  codeBlock: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  codeLang: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  codeText: {
    fontSize: 11.5,
    lineHeight: 17,
  },
  listStack: {
    gap: 4,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  listBullet: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '800',
  },
  listNumber: {
    fontSize: 12,
    lineHeight: 20,
    fontWeight: '700',
    minWidth: 18,
  },
  listText: {
    flex: 1,
  },
  tableScroll: {
    flexGrow: 0,
    flexShrink: 0,
    alignSelf: 'stretch',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableCell: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 12,
    lineHeight: 17,
  },
  tableHeaderText: {
    fontWeight: '800',
  },
});
