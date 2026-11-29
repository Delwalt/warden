import { z } from "zod";
import type { IntegrationTool } from "@/integrations/types";

const emailSchema = z.string().email();
const composeSchema = z
  .object({
    to: z.array(emailSchema).min(1),
    cc: z.array(emailSchema).optional(),
    bcc: z.array(emailSchema).optional(),
    subject: z
      .string()
      .min(1)
      .refine((value) => !/[\r\n]/u.test(value)),
    body: z.string(),
  })
  .strict();

export const gmailSearchParametersSchema = z
  .object({
    query: z.string().min(1).optional(),
    maxResults: z.number().int().min(1).max(500).optional(),
    pageToken: z.string().min(1).optional(),
  })
  .strict();
export const gmailReadParametersSchema = z
  .object({ messageId: z.string().min(1) })
  .strict();
export const gmailDraftParametersSchema = composeSchema;
export const gmailSendParametersSchema = composeSchema;
export const gmailListLabelsParametersSchema = z.object({}).strict();

const messageSummarySchema = z.object({
  id: z.string().optional(),
  threadId: z.string().optional(),
});
export const gmailSearchResultSchema = z.object({
  messages: z.array(messageSummarySchema),
  nextPageToken: z.string().optional(),
  resultSizeEstimate: z.number().int().nonnegative().optional(),
});
export const gmailReadResultSchema = z.object({
  id: z.string().optional(),
  threadId: z.string().optional(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
  payload: z.unknown().optional(),
});
const draftResultSchema = z.object({
  id: z.string().optional(),
  message: messageSummarySchema.optional(),
});
const sendResultSchema = messageSummarySchema.extend({
  labelIds: z.array(z.string()).optional(),
});
const labelsResultSchema = z.object({
  labels: z.array(
    z.object({
      id: z.string().optional(),
      name: z.string().optional(),
      type: z.string().optional(),
      messageListVisibility: z.string().optional(),
      labelListVisibility: z.string().optional(),
    }),
  ),
});

function defineTool(
  name: string,
  description: string,
  parameters: z.ZodType,
  returns: z.ZodType,
): IntegrationTool {
  return {
    name,
    description,
    parameters,
    returns,
    inputSchema: z.toJSONSchema(parameters),
    outputSchema: z.toJSONSchema(returns),
  };
}

export const gmailFixtureTools: readonly IntegrationTool[] = [
  defineTool(
    "gmail_search",
    "Search Gmail messages using Gmail query syntax.",
    gmailSearchParametersSchema,
    gmailSearchResultSchema,
  ),
  defineTool(
    "gmail_read",
    "Read a Gmail message by ID.",
    gmailReadParametersSchema,
    gmailReadResultSchema,
  ),
  defineTool(
    "gmail_draft",
    "Create a Gmail draft message.",
    gmailDraftParametersSchema,
    draftResultSchema,
  ),
  defineTool(
    "gmail_send",
    "Send a message through Gmail.",
    gmailSendParametersSchema,
    sendResultSchema,
  ),
  defineTool(
    "gmail_list_labels",
    "List labels in the Gmail account.",
    gmailListLabelsParametersSchema,
    labelsResultSchema,
  ),
];
