import { tableCell } from "@rakazo/chat-ui/data-view";
import type { ToolOutputTable } from "@rakazo/chat-ui/tool-output";
import { isNumericCell, shortenOpaqueId } from "@rakazo/chat-ui/tool-output";
import { typeScale } from "@rakazo/ui-tokens";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import type { useMobileTokens } from "../../lib/native/native";
import { displayTimestamps } from "./mode-result-text";

type Tokens = ReturnType<typeof useMobileTokens>;

/** Column widths for an output table, from its longest cell. */
const CHAR_WIDTH = 7.5;
const MIN_CELL_WIDTH = 64;
const MAX_CELL_WIDTH = 200;

/** Rows of tool output as a grid that scrolls sideways; id-like cells shortened, numbers right. */
export function OutputTable({ table, tokens }: { table: ToolOutputTable; tokens: Tokens }) {
  const named = table.columns.some((name) => name !== "");
  const cells = table.rows.map((row) =>
    row.map((cell, column) => {
      const size = tableCell(table, column, cell);
      return shortenOpaqueId(size.text) ?? displayTimestamps(size.text);
    }),
  );
  const widths = table.columns.map((name, column) => {
    const longest = Math.max(name.length, ...cells.map((row) => (row[column] ?? "").length));
    return Math.min(MAX_CELL_WIDTH, Math.max(MIN_CELL_WIDTH, longest * CHAR_WIDTH + 16));
  });
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled>
      <View>
        {named ? (
          <View style={tableStyles.tableRow}>
            {table.columns.map((name, column) => (
              <Text
                key={column}
                numberOfLines={1}
                style={[
                  tableStyles.cell,
                  tableStyles.code,
                  tableStyles.headCell,
                  {
                    width: widths[column],
                    color: tokens.mutedForeground,
                    borderColor: tokens.border,
                  },
                  column === 0 && tableStyles.firstCell,
                ]}
              >
                {name}
              </Text>
            ))}
          </View>
        ) : null}
        {cells.map((row, rowIndex) => (
          <View key={rowIndex} style={tableStyles.tableRow}>
            {row.map((cell, column) => (
              <Text
                key={column}
                numberOfLines={2}
                style={[
                  tableStyles.cell,
                  tableStyles.code,
                  {
                    width: widths[column],
                    color: tokens.foreground,
                    borderColor: tokens.border,
                  },
                  isNumericCell(cell) && tableStyles.numeric,
                  column === 0 && tableStyles.firstCell,
                ]}
              >
                {cell}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

export const tableStyles = StyleSheet.create({
  tableRow: { flexDirection: "row" },
  cell: {
    width: 116,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 5,
    ...typeScale.caption,
  },
  headCell: { fontWeight: "500" },
  firstCell: { paddingLeft: 0 },
  numeric: { textAlign: "right", fontVariant: ["tabular-nums"] },
  code: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.footnote,
  },
});
