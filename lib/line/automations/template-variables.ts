import type {
  LineAutomationDefinition,
  LineAutomationTemplateVariable,
} from "./types";

/**
 * Template variables for the four customer-care automations
 * (birthday / holiday / satisfaction / coupon expiry).
 *
 * The cron sender (customer-care-server) renders through this module
 * behind its own env gate + rule switches; LINE_AUTOMATION_SEND_OPEN
 * stays false. This module (a) lets the editor preview a template
 * with example values and (b) gives the sender one shared, tested
 * renderer so a raw "{{顧客姓名}}" can never be pushed by accident.
 *
 * Rendering rules (same spirit as the appointment reminder):
 * - A known variable with a value is replaced by that value.
 * - A known variable without a value drops its whole line, so a
 *   missing name/expiry never leaves a half sentence behind.
 * - An unknown {{...}} token is left untouched here; callers that
 *   are about to send must check `unresolvedTemplateTokens` and
 *   fail closed instead of sending braces to a customer.
 */
export function renderLineAutomationTemplate(
  template: string,
  variables: readonly LineAutomationTemplateVariable[],
  values: Readonly<Record<string, string | null | undefined>>,
): string {
  const known = new Map(variables.map((variable) => [variable.token, variable]));
  const lines: string[] = [];
  for (const line of template.split("\n")) {
    let missing = false;
    const rendered = line.replace(/\{\{[^{}]+\}\}/g, (token) => {
      if (!known.has(token)) return token;
      const value = values[token]?.trim();
      if (!value) {
        missing = true;
        return token;
      }
      return value;
    });
    if (!missing) lines.push(rendered);
  }
  // Collapse the blank lines a dropped variable line may leave behind.
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function previewLineAutomationTemplate(
  definition: LineAutomationDefinition,
  template: string,
  storeName: string,
): string {
  const values: Record<string, string> = {};
  for (const variable of definition.templateVariables) {
    values[variable.token] =
      variable.token === "{{店名}}" ? storeName : variable.previewValue;
  }
  return renderLineAutomationTemplate(template, definition.templateVariables, values);
}

export function unresolvedTemplateTokens(
  template: string,
  variables: readonly LineAutomationTemplateVariable[],
): string[] {
  const known = new Set(variables.map((variable) => variable.token));
  const found = template.match(/\{\{[^{}]+\}\}/g) ?? [];
  return [...new Set(found.filter((token) => !known.has(token)))];
}

/**
 * Honest card status. The switch only records the owner's intent in
 * the cloud rule; for automations without a live sender that must
 * never read as "already sending".
 */
export function lineAutomationStatusLabel(input: {
  enabled: boolean;
  sendLive: boolean;
}): string {
  if (!input.enabled) return "未開啟";
  return input.sendLive ? "已開啟" : "已開啟（尚未發送）";
}
