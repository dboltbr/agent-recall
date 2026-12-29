// Hop landing for the pill popovers: button popovers receive no `navigation`, so opening an
// agent from one goes through this screen (the only surface that can). It renders nothing and
// is linked from nowhere else — the composer pill is the only visible surface.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { takeHop } from "./navigate.ts";

export function HopScreen({ params, navigation }: PluginScreenProps) {
  const toast = useToast();
  useEffect(() => {
    const target = takeHop(params);
    if (!target) return;
    if (navigation) {
      navigation.openAgent(
        target.serverId ? { agentId: target.agentId, serverId: target.serverId } : { agentId: target.agentId },
      );
    } else {
      void copyText(target.agentId).then(
        () => toast.show(`Este app não abre agentes por plugin; id ${target.agentId} copiado.`),
        () => toast.error(`Não consegui copiar o id ${target.agentId}.`),
      );
    }
  }, [params["open"], params["host"], params["nonce"]]);
  return null;
}
