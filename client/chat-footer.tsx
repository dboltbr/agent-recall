// Chat footer item (Paseo >= 0.20.3): one bounded row pinned at the bottom of the pushing
// agent's chat, before the turn status — the same live target the composer pill shows, without
// needing the click. The press opens the Releases screen; the full body stays in the popovers.
import type { PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { popoverSteps, watchTone } from "../shared/release-copy.ts";
import { isActive } from "../shared/release-status.ts";
import { useNow, useReleaseState } from "./data.ts";
import { directorySnapshot } from "./directory.ts";
import { ButtonIcon, SegBar } from "./kit.tsx";
import { RELEASES_SCREEN } from "./navigate.ts";
import { targetOfAgent } from "./pills.tsx";

export function ReleaseChatFooter({ theme, agentId, openScreen }: PluginChatFooterItemProps) {
  const { view } = useReleaseState();
  useNow(15_000);
  if (!view?.snapshot) return null;
  const workspaceId = directorySnapshot().agents.get(agentId)?.workspaceId ?? "";
  const target = targetOfAgent(view, agentId, workspaceId);
  if (!target) return null;
  const buttonTarget =
    target.mode === "release" ? { mode: "release" as const, release: target.release } : { mode: "queue" as const, pr: target.pr };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${target.title}. Abrir Releases`}
      onPress={() => openScreen({ screenId: RELEASES_SCREEN })}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginTop: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        overflow: "hidden",
      })}
    >
      <ButtonIcon theme={theme} size={14} color={theme.colors.foregroundMuted} target={buttonTarget} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>
          {target.label}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>
          {target.title}
        </Text>
      </View>
      {target.mode === "release" ? (
        <SegBar theme={theme} steps={popoverSteps(target.release)} watchTone={isActive(target.release) ? null : watchTone(target.release)} />
      ) : null}
      <Icon name="ChevronRight" size={13} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
