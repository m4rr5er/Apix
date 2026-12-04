export const PROVIDER_NAME_MAX_LENGTH = 80;

/** pi provider names are file keys and environment-variable fragments: keep the v1 whitelist. */
export function isValidProviderName(name: string): boolean {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= PROVIDER_NAME_MAX_LENGTH && trimmed !== "__proto__" && !/[\\/\u0000-\u001f\u007f%]/.test(name) && !trimmed.includes("..");
}
