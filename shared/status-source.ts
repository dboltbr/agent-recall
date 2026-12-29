// Composer attachment source: "@" in the composer finds an open PR or a release by number,
// title or branch and attaches its status text (the same words formatSnapshotStatus renders for
// the agent tool) to the prompt. The search RPC reads the daemon's cached snapshot only.
import { defineAttachmentSource, defineRpc, PluginAttachmentSearchPayloadSchema } from "@getpaseo/plugin";
import { z } from "zod";

export const searchReleaseStatus = defineRpc({
  name: "release-status.search",
  input: z.object({ query: z.string() }),
  output: PluginAttachmentSearchPayloadSchema,
});

export const releaseStatusAttachmentSource = defineAttachmentSource({
  id: "release-status",
  title: "Status de release/PR",
  icon: "Rocket",
  pickerTitle: "Anexar status de release ou PR",
  searchPlaceholder: "Número, título ou branch",
  search: searchReleaseStatus,
});
